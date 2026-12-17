import 'dart:convert';
import 'dart:io';
import 'dart:isolate';

import 'package:path/path.dart' as p;
import 'package:sqflite/sqflite.dart';
import 'package:sqflite_common_ffi/sqflite_ffi.dart';

import '../zatca/device_signer.dart';
import 'image_store.dart';

/// قاعدة البيانات المحلية على الجهاز — مصدر الحقيقة للطلبات المسجّلة عليه.
/// البيع يُكتب هنا أولًا، ثم تُرسله خدمة المزامنة للسحابة عند توفر الاتصال.
class LocalDb implements SignerStorage {
  LocalDb._(this.db);
  final Database db;

  /// مجلد بيانات الجهاز (بجانب القاعدة): تُحفظ فيه صور المنتجات
  String get dataDir => p.dirname(db.path);

  /// مكان قاعدة البيانات: على Windows في مجلد المستخدم (%LOCALAPPDATA%\POS Cashier)
  /// لأن مجلد البرنامج المثبّت لا يُكتب فيه. تُنقل النسخة القديمة (من مجلد التطوير) تلقائيًا مرة واحدة.
  static Future<String> _dbPath() async {
    final legacy = p.join(await getDatabasesPath(), 'pos_cashier.db');
    if (!Platform.isWindows) return legacy;
    final base = Platform.environment['LOCALAPPDATA'] ?? Platform.environment['APPDATA'];
    if (base == null) return legacy;
    final dir = Directory(p.join(base, 'POS Cashier'));
    await dir.create(recursive: true);
    final path = p.join(dir.path, 'pos_cashier.db');
    final target = File(path);
    if (!await target.exists()) {
      final old = File(legacy);
      if (await old.exists()) {
        await old.copy(path);
        for (final ext in ['-wal', '-shm']) {
          final f = File('$legacy$ext');
          if (await f.exists()) await f.copy('$path$ext');
        }
      }
    }
    return path;
  }

  /// الأعمدة المضافة بعد الإصدار الأول (آمنة للتكرار)
  static Future<void> _ensureColumns(Database db) async {
    Future<void> add(String table, String column, String def) async {
      final cols = await db.rawQuery('PRAGMA table_info($table)');
      if (!cols.any((c) => c['name'] == column)) await db.execute('ALTER TABLE $table ADD COLUMN $column $def');
    }
    // 2: إقفال يوم العمل بآخر وردية
    await add('shifts', 'ends_day', 'INTEGER NOT NULL DEFAULT 0');
    // ح-05: البحث بالوقت (طلبات اليوم، نقد الوردية، الأكثر مبيعًا) بفهرس بدل المرور على كل طلبات 90 يومًا
    await db.execute('CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at)');
    // 3: إدخال وإخراج النقد في الوردية
    await db.execute('''
          CREATE TABLE IF NOT EXISTS cash_movements (
            id TEXT PRIMARY KEY,
            shift_id TEXT NOT NULL,
            created_at TEXT NOT NULL,
            synced INTEGER NOT NULL DEFAULT 0,
            payload TEXT NOT NULL
          )
        ''');
  }

  /// [path] لاختبارات التكامل فقط: قاعدة مؤقتة لا تمس قاعدة الكاشير الحقيقية على الجهاز
  static Future<LocalDb> open({String? path}) async {
    if (Platform.isWindows || Platform.isLinux) {
      sqfliteFfiInit();
      databaseFactory = databaseFactoryFfi;
    }
    final file = path ?? await _dbPath();
    final db = await openDatabase(
      file,
      version: 3,
      // 2: إقفال يوم العمل بآخر وردية (ends_day)
      // الترقيات تتحقق من وجود العمود: نسخة أقدم مثبتة على الجهاز قد تفتح القاعدة وتعيد رقم إصدارها
      onUpgrade: (db, from, to) => _ensureColumns(db),
      onDowngrade: (db, from, to) async {},
      onCreate: (db, _) async {
        await db.execute('''
          CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)
        ''');
        await db.execute('''
          CREATE TABLE orders (
            id TEXT PRIMARY KEY,
            order_number INTEGER NOT NULL,
            status TEXT NOT NULL,
            total INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            synced INTEGER NOT NULL DEFAULT 0,
            sync_error TEXT,
            payload TEXT NOT NULL
          )
        ''');
        await db.execute('CREATE INDEX idx_orders_synced ON orders(synced)');
        await db.execute('''
          CREATE TABLE IF NOT EXISTS cash_movements (
            id TEXT PRIMARY KEY,
            shift_id TEXT NOT NULL,
            created_at TEXT NOT NULL,
            synced INTEGER NOT NULL DEFAULT 0,
            payload TEXT NOT NULL
          )
        ''');
        await db.execute('''
          CREATE TABLE shifts (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            opened_at TEXT NOT NULL,
            closed_at TEXT,
            opening_cash INTEGER NOT NULL,
            closing_cash INTEGER,
            expected_cash INTEGER,
            ends_day INTEGER NOT NULL DEFAULT 0,
            synced INTEGER NOT NULL DEFAULT 0
          )
        ''');
      },
    );
    await _ensureColumns(db);
    return LocalDb._(db);
  }

