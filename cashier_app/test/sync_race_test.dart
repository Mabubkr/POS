// تعديل أثناء المزامنة: إلغاء طلب أو تسليمه أو إغلاق الوردية بينما دفعة فيها النسخة السابقة
// في الطريق للخادم. رد الخادم على النسخة السابقة لا يعلّم النسخة الجديدة «أُرسلت»، فتصل في الدورة التالية.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/data/local_db.dart';

void main() {
  late Directory dir;
  late LocalDb db;
  setUp(() async {
    dir = await Directory.systemTemp.createTemp('pos_race_');
    db = await LocalDb.open(path: '${dir.path}/race.db');
  });
  tearDown(() async {
    await db.db.close();
    await dir.delete(recursive: true);
  });

  Map<String, dynamic> order(String status) => {
        'id': 'o1', 'orderNumber': 1, 'status': status, 'total': 2000, 'createdAt': '2026-11-21T10:00:00Z',
        'items': const [], 'payments': const [],
      };

  test('إلغاء الطلب أثناء إرسال نسخته المدفوعة: يبقى معلّقًا حتى تُرسل نسخة الإلغاء', () async {
    await db.saveOrder(order('PAID'));
    final inFlight = await db.pendingOrderRows();
    expect(inFlight.single.order['status'], 'PAID');

    await db.saveOrder(order('VOIDED')); // المشرف ألغى والدفعة لم يعد ردها
    await db.markOrderSynced('o1', sent: inFlight.single.sent); // رد الخادم على النسخة المدفوعة

    final next = await db.pendingOrderRows();
    expect(next.single.order['status'], 'VOIDED', reason: 'نسخة الإلغاء لم تصل بعد');
    await db.markOrderSynced('o1', sent: next.single.sent);
    expect(await db.pendingOrderRows(), isEmpty);
  });

  test('رفض النسخة السابقة لا يمس النسخة الجديدة', () async {
    await db.saveOrder(order('PAID'));
    final inFlight = await db.pendingOrderRows();
    await db.saveOrder(order('VOIDED'));
    await db.markOrderRejected('o1', 'سبب', sent: inFlight.single.sent);
    expect((await db.pendingOrderRows()).single.order['status'], 'VOIDED');
  });

  test('إغلاق الوردية أثناء إرسالها مفتوحة: تبقى معلّقة حتى يصل الإغلاق', () async {
    final open = {'id': 's1', 'userId': 'u', 'openedAt': '2026-11-21T06:00:00Z', 'openingCash': 10000};
    await db.saveShift(open);
    final inFlight = await db.pendingShifts();
    expect(inFlight.single.containsKey('closedAt'), isFalse);

    await db.saveShift({...open, 'closedAt': '2026-11-21T14:00:00Z', 'closingCash': 52000, 'expectedCash': 52000, 'endsDay': true});
    await db.markShiftsSent(inFlight);

    final next = await db.pendingShifts();
    expect(next.single['closedAt'], '2026-11-21T14:00:00Z', reason: 'الإغلاق لم يصل بعد');
    expect(next.single['endsDay'], isTrue);
    await db.markShiftsSent(next);
    expect(await db.pendingShifts(), isEmpty);
  });
}
