import 'dart:async';
import 'dart:convert';
import 'dart:io' show Directory, File;

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:path/path.dart' as pth;
import '../core/error_reporter.dart';
import '../data/api_client.dart';
import '../data/image_store.dart';
import '../data/local_db.dart';
import '../models/menu.dart';
import '../core/i18n.dart';
import '../core/money.dart';
import '../zatca/device_signer.dart';
import '../zatca/key_store.dart';
import '../zatca/onboarding.dart';

enum SyncState { online, offline, syncing }

/// خدمة المزامنة العاملة (تُنشأ مرة واحدة: عند التشغيل أو بعد ربط الجهاز)
SyncService? runningSync;

/// خدمة المزامنة: تعمل في الخلفية ولا توقف البيع أبدًا.
/// - تدفع الورديات والطلبات المعلّقة كل 15 ثانية (وفورًا بعد كل بيع).
/// - تسحب المنيو كل 5 دقائق.
/// انقطاع الإنترنت يغيّر الحالة إلى offline فقط؛ البيع مستمر من قاعدة البيانات المحلية.
class SyncService extends ChangeNotifier {
  SyncService(this.db, this.api);
  final LocalDb db;
  final ApiClient api;

  SyncState state = SyncState.offline;

  /// الخادم يرفض هذا الجهاز (401) برمز السبب: DEVICE_UNKNOWN (قاعدة جديدة أو خادم آخر)،
  /// DEVICE_DISABLED (موقوف من اللوحة)، DEVICE_TOKEN_INVALID (رمز جديد من اللوحة).
  /// يُعلن بعد رفضين متتاليين (لا إنذار من رد عابر)، ويزول مع أول اتصال ناجح.
  /// يظهر شريط «الجهاز غير مربوط» وزر «ربط من جديد»؛ البيع لا يتوقف.
  String? rejectCode;
  int _rejects = 0;
  bool get deviceRejected => rejectCode != null;

  /// المدير طلب فك ارتباط الجهاز من اللوحة: لا ورديات جديدة، ويظهر [unlinkCode] بعد الإغلاق ورفع كل شيء
  bool unlinkRequested = false;
  String? unlinkCode;
  DateTime? unlinkCodeExpires;
  /// سبب تعذّر إصدار الرمز (وردية مفتوحة، عمليات لم تُرفع)
  String? unlinkWaiting;

  /// اكتمل فك الارتباط من اللوحة (DEVICE_UNLINKED): شاشة الدخول تمسح بيانات الفرع وتعود لشاشة الربط
  bool get unlinked => rejectCode == 'DEVICE_UNLINKED';

  void _authOk() {
    _rejects = 0;
    rejectCode = null;
  }

  void _authFailed(Object e) {
    if (e is! ApiException || e.status != 401) return; // انقطاع أو خطأ آخر: لا يغيّر شيئًا
    // فك ارتباط مقصود من اللوحة بعد طلب ورمز: لا ينتظر رفضًا ثانيًا
    if (e.code == 'DEVICE_UNLINKED') {
      rejectCode = 'DEVICE_UNLINKED';
      return;
    }
    _rejects++;
    if (_rejects >= 2) rejectCode = e.code ?? 'DEVICE_UNKNOWN';
  }
  int pending = 0;
  DateTime? lastSync;
  Menu? menu;

  /// صور المنتجات المحفوظة على الجهاز (تظهر بلا إنترنت). null إن لم يتوفر مجلد للتخزين (اختبارات بقاعدة وهمية)
  ImageStore? _images;
  ImageStore? get images {
    if (_images != null) return _images;
    try {
      return _images = ImageStore(Directory(pth.join(db.dataDir, ImageStore.folder)));
    } catch (_) {
      return null;
    }
  }

  @visibleForTesting
  set images(ImageStore? s) => _images = s;

  /// ملف صورة المنتج على الجهاز إن وُجد
  File? imageFile(String path) => images?.fileFor(path);

  bool _imagesSyncing = false;
  Future<void> _syncImages(Menu m) async {
    final s = images;
    if (s == null || _imagesSyncing) return;
    _imagesSyncing = true;
    try {
      final paths = [for (final pr in m.products) if (pr.imageUrl != null && pr.imageUrl!.isNotEmpty) pr.imageUrl!];
      if (await s.sync(paths, api.fileUrl)) notifyListeners();
    } catch (e) {
      debugPrint('image sync failed: $e');
    } finally {
      _imagesSyncing = false;
    }
  }

  /// فرق ساعة الجهاز عن الخادم (موجب = الجهاز متقدم) من آخر مزامنة ناجحة.
  /// يوم العمل والفاتورة يُبنيان على ساعة الجهاز، فالساعة الخاطئة تضع مبيعات الوردية في يوم خاطئ.
  Duration? clockSkew;
  static const clockTolerance = Duration(minutes: 5);
  bool get clockWrong => clockSkew != null && clockSkew!.abs() > clockTolerance;