  // ───── مفتاح/قيمة: إعدادات الجهاز ونسخة المنيو ─────

  @override
  Future<String?> get(String key) async {
    final r = await db.query('kv', where: 'key = ?', whereArgs: [key]);
    return r.isEmpty ? null : r.first['value'] as String;
  }

  Future<void> set(String key, String value) => db.insert(
        'kv',
        {'key': key, 'value': value},
        conflictAlgorithm: ConflictAlgorithm.replace,
      );

  Future<void> delete(String key) => db.delete('kv', where: 'key = ?', whereArgs: [key]);

  Future<List<String>> keysWithPrefix(String prefix) async {
    final r = await db.query('kv', columns: ['key'], where: 'key LIKE ?', whereArgs: ['$prefix%']);
    return r.map((x) => x['key'] as String).toList();
  }

  /// رقم الطلب اليومي: يبدأ من 1 كل يوم على هذا الجهاز
  Future<int> nextOrderNumber() async {
    return db.transaction((txn) async {
      final today = DateTime.now().toIso8601String().substring(0, 10);
      final r = await txn.query('kv', where: 'key IN (?, ?)', whereArgs: ['seq_date', 'seq']);
      final m = {for (final row in r) row['key']: row['value']};
      final n = m['seq_date'] == today ? int.parse(m['seq'] as String) + 1 : 1;
      for (final e in {'seq_date': today, 'seq': '$n'}.entries) {
        await txn.insert('kv', {'key': e.key, 'value': e.value},
            conflictAlgorithm: ConflictAlgorithm.replace);
      }
      return n;
    });
  }

  /// تسلسل الفاتورة على هذا الجهاز: لا يُصفَّر ولا يتكرر (جزء من رقم الفاتورة)
  Future<int> nextInvoiceSeq() async {
    return db.transaction((txn) async {
      final r = await txn.query('kv', where: 'key = ?', whereArgs: ['inv_seq']);
      final n = (r.isEmpty ? 0 : int.parse(r.first['value'] as String)) + 1;
      await txn.insert('kv', {'key': 'inv_seq', 'value': '$n'}, conflictAlgorithm: ConflictAlgorithm.replace);
      return n;
    });
  }

  /// بعد إعادة التثبيت: يكمل التسلسل من آخر رقم وصل للخادم (لا ينزل أبدًا)
  Future<void> bumpInvoiceSeq(int serverLast) async {
    await db.transaction((txn) async {
      final r = await txn.query('kv', where: 'key = ?', whereArgs: ['inv_seq']);
      final cur = r.isEmpty ? 0 : int.parse(r.first['value'] as String);
      if (serverLast > cur) {
        await txn.insert('kv', {'key': 'inv_seq', 'value': '$serverLast'}, conflictAlgorithm: ConflictAlgorithm.replace);
      }
    });
  }

  // ───── التنظيف ─────

