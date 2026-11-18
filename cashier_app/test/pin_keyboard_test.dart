// شاشة الرمز: الأرقام من لوحة المفاتيح (الصف العلوي واللوحة الرقمية والأرقام العربية) والمسح والإدخال.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/screens/pin_screen.dart';

import 'sales_screen_test.dart' show testMenu;
import 'support/fake_sync.dart';

void main() {
  testWidgets('لوحة المفاتيح تكتب الرمز وتمسحه وEnter يتحقق منه', (tester) async {
    await tester.pumpWidget(MaterialApp(home: PinScreen(sync: fakeSync(testMenu()))));
    await tester.pump();
    expect(find.text('○○○○'), findsOneWidget);

    await tester.sendKeyEvent(LogicalKeyboardKey.digit1);
    await tester.sendKeyEvent(LogicalKeyboardKey.numpad2);
    await tester.pump();
    expect(find.text('●●○○'), findsOneWidget);

    await tester.sendKeyEvent(LogicalKeyboardKey.backspace);
    await tester.pump();
    expect(find.text('●○○○'), findsOneWidget);

    // رمز خاطئ عبر Enter: رسالة ويُمسح الرمز
    await tester.sendKeyEvent(LogicalKeyboardKey.digit9);
    await tester.sendKeyEvent(LogicalKeyboardKey.digit9);
    await tester.sendKeyEvent(LogicalKeyboardKey.digit9);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(find.text('رمز غير صحيح'), findsOneWidget);
    expect(find.text('○○○○'), findsOneWidget);
  });
}
