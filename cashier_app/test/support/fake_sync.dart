import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/data/api_client.dart';
import 'package:pos_cashier/data/local_db.dart';
import 'package:pos_cashier/models/menu.dart';
import 'package:pos_cashier/sync/sync_service.dart';

/// قاعدة جهاز في الذاكرة لاختبارات الشاشات: ما تستعمله شاشة البيع فقط، وأي استدعاء آخر يفشل صراحة
/// (Fake) فيُعرف أن الشاشة بدأت تستعمل شيئًا جديدًا يحتاج تغطية.
class FakeDb extends Fake implements LocalDb {
  final kv = <String, String>{};
  final orders = <String, Map<String, dynamic>>{};
  final cashMoves = <Map<String, dynamic>>[];
  final shifts = <Map<String, dynamic>>[];
  List<Map<String, dynamic>> held = [];
  List<String> pinned = [];
  int _orderNo = 0;
  int _invoiceSeq = 0;

  /// نسخة كما تُحفظ فعلًا (عبر JSON)
  static T _json<T>(Object? v) => jsonDecode(jsonEncode(v)) as T;

  @override
  Future<String?> get(String key) async => kv[key];
  @override
  Future<void> set(String key, String value) async => kv[key] = value;
  @override
  Future<void> delete(String key) async => kv.remove(key);
  @override
  Future<List<String>> keysWithPrefix(String prefix) async => [for (final k in kv.keys) if (k.startsWith(prefix)) k];
  @override
  Future<int> nextOrderNumber() async => ++_orderNo;
  @override
  Future<int> nextInvoiceSeq() async => ++_invoiceSeq;
  @override
  Future<void> saveOrder(Map<String, dynamic> order) async => orders[order['id'] as String] = _json(order);
  @override
  Future<void> saveOrderWithKv(Map<String, dynamic> order, String key, String value) async {
    await saveOrder(order);
    kv[key] = value;
  }

  @override
  Future<List<Map<String, dynamic>>> heldOrders() async => _json<List>(held).cast<Map<String, dynamic>>();
  @override
  Future<void> saveHeldOrders(List<Map<String, dynamic>> list) async => held = _json<List>(list).cast<Map<String, dynamic>>();
  @override
  Future<List<String>> pinnedProducts() async => [...pinned];
  @override
  Future<void> savePinnedProducts(List<String> ids) async => pinned = [...ids];
  @override
  Future<List<String>> topProducts(String sinceIso, {int limit = 16}) async => const [];
  @override
  Future<List<Map<String, dynamic>>> awaitingDelivery(String sinceIso) async => [
        for (final o in orders.values)
          if (o['type'] == 'DRIVE_THRU' && o['deliveredAt'] == null && o['status'] == 'PAID') o
      ];
  @override
  Future<void> markDelivered(Map<String, dynamic> order) async =>
      orders[order['id'] as String]?['deliveredAt'] = DateTime.now().toUtc().toIso8601String();

  /// النقد المتوقع: الافتتاحي + المدفوع نقدًا (بعد الباقي) ± حركات النقد
  @override
  Future<int> expectedCash(Map<String, dynamic> shift) async {
    var cash = (shift['openingCash'] as int?) ?? 0;
    for (final o in orders.values) {
      if (o['status'] != 'PAID') continue;
      for (final p in o['payments'] as List) {
        if (p['method'] == 'CASH') cash += p['amount'] as int;
      }
    }
    for (final m in cashMoves) {
      cash += (m['type'] == 'OUT' ? -1 : 1) * (m['amount'] as int);
    }
    return cash;
  }

  @override
  Future<List<Map<String, dynamic>>> ordersSince(String isoTime) async =>
      [for (final o in orders.values) if ((o['createdAt'] as String).compareTo(isoTime) >= 0) _json(o)];
  @override
  Future<List<Map<String, dynamic>>> cashMovementsOf(String shiftId) async =>
      [for (final m in cashMoves) if (m['shiftId'] == shiftId) _json(m)];
  @override
  Future<void> saveCashMovement(Map<String, dynamic> m) async => cashMoves.add(_json(m));
  @override
  Future<void> saveShift(Map<String, dynamic> s) async => shifts.add(_json(s));

  // المزامنة في الخلفية (pushNow): لا شيء معلّق للإرسال في الاختبار
  @override
  Future<List<Map<String, dynamic>>> pendingShifts() async => const [];
  @override
  Future<List<Map<String, dynamic>>> pendingOrders({int limit = 100}) async => const [];
  @override
  Future<List<({Map<String, dynamic> order, String sent})>> pendingOrderRows({int limit = 100}) async => const [];
  @override
  Future<void> markShiftsSent(List<Map<String, dynamic>> sent) async {}
  @override
  Future<List<Map<String, dynamic>>> pendingCashMovements() async => const [];
  @override
  Future<int> pendingCount() async => 0;
  @override
  Future<({int total, String? oldestOutsideBatch})> pendingStatus({int batch = 100}) async => (total: 0, oldestOutsideBatch: null);
}

/// خدمة مزامنة بقاعدة في الذاكرة وخادم غير موجود (الشبكة تفشل فورًا كأن الجهاز بلا إنترنت)
SyncService fakeSync(Menu menu, {FakeDb? db}) {
  final api = ApiClient(DeviceConfig('http://127.0.0.1:9/api/v1', 'dev-1', 'tok'));
  return SyncService(db ?? FakeDb(), api)..menu = menu;
}