  /// يقارن ساعة الجهاز بوقت الخادم المرسل في الرد ([sentAt] وقت الإرسال: نصف زمن الرحلة يُطرح)
  void noteServerTime(String? serverTime, DateTime sentAt, {DateTime? now}) {
    final st = serverTime == null ? null : DateTime.tryParse(serverTime);
    if (st == null) return;
    final t = now ?? DateTime.now();
    final mid = sentAt.add(t.difference(sentAt) ~/ 2);
    clockSkew = mid.toUtc().difference(st.toUtc());
  }

  /// توقيع الفواتير على الجهاز (إن كان مربوطًا بالهيئة بمفتاحه)
  late final DeviceInvoiceSigner zatcaSigner = DeviceInvoiceSigner(db, DeviceKeyVault(SecureSecretStore(), api.config.deviceId), api.config.deviceId);

  /// حفظ الطلب: إن كان الجهاز مربوطًا بمفتاحه يُوقَّع مستند [zatca] (INVOICE أو CREDIT_NOTE)
  /// ويُحفظ معه. التوقيع لا يوقف البيع أبدًا: أي خطأ فيه يُسجَّل والطلب يُحفظ عاديًا.
  Future<void> saveOrder(Map<String, dynamic> order, {String? zatca, String? billingReference}) async {
    if (zatca != null) {
      try {
        if (await zatcaSigner.signAndSave(order, type: zatca, info: menu?.store.zatca, billingReference: billingReference)) return;
      } catch (e, st) {
        ErrorReporter.add(tr('تعذّر توقيع الفاتورة على الجهاز: {0}', [e]), st, screen: 'zatca');
      }
    }
    await db.saveOrder(order);
  }

  /// ربط بالهيئة ضاع رده الأخير: يُكمل من حالة الخادم إن كان مفتاح الجهاز المؤقت هو المحفوظ (يُستدعى مع كل قراءة للحالة)
  Future<bool> recoverZatcaLink(Map<String, dynamic> status) async {
    final id = api.config.deviceId;
    final done = await recoverLostLink(
      status: status,
      vault: DeviceKeyVault(SecureSecretStore(), id),
      onLinked: (cert, icv, pih) async {
        await db.set(certificateKvKey(id), jsonEncode(cert.toJson()));
        await db.set(chainKvKey(id), jsonEncode(ChainState(icv, pih).toJson()));
      },
    );
    if (done) {
      await zatcaSigner.reload();
      ErrorReporter.add(tr('أُكمل ربط الجهاز بالهيئة بعد انقطاع'), null, screen: 'zatca');
    }
    return done;
  }

  /// شعار المنشأة محفوظ محليًا (يظهر بدون إنترنت، ويُطبع في الفاتورة)
  Uint8List? logo;

  Timer? _pushTimer;
  Timer? _menuTimer;
  Timer? _pruneTimer;
  bool _busy = false;

  /// ح-04: علامة تغيّر المنيو كما وصلت مع آخر منيو؛ تختلف في رد الدفع = تعديل جديد في لوحة التحكم
  String? _menuStamp;
  bool _menuPulling = false;

  Future<void> start() async {
    final cached = await db.get('menu');
    if (cached != null) menu = Menu.fromJson(jsonDecode(cached));
    if (menu != null) activeCountry = menu!.store.country;
    final logoB64 = await db.get('logo_bytes');
    if (logoB64 != null && logoB64.isNotEmpty) logo = base64Decode(logoB64);
    try {
      await images?.load();
    } catch (_) {}
    await pullMenu();
    await pushNow();
    _pushTimer = Timer.periodic(const Duration(seconds: 15), (_) => pushNow());
    _menuTimer = Timer.periodic(const Duration(minutes: 5), (_) => pullMenu());
    // تنظيف القديم المُرسل: عند التشغيل ثم كل 12 ساعة
    _prune();
    _pruneTimer = Timer.periodic(const Duration(hours: 12), (_) => _prune());
  }

  Future<void> _prune() async {
    try {
      final n = await db.prune();
      if (n > 0) debugPrint('pruned $n old synced orders');
    } catch (e) {
      debugPrint('prune failed: $e');
    }
  }

  /// رقم الفاتورة التالي: تسلسل الجهاز داخل صيغة المنشأة (يعمل بلا إنترنت)
  Future<Map<String, dynamic>> nextInvoice() async {
    final seq = await db.nextInvoiceSeq();
    final t = menu?.store.invoiceTemplate;
    return {
      'invoiceSeq': seq,
      if (t != null && t.contains('{SEQ}')) 'invoiceNumber': t.replaceFirst('{SEQ}', seq.toString().padLeft(7, '0')),
    };
  }

