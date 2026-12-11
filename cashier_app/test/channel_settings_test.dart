// إعدادات المنشأة في الكاشير: بقاء قناة البيع بعد الطلب، ورقم السيارة إلزامي في الدرايف ثرو،
// وصلاحيات الموظف تسري فورًا من المنيو بلا خروج ودخول.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'sales_screen_test.dart' show cashier, onlyOrder, openSales, tapProduct, tapText;

Future<void> sellOne(WidgetTester tester) async {
  await tapProduct(tester, 'إسبريسو');
  await tapText(tester, 'نقدًا');
  await tapText(tester, 'طلب جديد');
}

void main() {
  testWidgets('افتراضيًا: بعد الطلب ترجع القناة للنوع الأول', (tester) async {
    final db = await openSales(tester);
    await tapText(tester, 'سفري');
    await sellOne(tester);
    expect(onlyOrder(db)['type'], 'TAKEAWAY');
    db.orders.clear();
    await sellOne(tester);
    expect(onlyOrder(db)['type'], 'DRIVE_THRU');
  });

  testWidgets('«يبقى على آخر نوع»: القناة لا تتغير بعد الطلب', (tester) async {
    final db = await openSales(tester, store: {'keepOrderType': true});
    await tapText(tester, 'سفري');
    await sellOne(tester);
    db.orders.clear();
    await sellOne(tester);
    expect(onlyOrder(db)['type'], 'TAKEAWAY');
  });

  testWidgets('رقم السيارة إلزامي: الدفع موقوف حتى يُدخل', (tester) async {
    final db = await openSales(tester, store: {'driveThruPlateRequired': true});
    await tapProduct(tester, 'إسبريسو');
    await tapText(tester, 'نقدًا');
    expect(db.orders, isEmpty);
    expect(find.text('رقم السيارة مطلوب في الدرايف ثرو'), findsOneWidget);
    await tester.enterText(find.widgetWithText(TextFormField, 'مطلوب'), 'أ ب ح 1234');
    await tester.pump();
    await tapText(tester, 'نقدًا');
    expect(onlyOrder(db)['carPlate'], 'أ ب ح 1234');
  });

  testWidgets('الولاء مفعّل: حقل جوال العميل يظهر في السفري ويُحفظ مع الطلب', (tester) async {
    final db = await openSales(tester, store: {'loyaltyEnabled': true});
    await tapText(tester, 'سفري');
    final field = find.widgetWithText(TextFormField, 'جوال العميل لنقاط الولاء (اختياري)');
    expect(field, findsOneWidget);
    await tester.enterText(field, '0501234567');
    await tester.pump();
    await tapProduct(tester, 'إسبريسو');
    await tapText(tester, 'نقدًا');
    expect(onlyOrder(db)['customerPhone'], '0501234567');
  });

  testWidgets('الولاء مفعّل: جوال خاطئ يوقف الدفع، وتركه فارغًا لا يمنع البيع', (tester) async {
    final db = await openSales(tester, store: {'loyaltyEnabled': true});
    await tapText(tester, 'سفري');
    await tester.enterText(find.widgetWithText(TextFormField, 'جوال العميل لنقاط الولاء (اختياري)'), '123');
    await tester.pump();
    await tapProduct(tester, 'إسبريسو');
    await tapText(tester, 'نقدًا');
    expect(db.orders, isEmpty);
    await tester.enterText(find.widgetWithText(TextFormField, 'جوال العميل لنقاط الولاء (اختياري)'), '');
    await tester.pump();
    await tapText(tester, 'نقدًا');
    expect(onlyOrder(db).containsKey('customerPhone'), isFalse);
  });

  testWidgets('الولاء مغلق (الافتراضي): لا حقل جوال في السفري', (tester) async {
    await openSales(tester);
    await tapText(tester, 'سفري');
    expect(find.widgetWithText(TextFormField, 'جوال العميل لنقاط الولاء (اختياري)'), findsNothing);
  });

  testWidgets('رقم السيارة اختياري افتراضيًا', (tester) async {
    final db = await openSales(tester);
    await tapProduct(tester, 'إسبريسو');
    await tapText(tester, 'نقدًا');
    expect(db.orders, hasLength(1));
  });

  testWidgets('صلاحية أُضيفت لدور الموظف تظهر في شاشة البيع دون خروج ودخول', (tester) async {
    // الكاشير دخل بلا صلاحية التوريد، والمنيو الأحدث يحمل دوره بالصلاحية
    await openSales(tester, user: cashier, users: [
      {'id': cashier.id, 'name': 'كاشير', 'role': {'permissions': [...cashier.permissions, 'supply.request']}},
    ]);
    expect(find.byTooltip('التوريد من المستودع'), findsOneWidget);
  });

  testWidgets('بدون الصلاحية في المنيو: لا أيقونة توريد', (tester) async {
    await openSales(tester, user: cashier);
    expect(find.byTooltip('التوريد من المستودع'), findsNothing);
  });
}
