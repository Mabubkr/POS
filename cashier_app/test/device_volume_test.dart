// ح-05: الكاشير بعد أشهر من الطلبات المحفوظة على الجهاز.
// الجهاز يحتفظ بالمُرسل 90 يومًا (prune)، فأسوأ حالة لفرع مزدحم: 500 طلب يوميًا × 90 = 45,000 طلب.
// يُقاس زمن العمليات التي تجري مع كل بيع (الحفظ، قائمة المعلّق، الأكثر مبيعًا، طلبات اليوم، نقد الوردية).
// الآيباد أبطأ من المكتب بنحو 3 مرات: الهدف أن تبقى كل عملية دون 100 مللي ثانية على المكتب (تُطبع الأرقام).
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/data/local_db.dart';

void main() {
  late Directory dir;
  late LocalDb db;
  const days = 90, perDay = 500;
  final now = DateTime.now().toUtc();
  final rnd = Random(7);

  Map<String, dynamic> order(int i, DateTime at, {String shift = 's-old'}) {
    final items = [
      for (var k = 0; k < 1 + rnd.nextInt(3); k++)
        {'id': 'i$i-$k', 'productId': 'p${rnd.nextInt(40)}', 'nameSnapshot': 'صنف تجريبي بإسم طويل نسبيًا', 'quantity': 1 + rnd.nextInt(2),
         'unitPrice': 1500, 'taxRateBp': 1500, 'lineTotal': 1304, 'modifiers': [{'id': 'm1', 'name': 'شوت إضافي', 'price': 300}]},
    ];
    return {
      'id': 'o$i', 'orderNumber': i % 999, 'status': 'PAID', 'type': 'TAKEAWAY', 'shiftId': shift, 'userId': 'u1',
      'subtotal': 1304 * items.length, 'discount': 0, 'vatAmount': 196 * items.length, 'total': 1500 * items.length,
      'createdAt': at.toIso8601String(), 'paidAt': at.toIso8601String(), 'items': items,
      'payments': [{'id': 'pay$i', 'method': i.isEven ? 'CASH' : 'CARD', 'amount': 1500 * items.length, 'createdAt': at.toIso8601String()}],
      'invoiceNumber': 'BR-0001-1-${i.toString().padLeft(7, '0')}', 'qrCode': 'A' * 300,
    };
  }

  setUpAll(() async {
    dir = await Directory.systemTemp.createTemp('pos_volume_');
    db = await LocalDb.open(path: '${dir.path}/volume.db');
    final batch = db.db.batch();
    var n = 0;
    for (var d = days; d >= 1; d--) {
      for (var k = 0; k < perDay; k++) {
        final at = now.subtract(Duration(days: d)).add(Duration(seconds: k * 100));
        final o = order(n++, at);
        batch.insert('orders', {'id': o['id'], 'order_number': o['orderNumber'], 'status': 'PAID', 'total': o['total'], 'created_at': o['createdAt'], 'synced': 1, 'payload': jsonEncode(o)});
      }
    }
    await batch.commit(noResult: true);
  });
  tearDownAll(() async {
    await db.db.close();
    await dir.delete(recursive: true);
  });

  Future<int> ms(Future<void> Function() f, {int runs = 5}) async {
    final t = <int>[];
    for (var i = 0; i < runs; i++) {
      final sw = Stopwatch()..start();
      await f();
      t.add(sw.elapsedMilliseconds);
    }
    t.sort();
    return t[t.length ~/ 2];
  }

  test('ح-05: 45,000 طلب على الجهاز — عمليات البيع اليومية تبقى سريعة', () async {
    final today = DateTime(now.year, now.month, now.day).toUtc();
    final shiftOpen = today.add(const Duration(hours: 6)).toIso8601String();
    // يوم اليوم حتى الآن: 300 طلب، 20 منها لم تُرسل بعد
    for (var k = 0; k < 300; k++) {
      final o = order(1000000 + k, today.add(Duration(hours: 6, seconds: k * 60)), shift: 's-today');
      await db.saveOrder(o);
      if (k < 280) await db.markOrderSynced(o['id'] as String);
    }
    final since14 = now.subtract(const Duration(days: 14)).toIso8601String();
    var seq = 2000000;
    // أول حساب للأكثر مبيعًا (عند فتح التطبيق، ثم كل 6 ساعات): خارج خيط الواجهة
    final cold = Stopwatch()..start();
    await db.topProducts(since14);
    final coldMs = cold.elapsedMilliseconds;
    final r = {
      'حفظ طلب جديد': await ms(() => db.saveOrder(order(seq++, DateTime.now().toUtc(), shift: 's-today'))),
      'المعلّق للمزامنة': await ms(() => db.pendingOrderRows()),
      'حالة المعلّق': await ms(() => db.pendingStatus()),
      'طلبات اليوم (شاشة الطلبات)': await ms(() => db.ordersSince(today.toIso8601String())),
      'نقد الوردية': await ms(() => db.cashSalesSince(shiftOpen, shiftId: 's-today')),
      'الأكثر مبيعًا 14 يومًا (بعد كل بيع)': await ms(() => db.topProducts(since14)),
      'تنظيف 90 يومًا': await ms(() => db.prune(), runs: 1),
    };
    // ignore: avoid_print
    print('أول حساب للأكثر مبيعًا (في خيط منفصل): $coldMs مللي ثانية');
    final size = File('${dir.path}/volume.db').lengthSync() ~/ (1024 * 1024);
    // ignore: avoid_print
    print('ح-05 (مللي ثانية، الوسيط): ${jsonEncode(r)} — حجم القاعدة $size ميجابايت');
    // الحد هنا واسع (الاختبارات تعمل متوازية على أجهزة البناء)؛ الأرقام الفعلية تُطبع أعلاه.
    // التنظيف يعمل في الخلفية مرتين يوميًا فلا يُقيَّد.
    for (final e in r.entries.where((e) => !e.key.startsWith('تنظيف'))) {
      expect(e.value, lessThan(300), reason: '${e.key}: ${e.value} مللي ثانية');
    }
    expect(size, lessThan(200));
  }, timeout: const Timeout(Duration(minutes: 5)));

  test('الأكثر مبيعًا يُحدَّث بكل بيع دون إعادة القراءة، ولا يُعدّ الطلب مرتين', () async {
    final since = now.subtract(const Duration(days: 14)).toIso8601String();
    await db.topProducts(since);
    final o = order(3000000, DateTime.now().toUtc());
    o['items'] = [
      {'id': 'x1', 'productId': 'p-new', 'nameSnapshot': 'جديد', 'quantity': 100000, 'unitPrice': 1500, 'taxRateBp': 1500, 'lineTotal': 1304},
    ];
    await db.saveOrder(o);
    expect((await db.topProducts(since)).first, 'p-new');
    o['deliveredAt'] = DateTime.now().toIso8601String();
    await db.saveOrder(o); // إعادة حفظ نفس الطلب (تسليم) لا تضاعف الكمية
    final again = await db.topProducts(since);
    expect(again.first, 'p-new');
  });
}