  Future<void> pullMenu() async {
    if (_menuPulling) return;
    _menuPulling = true;
    try {
      final json = await api.getMenu();
      _menuStamp = json['menuStamp'] as String? ?? _menuStamp;
      await db.set('menu', jsonEncode(json));
      menu = Menu.fromJson(json);
      activeCountry = menu!.store.country;
      await db.bumpInvoiceSeq(menu!.store.lastInvoiceSeq);
      await _syncLogo(menu!.store.logoUrl);
      unawaited(_syncImages(menu!)); // في الخلفية: لا تؤخر المنيو ولا البيع
      state = SyncState.online;
      _authOk();
    } catch (e) {
      debugPrint('menu pull failed: $e');
      state = SyncState.offline;
      _authFailed(e);
    } finally {
      _menuPulling = false;
    }
    notifyListeners();
  }

  Future<void> _syncLogo(String? url) async {
    if (url == await db.get('logo_url')) return;
    if (url == null) {
      logo = null;
      await db.set('logo_bytes', '');
    } else {
      try {
        final r = await http.get(Uri.parse(api.fileUrl(url))).timeout(const Duration(seconds: 10));
        if (r.statusCode != 200) return;
        logo = r.bodyBytes;
        await db.set('logo_bytes', base64Encode(r.bodyBytes));
      } catch (e) {
        debugPrint('logo download failed: $e');
        return;
      }
    }
    await db.set('logo_url', url ?? '');
  }

  /// صور إيصالات المشتريات النقدية: تُحفظ على الجهاز وتُرفع بعد وصول حركة النقد للخادم (تعمل بلا اتصال)
  Future<void> savePettyReceipt(String id, List<int> bytes, String mime) =>
      db.set('petty_receipt:$id', jsonEncode({'mime': mime, 'b64': base64Encode(bytes)}));

  Future<void> uploadPettyReceipts() async {
    for (final key in await db.keysWithPrefix('petty_receipt:')) {
      final raw = await db.get(key);
      if (raw == null) continue;
      final m = jsonDecode(raw) as Map<String, dynamic>;
      try {
        await api.pettyReceipt(key.substring('petty_receipt:'.length), base64Decode(m['b64'] as String), m['mime'] as String);
        await db.delete(key);
      } on ApiException catch (e) {
        // 404: الحركة لم تصل بعد — نعيد في المزامنة القادمة. غير ذلك (صيغة مرفوضة): نتركها للمحاسب
        if (e.status != 404) {
          await db.delete(key);
          ErrorReporter.add(tr('تعذّر رفع صورة الإيصال: {0}', [e.message]), null, screen: 'sync');
        }
      } catch (_) {
        return; // لا اتصال
      }
    }
  }

  /// سجل رقابي: حذف وحدة من طلب لم يُدفع. يُحفظ محليًا فورًا (يعمل بلا اتصال) ويُرسل بعد المزامنة.
  /// لا يُفشل البيع أبدًا: أي خطأ هنا يُبتلع.
  Future<void> logCartRemoval(Map<String, dynamic> entry) async {
    try {
      await db.set('cartlog:${entry['id']}', jsonEncode(entry));
    } catch (e) {
      debugPrint('cart removal log failed: $e');
    }
  }

  Future<void> uploadCartRemovals() async {
    final keys = await db.keysWithPrefix('cartlog:');
    for (var i = 0; i < keys.length; i += 100) {
      final sent = <String>[];
      final items = <Map<String, dynamic>>[];
      for (final k in keys.skip(i).take(100)) {
        final raw = await db.get(k);
        if (raw == null) continue;
        try {
          items.add(jsonDecode(raw) as Map<String, dynamic>);
          sent.add(k);
        } catch (_) {
          await db.delete(k); // سجل تالف لا يُرجى منه شيء
        }
      }
      if (items.isEmpty) continue;
      try {
        await api.cartRemovals(items);
        for (final k in sent) {
          await db.delete(k); // الخادم يردّ بالمقبول والمرفوض؛ المرفوض لا يُصلحه التكرار
        }
      } on ApiException catch (e) {
        // خطأ طلب نهائي (غير المصادقة/الازدحام): لا نعيد الدفعة للأبد
        if (e.status >= 400 && e.status < 500 && e.status != 401 && e.status != 408 && e.status != 429) {
          for (final k in sent) {
            await db.delete(k);
          }
        }
        return;
      } catch (_) {
        return; // لا اتصال: تبقى للمحاولة التالية
      }
    }
  }

