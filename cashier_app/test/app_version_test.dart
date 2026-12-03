import 'package:pos_cashier/core/app_version.dart';
import 'package:pos_cashier/main.dart' show UpdateRequired;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('النسخة الافتراضية بصيغة الخادم ورقم البناء', () {
    expect(kAppVersion, '1.0.0+1');
    expect(kAppBuild, 1);
  });

  test('الحد من رأس الرد: يُقرأ، وغيابه يلغي القيد', () {
    readMinBuild({'x-min-app-build': '5'});
    expect(minAppBuild.value, 5);
    expect(appOutdated, isTrue);
    readMinBuild({});
    expect(minAppBuild.value, isNull);
    expect(appOutdated, isFalse);
  });

  testWidgets('شاشة «حدّث التطبيق» تعرض النسخة والحد', (tester) async {
    await tester.pumpWidget(const MaterialApp(home: Stack(children: [UpdateRequired(min: 7)])));
    expect(find.text('حدّث التطبيق لمتابعة البيع'), findsOneWidget);
    expect(find.textContaining('1.0.0+1'), findsOneWidget);
    expect(find.textContaining('(7)'), findsOneWidget);
  });
}