  /// يحذف ما أُرسل للخادم منذ أكثر من [days] يومًا (الطلبات، حركات النقد، الورديات المغلقة)
  /// حتى لا تكبر قاعدة الجهاز وتبطؤ (فرع مزدحم يسجّل مئات الآلاف من الطلبات سنويًا).
  /// غير المُرسل لا يُحذف أبدًا، والمرفوض محفوظ في الخادم ويبقى هنا أيضًا.
  Future<int> prune({int days = 90}) async {
    final cut = DateTime.now().subtract(Duration(days: days)).toIso8601String();
    final n = await db.delete('orders', where: 'synced = 1 AND created_at < ?', whereArgs: [cut]);
    await db.delete('cash_movements', where: 'synced IN (1, 2) AND created_at < ?', whereArgs: [cut]);
    await db.delete('shifts', where: 'synced = 1 AND closed_at IS NOT NULL AND closed_at < ?', whereArgs: [cut]);
    return n;
  }

  // ───── الطلبات ─────

  Map<String, Object?> _orderRow(Map<String, dynamic> order) => {
        'id': order['id'],
        'order_number': order['orderNumber'],
        'status': order['status'],
        'total': order['total'],
        'created_at': order['createdAt'],
        'synced': 0,
        'payload': jsonEncode(order),
      };

  Future<void> saveOrder(Map<String, dynamic> order) async {
    await db.insert('orders', _orderRow(order), conflictAlgorithm: ConflictAlgorithm.replace);
    _countTop(order);
  }

  /// الطلب ومستنده الموقّع وتقدّم عدّاد الهيئة معًا: إما يُحفظان أو لا يُحفظ أيّ منهما
  @override
  Future<void> saveOrderWithKv(Map<String, dynamic> order, String key, String value) => db.transaction((t) async {
        await t.insert('orders', _orderRow(order), conflictAlgorithm: ConflictAlgorithm.replace);
        await t.insert('kv', {'key': key, 'value': value}, conflictAlgorithm: ConflictAlgorithm.replace);
      }).then((_) => _countTop(order));

  /// الطلبات منذ وقت معيّن (الأحدث أولًا) مع حالة المزامنة في المفاتيح _synced و _syncError
  Future<List<Map<String, dynamic>>> ordersSince(String isoTime) async {
    final r = await db.query('orders',
        where: 'created_at >= ?', whereArgs: [isoTime], orderBy: 'created_at DESC');
    return r.map((e) {
      final o = jsonDecode(e['payload'] as String) as Map<String, dynamic>;
      o['_synced'] = e['synced'];
      o['_syncError'] = e['sync_error'];
      return o;
    }).toList();
  }

  Future<List<Map<String, dynamic>>> pendingOrders({int limit = 100}) async =>
      [for (final r in await pendingOrderRows(limit: limit)) r.order];

  /// الطلبات المعلّقة مع نصها المحفوظ كما أُرسل: علامة «أُرسل» تُوضع فقط إن لم يتغير بعد الإرسال
  Future<List<({Map<String, dynamic> order, String sent})>> pendingOrderRows({int limit = 100}) async {
    final r = await db.query('orders', where: 'synced = 0', orderBy: 'created_at', limit: limit);
    return [for (final e in r) (order: jsonDecode(e['payload'] as String) as Map<String, dynamic>, sent: e['payload'] as String)];
  }

  /// [sent]: النص الذي أُرسل. إلغاء أو تسليم أثناء المزامنة يغيّر الطلب فيبقى معلّقًا ويُرسل في الدورة التالية
  /// (بدونه كانت النسخة الجديدة تُعلَّم «أُرسلت» ولا تصل الخادم أبدًا).
  Future<void> markOrderSynced(String id, {String? sent}) => db.update('orders', {'synced': 1, 'sync_error': null},
      where: sent == null ? 'id = ?' : 'id = ? AND payload = ?', whereArgs: [id, if (sent != null) sent]);

  /// الطلب المرفوض يبقى محفوظًا محليًا مع سبب الرفض لمراجعته، ولا يُعاد إرساله تلقائيًا
  Future<void> markOrderRejected(String id, String reason, {String? sent}) => db.update('orders', {'synced': -1, 'sync_error': reason},
      where: sent == null ? 'id = ?' : 'id = ? AND payload = ?', whereArgs: [id, if (sent != null) sent]);

  /// عدد الطلبات غير المرسلة، وأقدم طلب خارج أول [batch] (لإبلاغ الخادم بحالة الجهاز)
  Future<({int total, String? oldestOutsideBatch})> pendingStatus({int batch = 100}) async {
    final c = await db.rawQuery('SELECT (SELECT COUNT(*) FROM orders WHERE synced = 0) + (SELECT COUNT(*) FROM cash_movements WHERE synced = 0) c');
    final r = await db.query('orders', columns: ['created_at'], where: 'synced = 0', orderBy: 'created_at', limit: 1, offset: batch);
    return (total: c.first['c'] as int, oldestOutsideBatch: r.isEmpty ? null : r.first['created_at'] as String);
  }

