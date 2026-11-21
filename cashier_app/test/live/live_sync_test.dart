// الكاشير مع الخادم الحقيقي: مكوّنات التطبيق الفعلية (قاعدة الجهاز SQLite، خدمة المزامنة،
// الاتصال HTTP، السلة ودالة بناء الطلب، المنيو كما يرسله الخادم) ضد خادم حقيقي.
// يُشغَّل من الخادم: cd backend && npm run test:live — يُتخطّى إن لم تُضبط LIVE_SERVER.
import 'dart:io';
import 'dart:convert';
import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:pos_cashier/data/api_client.dart';
import 'package:pos_cashier/data/local_db.dart';
import 'package:pos_cashier/models/cart.dart';
import 'package:pos_cashier/models/menu.dart';
import 'package:pos_cashier/models/order_build.dart';
import 'package:pos_cashier/sync/sync_service.dart';
import 'package:uuid/uuid.dart';

final env = Platform.environment;
final server = env['LIVE_SERVER'];
const uuid = Uuid();

/// يبيع سلة عشوائية من منيو الخادم ويحفظها على الجهاز كما تفعل شاشة البيع
Future<Map<String, dynamic>> sell(SyncService sync, Map<String, dynamic> shift, Random r, {bool discount = false}) async {
  final menu = sync.menu!;
  final cart = Cart()..promotions = menu.promotions;
  cart.setChannel(OrderType.values[r.nextInt(OrderType.values.length)], null);
  final sellable = menu.products.where((p) => menu.sizes[p.id] == null).toList(); // المقاسات لا الأب
  for (var i = 0, n = 1 + r.nextInt(4); i < n; i++) {
    final p = sellable[r.nextInt(sellable.length)];
    final mods = [
      for (final g in p.modifierGroupIds)
        for (final m in menu.modifierGroups[g]?.modifiers ?? const <Modifier>[]) if (r.nextInt(4) == 0) m,
    ].take(2).toList();
    cart.add(p, mods);
    cart.lines.last.quantity = 1 + r.nextInt(3);
  }
  if (discount) cart.setDiscount(percent: 15, approvedBy: env['LIVE_USER_ID']!);
  final cash = menu.tenders.firstWhere((t) => t.isCash);
  final card = menu.tenders.firstWhere((t) => t.kind == 'CARD');
  final now = DateTime.now().toUtc().toIso8601String();
  final total = cart.total;
  final payments = r.nextBool()
      ? [cash.payment(uuid.v4(), total, now, tendered: ((total ~/ 5000) + 1) * 5000)]
      : [card.payment(uuid.v4(), total, now, reference: 'RRN${r.nextInt(99999)}')];
  final order = paidOrderMap(
    cart: cart, id: uuid.v4(), invoice: await sync.nextInvoice(), shiftId: shift['id'], userId: env['LIVE_USER_ID']!,
    orderNumber: await sync.db.nextOrderNumber(), payments: payments, now: now,
  );
  await sync.saveOrder(order); // الجهاز غير مربوط بالهيئة: يُحفظ بلا توقيع
  return order;
}

Future<Map<String, dynamic>> admin(String path) async {
  final r = await http.get(Uri.parse('$server$path'), headers: {'authorization': 'Bearer ${env['LIVE_OWNER_TOKEN']}'});
  expect(r.statusCode, 200, reason: r.body);
  return jsonDecode(utf8.decode(r.bodyBytes)) as Map<String, dynamic>;
}

