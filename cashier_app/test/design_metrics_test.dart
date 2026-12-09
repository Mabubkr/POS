/// مطابقة التصميم المعتمد: أحجام العناصر على لوحة 1920 (وتصغيرها بنسبة واحدة على الشاشات الأضيق).
/// حارس ضد رجوع الفروق في الأحجام التي لاحظها المستخدم.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/core/flat_icon.dart';

import 'sales_screen_test.dart' show openSales, tapProduct;

Size sizeOf(WidgetTester t, Finder f) => t.getSize(f.first);

Finder boxOfHeight(double h) => find.byWidgetPredicate((w) => w is Container && w.constraints == BoxConstraints.tightFor(height: h));

void main() {
  testWidgets('1920: أزرار الهيدر 52، أزرار الكمية 46، شريط الدفع 132، صندوق الإجمالي 76', (tester) async {
    await openSales(tester, size: const Size(1920, 1080));
    await tapProduct(tester, 'إسبريسو');

    final icons = find.byType(FlatIconButton);
    expect(icons, findsWidgets);
    for (final e in icons.evaluate()) {
      final s = tester.getSize(find.byWidget(e.widget));
      expect(s, const Size(52, 52), reason: 'زر هيدر ليس 52×52');
    }
    expect(sizeOf(tester, find.byTooltip('زيادة الكمية')), const Size(46, 46));
    expect(sizeOf(tester, find.byTooltip('تقليل الكمية')), const Size(46, 46));
    expect(sizeOf(tester, boxOfHeight(132)).height, 132);
    expect(sizeOf(tester, boxOfHeight(76)).height, 76);
  });

  testWidgets('1536 (ويندوز 125%): كل شيء بنسبة 0.8 من اللوحة، فتبقى النسب كما في التصميم', (tester) async {
    await openSales(tester, size: const Size(1536, 864));
    await tapProduct(tester, 'إسبريسو');
    const k = 1536 / 1920;
    for (final e in find.byType(FlatIconButton).evaluate()) {
      final s = tester.getSize(find.byWidget(e.widget));
      expect(s.width, closeTo(52 * k, 0.5));
      expect(s.height, closeTo(52 * k, 0.5));
    }
    expect(sizeOf(tester, find.byTooltip('زيادة الكمية')).width, closeTo(46 * k, 0.5));
    expect(sizeOf(tester, boxOfHeight(132)).height, closeTo(132 * k, 0.5));
  });

  testWidgets('1050 (آيباد): بلا تصغير، الأحجام كما هي', (tester) async {
    await openSales(tester, size: const Size(1050, 800));
    for (final e in find.byType(FlatIconButton).evaluate()) {
      expect(tester.getSize(find.byWidget(e.widget)), const Size(52, 52));
    }
  });

  testWidgets('لا يخرج أي عنصر عن حدود الشاشة على 1920 و1536', (tester) async {
    for (final w in [1920.0, 1536.0]) {
      await openSales(tester, size: Size(w, w * 9 / 16));
      for (final e in find.byType(FlatIconButton).evaluate()) {
        final r = tester.getRect(find.byWidget(e.widget));
        expect(r.left, greaterThanOrEqualTo(-0.5));
        expect(r.right, lessThanOrEqualTo(w + 0.5), reason: 'زر خارج الشاشة عند $w');
      }
      await tester.pumpWidget(const SizedBox());
    }
  });
}