  Future<void> pushNow() async {
    if (_busy) return;
    _busy = true;
    try {
      final shifts = await db.pendingShifts();
      final rows = await db.pendingOrderRows();
      final orders = [for (final r in rows) r.order];
      final sentText = {for (final r in rows) r.order['id'] as String: r.sent};
      final moves = await db.pendingCashMovements();
      final status = await db.pendingStatus();
      if (shifts.isNotEmpty || orders.isNotEmpty || moves.isNotEmpty) {
        state = SyncState.syncing;
        notifyListeners();
      }
      // نرسل دائمًا (حتى بدون طلبات): الخادم يعرف بذلك أن الجهاز متصل وأنه لا يحمل مبيعات غير مرسلة.
      // هذا ما يسمح بإقفال الشهر بثقة.
      var backlog = const <Map<String, dynamic>>[];
      try {
        backlog = await zatcaSigner.signBacklog(menu?.store.zatca);
      } catch (e) {
        debugPrint('zatca backlog signing failed: $e');
      }
      final sentAt = DateTime.now();
      final res = await api.push(
        shifts: shifts,
        orders: orders,
        cashMovements: moves,
        pendingTotal: status.total,
        oldestOutsideBatch: status.oldestOutsideBatch,
        zatcaSignatures: backlog,
      );
      noteServerTime(res['serverTime'] as String?, sentAt);
      // تعديل في المنيو أو الأسعار أو الموظفين: يُسحب الآن بدل انتظار السحب الدوري (كل 5 دقائق)
      final stamp = res['menuStamp'] as String?;
      if (stamp != null && _menuStamp != null && stamp != _menuStamp) unawaited(pullMenu());
      zatcaSigner.markBacklogSent(backlog.map((b) => b['id'] as String));
      {
        await db.markShiftsSent(shifts);
        for (final r in res['orders'] as List) {
          if (r['result'] == 'rejected') {
            await db.markOrderRejected(r['id'], r['reason'] ?? '', sent: sentText[r['id']]);
            ErrorReporter.add(tr('طلب رفضه الخادم: {0}', [r['reason'] ?? '']), null, screen: 'sync');
          } else {
            await db.markOrderSynced(r['id'], sent: sentText[r['id']]); // accepted أو duplicate
          }
        }
        for (final r in (res['cashMovements'] as List?) ?? const []) {
          final rejected = r['result'] == 'rejected';
          await db.markCashMovement(r['id'], rejected ? 2 : 1);
          if (rejected) ErrorReporter.add(tr('حركة نقد رفضها الخادم: {0}', [r['reason'] ?? '']), null, screen: 'sync');
        }
        lastSync = DateTime.now();
      }
      state = SyncState.online;
      _authOk();
      await _syncUnlink(res['unlinkRequested'] == true);
      await ErrorReporter.flush(api);
      await uploadPettyReceipts();
      await uploadCartRemovals();
    } catch (e) {
      debugPrint('push failed (will retry): $e');
      state = SyncState.offline;
      _authFailed(e);
    } finally {
      pending = await db.pendingCount();
      _busy = false;
      notifyListeners();
    }
  }

  /// بعد كل دفعة: طلب الفصل ساري؟ إن لم يبق على الجهاز شيء يُطلب الرمز (ويُجدد عند انتهائه)
  Future<void> _syncUnlink(bool requested) async {
    unlinkRequested = requested;
    if (!requested) {
      unlinkCode = null;
      unlinkCodeExpires = null;
      unlinkWaiting = null;
      return;
    }
    if (unlinkCode != null && unlinkCodeExpires != null && DateTime.now().isBefore(unlinkCodeExpires!.subtract(const Duration(seconds: 30)))) return;
    final open = (await db.openShifts()).length;
    final n = await db.unsentCounts();
    final pending = n.orders + n.cash + n.shifts;
    unlinkCode = null;
    if (open > 0) {
      unlinkWaiting = tr('أغلق الوردية المفتوحة على هذا الجهاز');
      return;
    }
    if (pending > 0) {
      unlinkWaiting = tr('جارٍ رفع {0} عملية للخادم', [pending]);
      return;
    }
    try {
      final r = await api.unlinkCode(pending: 0, openShifts: 0);
      unlinkCode = r['code'] as String?;
      unlinkCodeExpires = DateTime.tryParse(r['expiresAt'] as String? ?? '');
      unlinkWaiting = null;
    } on ApiException catch (e) {
      unlinkWaiting = e.message;
    } catch (_) {
      // لا اتصال: يُعاد في الدفعة التالية
    }
  }

  @override
  void dispose() {
    _pushTimer?.cancel();
    _pruneTimer?.cancel();
    _menuTimer?.cancel();
    super.dispose();
  }
}