void main() {
  if (server == null) {
    test('الكاشير مع الخادم الحقيقي', () {}, skip: 'يُشغَّل من الخادم: npm run test:live');
    return;
  }

  late Directory dir;
  late LocalDb db;
  late SyncService sync;
  late Map<String, dynamic> shift;
  final sold = <Map<String, dynamic>>[];
  final config = DeviceConfig(server!, env['LIVE_DEVICE_ID']!, env['LIVE_TOKEN']!);

  setUpAll(() async {
    dir = await Directory.systemTemp.createTemp('pos_live_');
    db = await LocalDb.open(path: '${dir.path}/live.db');
    sync = SyncService(db, ApiClient(config));
  });
  tearDownAll(() async {
    await db.db.close();
    await dir.delete(recursive: true);
  });

  test('المنيو من الخادم يُقرأ كاملًا: أصناف ومقاسات وإضافات وطرق دفع وعرض، والساعة مضبوطة', () async {
    await sync.pullMenu();
    expect(sync.state, SyncState.online);
    final m = sync.menu!;
    expect(m.products.length, greaterThanOrEqualTo(4));
    expect(m.sizes.values.any((s) => s.length == 2), isTrue, reason: 'لاتيه بمقاسين');
    expect(m.modifierGroups.values.expand((g) => g.modifiers).length, 3);
    expect(m.tenders.any((t) => t.isCash) && m.tenders.any((t) => t.kind == 'CARD'), isTrue);
    expect(m.promotions.single.name, 'القهوة 10%');
    expect(m.store.country.taxRateBp, 1500);
    // القائمة محفوظة على الجهاز للعمل بلا إنترنت
    expect(await db.get('menu'), isNotNull);
  });

  test('وردية و40 طلبًا عشوائيًا (منها بخصم) تُزامن كلها مقبولة، والساعة مضبوطة', () async {
    shift = {'id': uuid.v4(), 'userId': env['LIVE_USER_ID'], 'openedAt': DateTime.now().toUtc().toIso8601String(), 'openingCash': 20000};
    await db.saveShift(shift);
    final r = Random(11);
    for (var i = 0; i < 40; i++) {
      sold.add(await sell(sync, shift, r, discount: i % 5 == 0));
    }
    expect(await db.pendingCount(), greaterThanOrEqualTo(40));
    await sync.pushNow();
    expect(sync.state, SyncState.online);
    expect(sync.pending, 0, reason: 'كل ما على الجهاز وصل');
    final rejected = await db.db.query('orders', where: 'synced = -1');
    expect(rejected, isEmpty, reason: 'رفض الخادم: ${rejected.map((x) => x['payload']).join('\n')}');
    expect(sync.clockWrong, isFalse);
  });

  test('بلا إنترنت: 10 طلبات تبقى على الجهاز، ثم تصل كلها عند عودة الاتصال', () async {
    final offline = SyncService(db, ApiClient(DeviceConfig('http://127.0.0.1:9/api/v1', config.deviceId, config.token)))..menu = sync.menu;
    final r = Random(12);
    for (var i = 0; i < 10; i++) {
      sold.add(await sell(offline, shift, r));
    }
    await offline.pushNow();
    expect(offline.state, SyncState.offline);
    expect(offline.pending, 10, reason: 'البيع لا يتوقف، والطلبات محفوظة على الجهاز');
    await sync.pushNow();
    expect(sync.pending, 0);
  });

  test('ح-04: تعديل في لوحة التحكم يصل الجهاز مع دفعه التالي (لا ينتظر السحب الدوري كل 5 دقائق)', () async {
    final r = await http.post(Uri.parse('$server/admin/menu/categories'),
        headers: {'authorization': 'Bearer ${env['LIVE_OWNER_TOKEN']}', 'content-type': 'application/json'}, body: jsonEncode({'name': 'حلويات اليوم'}));
    expect(r.statusCode, lessThan(300), reason: r.body);
    final sw = Stopwatch()..start();
    // الجهاز يدفع كل 15 ثانية؛ هنا كل ثانية حتى يظهر التعديل (ذاكرة الخادم للعلامة 10 ثوانٍ)
    while (!sync.menu!.categories.any((c) => c.name == 'حلويات اليوم') && sw.elapsed < const Duration(seconds: 30)) {
      await sync.pushNow();
      await Future<void>.delayed(const Duration(seconds: 1));
    }
    expect(sync.menu!.categories.any((c) => c.name == 'حلويات اليوم'), isTrue, reason: 'المنيو الجديد وصل خلال ${sw.elapsed.inSeconds} ث');
  });

  test('إغلاق الوردية: النقد المتوقع على الجهاز = تقرير الوردية في الخادم، والمبيعات = ما باعه الجهاز', () async {
    final expected = await db.expectedCash(shift);
    await db.saveShift({...shift, 'closedAt': DateTime.now().toUtc().toIso8601String(), 'closingCash': expected, 'expectedCash': expected});
    await sync.pushNow();
    expect(sync.pending, 0);

    final branch = env['LIVE_BRANCH_ID'];
    final summary = await admin('/admin/report-center/01?branchId=$branch');
    final t = (summary['totals'] ?? (summary['rows'] as List).first) as Map<String, dynamic>;
    int sum(String k) => sold.fold(0, (s, o) => s + (o[k] as int));
    expect(t['invoices'], sold.length);
    expect(t['total'], sum('total'));
    expect(t['vat'], sum('vatAmount'));
    expect(t['discount'], sum('discount'));

    final shifts = await admin('/admin/report-center/30?branchId=$branch');
    final cashSales = sold.fold<int>(0, (s, o) => s + (o['payments'] as List).where((p) => p['method'] == 'CASH').fold<int>(0, (a, p) => a + (p['amount'] as int)));
    expect(expected, 20000 + cashSales, reason: 'المتوقع = العهدة + مبيعات النقد');
    expect(jsonEncode(shifts['rows']), contains('$expected'), reason: 'تقرير الورديات يعرض النقد المتوقع نفسه');
  });
}