  Future<int> pendingCount() async {
    final r = await db.rawQuery('SELECT (SELECT COUNT(*) FROM orders WHERE synced = 0) + (SELECT COUNT(*) FROM cash_movements WHERE synced = 0) c');
    return r.first['c'] as int;
  }

  // ───── تغيير ربط الجهاز (فرع آخر، خادم جديد، بيع الجهاز) ─────

  /// ما لم يصل الخادم بعد: طلبات معلّقة أو مرفوضة، حركات نقد معلّقة، ورديات لم تُرسل
  Future<({int orders, int cash, int shifts})> unsentCounts() async {
    Future<int> n(String sql) async => (await db.rawQuery(sql)).first['c'] as int;
    return (
      orders: await n('SELECT COUNT(*) c FROM orders WHERE synced IN (0, -1)'),
      cash: await n('SELECT COUNT(*) c FROM cash_movements WHERE synced = 0'),
      shifts: await n('SELECT COUNT(*) c FROM shifts WHERE synced = 0'),
    );
  }

  /// الطلبات التي لم تصل الخادم (معلّقة أو مرفوضة) — تُعرض وتُطبع قبل فصل الجهاز
  Future<List<Map<String, dynamic>>> unsentOrders() async {
    final r = await db.query('orders', where: 'synced IN (0, -1)', orderBy: 'created_at');
    return [for (final o in r) jsonDecode(o['payload'] as String) as Map<String, dynamic>];
  }

  /// مفاتيح تفضيلات الجهاز التي تبقى بعد تغيير الربط: اللغة والثيم والطابعة والجهاز الطرفي
  static const _devicePrefs = ['ui_', 'printer_', 'terminal_'];

  /// يمسح بيانات الفرع القديم (الطلبات والورديات والمنيو وإعداد الربط) ويُبقي تفضيلات الجهاز
  Future<void> wipeBranchData() async {
    await db.transaction((t) async {
      await t.delete('orders');
      await t.delete('cash_movements');
      await t.delete('shifts');
      final keys = await t.query('kv', columns: ['key']);
      for (final r in keys) {
        final k = r['key'] as String;
        if (_devicePrefs.any(k.startsWith)) continue;
        await t.delete('kv', where: 'key = ?', whereArgs: [k]);
      }
    });
    // صور منيو الفرع القديم (تُحمَّل من جديد للفرع الجديد)
    try {
      final d = Directory(p.join(dataDir, ImageStore.folder));
      if (await d.exists()) await d.delete(recursive: true);
    } catch (_) {}
  }

  // ───── حركات النقد في الوردية ─────

  Future<void> saveCashMovement(Map<String, dynamic> m) => db.insert(
        'cash_movements',
        {'id': m['id'], 'shift_id': m['shiftId'], 'created_at': m['createdAt'], 'synced': 0, 'payload': jsonEncode(m)},
        conflictAlgorithm: ConflictAlgorithm.replace,
      );

  Future<List<Map<String, dynamic>>> cashMovementsOf(String shiftId) async {
    final r = await db.query('cash_movements', where: 'shift_id = ?', whereArgs: [shiftId], orderBy: 'created_at');
    return r.map((x) => (jsonDecode(x['payload'] as String) as Map).cast<String, dynamic>()).toList();
  }

  Future<List<Map<String, dynamic>>> pendingCashMovements() async {
    final r = await db.query('cash_movements', where: 'synced = 0', orderBy: 'created_at', limit: 200);
    return r.map((x) => (jsonDecode(x['payload'] as String) as Map).cast<String, dynamic>()).toList();
  }

  /// 1 = وصلت، 2 = رفضها الخادم (لا يُعاد إرسالها)
  Future<void> markCashMovement(String id, int state) =>
      db.update('cash_movements', {'synced': state}, where: 'id = ?', whereArgs: [id]);

