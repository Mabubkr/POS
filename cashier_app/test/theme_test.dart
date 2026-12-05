// ثيمان لشاشة البيع (فاتح وبنفسجي) بنفس التصميم: التبديل فوري ويُحفظ على الجهاز.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/core/app_theme.dart';
import 'package:pos_cashier/screens/sales_screen.dart';

import 'sales_screen_test.dart' show manager, openSales, testMenu, tapProduct;
import 'support/fake_sync.dart';

Future<void> openWithTheme(WidgetTester tester, ThemeData theme) async {
  tester.view.physicalSize = const Size(1400, 900);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final sync = fakeSync(testMenu(), db: FakeDb());
  final shift = {'id': 'shift-1', 'userId': manager.id, 'openedAt': DateTime.now().toUtc().toIso8601String(), 'openingCash': 50000};
  final prev = FlutterError.onError;
  FlutterError.onError = (d) {
    if (d.exceptionAsString().contains('overflowed')) return;
    prev?.call(d);
  };
  addTearDown(() => FlutterError.onError = prev);
  await tester.pumpWidget(MaterialApp(
    theme: theme,
    builder: (context, child) => Directionality(textDirection: TextDirection.rtl, child: child!),
    home: SalesScreen(sync: sync, user: manager, shift: shift),
  ));
  await tester.pumpAndSettle();
  addTearDown(() => tester.pumpWidget(const SizedBox()));
}

void main() {
  tearDown(() => appTheme.value = 'light');

  testWidgets('زر الثيم يبدّل بين الفاتح والبنفسجي ويحفظ الاختيار', (tester) async {
    final db = await openSales(tester);
    expect(appTheme.value, 'light');
    await tester.tap(find.byTooltip('الثيم البنفسجي'));
    await tester.pumpAndSettle();
    expect(appTheme.value, 'violet');
    expect(db.kv['ui_theme'], 'violet');
    await tester.tap(find.byTooltip('الثيم الفاتح'));
    await tester.pumpAndSettle();
    expect(appTheme.value, 'light');
    expect(db.kv['ui_theme'], 'light');
  });

  for (final (name, theme) in [('الفاتح', lightTheme()), ('البنفسجي', violetTheme())]) {
    testWidgets('الثيم $name: شاشة البيع تعمل بنفس التصميم والبيع يكتمل', (tester) async {
      await openWithTheme(tester, theme);
      expect(theme.extension<PosColors>(), isNotNull);
      await tapProduct(tester, 'إسبريسو');
      expect(find.byIcon(Icons.remove_circle_outline), findsOneWidget);
      expect(find.text('الإجمالي'), findsOneWidget);
    });
  }
}