  /// النقد المتوقع في درج وردية = العهدة + صافي المبيعات النقدية + المُدخل − المُخرج
  Future<int> expectedCash(Map<String, dynamic> shift) async {
    final id = shift['id'] as String;
    var total = (shift['openingCash'] as int) + await cashSalesSince(shift['openedAt'] as String, shiftId: id);
    for (final m in await cashMovementsOf(id)) {
      total += (m['type'] == 'OUT' ? -1 : 1) * (m['amount'] as int);
    }
    return total;
  }

  /// صافي النقد: مبيعات نقدية ناقص المرتجعات المدفوعة نقدًا
  /// صافي النقد منذ وقت معيّن؛ مع shiftId يُحسب لطلبات تلك الوردية فقط
  Future<int> cashSalesSince(String isoTime, {String? shiftId}) async {
    final r = await db.query('orders',
        columns: ['payload'], where: "created_at >= ? AND status IN ('PAID', 'REFUNDED')", whereArgs: [isoTime]);
    var sum = 0;
    for (final row in r) {
      final o = jsonDecode(row['payload'] as String);
      if (shiftId != null && o['shiftId'] != shiftId) continue;
      final sign = o['status'] == 'REFUNDED' ? -1 : 1;
      for (final pay in o['payments'] as List) {
        if (pay['method'] == 'CASH') sum += sign * (pay['amount'] as int);
      }
    }
    return sum;
  }

  /// المرتجعات السابقة لطلب (لحساب الكميات المتبقية القابلة للإرجاع)
  Future<List<Map<String, dynamic>>> refundsOf(String orderId, String sinceIso) async {
    final all = await ordersSince(sinceIso);
    return all.where((o) => o['refundOfId'] == orderId && o['status'] == 'REFUNDED').toList();
  }

  /// طلبات الدرايف ثرو المدفوعة التي لم تُسلَّم بعد (الأقدم أولًا)
  Future<List<Map<String, dynamic>>> awaitingDelivery(String sinceIso) async {
    final all = await ordersSince(sinceIso);
    return all
        .where((o) => o['type'] == 'DRIVE_THRU' && o['status'] == 'PAID' && o['deliveredAt'] == null)
        .toList()
        .reversed
        .toList();
  }

  /// تسليم الطلب: يُحدَّث على الجهاز ويُعاد إرساله للخادم
  Future<void> markDelivered(Map<String, dynamic> order) async {
    final o = Map<String, dynamic>.from(order)
      ..remove('_synced')
      ..remove('_syncError')
      ..['deliveredAt'] = DateTime.now().toUtc().toIso8601String();
    await saveOrder(o);
  }

  // ───── الطلبات المعلّقة والمفضلة (على هذا الجهاز فقط) ─────

  Future<List<Map<String, dynamic>>> heldOrders() async {
    final v = await get('held_orders');
    return v == null ? [] : (jsonDecode(v) as List).cast<Map<String, dynamic>>();
  }

  Future<void> saveHeldOrders(List<Map<String, dynamic>> list) => set('held_orders', jsonEncode(list));

  Future<List<String>> pinnedProducts() async {
    final v = await get('pinned_products');
    return v == null ? [] : (jsonDecode(v) as List).cast<String>();
  }

  Future<void> savePinnedProducts(List<String> ids) => set('pinned_products', jsonEncode(ids));

  /// الأصناف الأكثر بيعًا على هذا الجهاز منذ وقت معيّن (بالكمية).
  /// ح-05: تُستدعى بعد كل بيع، وفرع مزدحم فيه آلاف الطلبات في 14 يومًا (نحو ثانية على الآيباد لو قُرئت كلها
  /// كل مرة). تُحسب مرة كل 6 ساعات خارج خيط الواجهة، وتُحدَّث بكل بيع جديد.
  Map<String, int>? _top;
  DateTime? _topAt;
  final _topSeen = <String>{};

  void _countTop(Map<String, dynamic> o) {
    final top = _top;
    if (top == null || o['status'] != 'PAID' || !_topSeen.add(o['id'] as String)) return;
    for (final i in (o['items'] as List?) ?? const []) {
      final id = i['productId'] as String?;
      if (id != null) top[id] = (top[id] ?? 0) + ((i['quantity'] as num?)?.toInt() ?? 1);
    }
  }

  Future<List<String>> topProducts(String sinceIso, {int limit = 16}) async {
    if (_top == null || DateTime.now().difference(_topAt!) > const Duration(hours: 6)) {
      final rows = await db.query('orders', columns: ['id', 'payload'], where: "created_at >= ? AND status = 'PAID'", whereArgs: [sinceIso]);
      final payloads = [for (final r in rows) r['payload'] as String];
      _top = await Isolate.run(() => _countProducts(payloads));
      _topAt = DateTime.now();
      _topSeen
        ..clear()
        ..addAll(rows.map((r) => r['id'] as String));
    }
    final counts = _top!;
    final ids = counts.keys.toList()..sort((a, b) => counts[b]!.compareTo(counts[a]!));
    return ids.take(limit).toList();
  }

  // ───── الورديات ─────

  Future<void> saveShift(Map<String, dynamic> s) => db.insert(
        'shifts',
        {
          'id': s['id'],
          'user_id': s['userId'],
          'opened_at': s['openedAt'],
          'closed_at': s['closedAt'],
          'opening_cash': s['openingCash'],
          'closing_cash': s['closingCash'],
          'expected_cash': s['expectedCash'],
          'ends_day': s['endsDay'] == true ? 1 : 0,
          'synced': 0,
        },
        conflictAlgorithm: ConflictAlgorithm.replace,
      );

  /// الورديات المفتوحة على هذا الجهاز (الأقدم أولًا)
  Future<List<Map<String, dynamic>>> openShifts() async {
    final r = await db.query('shifts', where: 'closed_at IS NULL', orderBy: 'opened_at');
    return r
        .map((s) => <String, dynamic>{
              'id': s['id'],
              'userId': s['user_id'],
              'openedAt': s['opened_at'],
              'openingCash': s['opening_cash'],
            })
        .toList();
  }

  Future<List<Map<String, dynamic>>> pendingShifts() async {
    // حد الخادم للدفعة الواحدة؛ الباقي في الدورة التالية
    final r = await db.query('shifts', where: 'synced = 0', orderBy: 'opened_at', limit: 100);
    return r
        .map((s) => {
              'id': s['id'],
              'userId': s['user_id'],
              'openedAt': s['opened_at'],
              if (s['closed_at'] != null) 'closedAt': s['closed_at'],
              'openingCash': s['opening_cash'],
              if (s['closing_cash'] != null) 'closingCash': s['closing_cash'],
              if (s['expected_cash'] != null) 'expectedCash': s['expected_cash'],
              if (s['ends_day'] == 1) 'endsDay': true,
            })
        .toList();
  }

  Future<void> markShiftsSynced(List<String> ids) async {
    for (final id in ids) {
      await db.update('shifts', {'synced': 1}, where: 'id = ?', whereArgs: [id]);
    }
  }

  /// الورديات المرسلة كما أُرسلت: إغلاق الوردية أثناء المزامنة يتركها معلّقة لتُرسل مغلقة
  Future<void> markShiftsSent(List<Map<String, dynamic>> sent) async {
    for (final s in sent) {
      // null لا يُمرَّر كوسيط (sqflite يحذّر وسيرفض لاحقًا): نكتب IS NULL مباشرة
      final args = <Object?>[s['id']];
      String eq(String col, Object? v) {
        if (v == null) return '$col IS NULL';
        args.add(v);
        return '$col = ?';
      }

      final where = 'id = ? AND ${eq('closed_at', s['closedAt'])} AND ${eq('closing_cash', s['closingCash'])} '
          'AND ${eq('expected_cash', s['expectedCash'])} AND ends_day = ?';
      args.add(s['endsDay'] == true ? 1 : 0);
      await db.update('shifts', {'synced': 1}, where: where, whereArgs: args);
    }
  }
}

/// عدّ كميات الأصناف من نصوص الطلبات (يعمل في خيط منفصل)
Map<String, int> _countProducts(List<String> payloads) {
  final counts = <String, int>{};
  for (final t in payloads) {
    final o = jsonDecode(t) as Map<String, dynamic>;
    for (final i in (o['items'] as List?) ?? const []) {
      final id = i['productId'] as String?;
      if (id != null) counts[id] = (counts[id] ?? 0) + ((i['quantity'] as num?)?.toInt() ?? 1);
    }
  }
  return counts;
}
