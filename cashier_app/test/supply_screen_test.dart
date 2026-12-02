import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/data/api_client.dart';
import 'package:pos_cashier/screens/supply_screen.dart';

import 'sales_screen_test.dart' show ignoreTextOverflow, manager, testMenu;
import 'support/fake_sync.dart';

/// خادم وهمي للتوريد: يسجّل ما أُرسل
class FakeSupplyApi extends ApiClient {
  FakeSupplyApi() : super(DeviceConfig('http://127.0.0.1:9/api/v1', 'dev-1', 'tok'));
  final sent = <Map<String, dynamic>>[];
  final received = <Map<String, dynamic>>[];
  String issuedStatus = 'ISSUED';

  @override
  Future<Map<String, dynamic>> supplyOverview() async => {
        'suggestion': {
          'branchId': 'b1',
          'coverDays': 2,
          'items': [
            {'itemId': 'milk', 'name': 'حليب', 'baseUnit': 'مل', 'packUnit': 'كرتون', 'packFactor': '1000', 'onHand': '500', 'pending': '0', 'suggested': '3000', 'minQty': '1000', 'maxQty': '3500'},
            {'itemId': 'cups', 'name': 'أكواب', 'baseUnit': 'حبة', 'packUnit': null, 'packFactor': '1', 'onHand': '200', 'pending': '0', 'suggested': '0', 'minQty': null, 'maxQty': null},
          ],
        },
        'open': [
          {'id': 'r1', 'number': 'SR-000007', 'status': issuedStatus, 'lines': 1, 'sourceName': 'المستودع الرئيسي'},
        ],
        'recent': [],
        'deliveries': [
          {
            'id': 'po1', 'number': 'PO-000003', 'supplierName': 'مزرعة الخير', 'deliveryDate': '2026-11-21', 'status': 'SENT', 'canAdjust': true,
            'lines': [
              {'id': 'pl1', 'name': 'بيض', 'baseUnit': 'حبة', 'storageUnit': 'طبق', 'storageFactor': '30', 'quantity': '240', 'receivedQty': deliveryGot},
            ],
          },
        ],
      };

  String? deliveryGot;
  final delivered = <Map<String, dynamic>>[];
  final adjusted = <Map<String, dynamic>>[];

  @override
  Future<Map<String, dynamic>> deliveryReceive(String id, Map<String, dynamic> body) async {
    delivered.add(body);
    deliveryGot = (body['lines'] as List).first['receivedQty'];
    return {'id': id};
  }

  @override
  Future<Map<String, dynamic>> deliveryAdjust(String id, Map<String, dynamic> body) async {
    adjusted.add(body);
    return {'id': id};
  }

  @override
  Future<Map<String, dynamic>> supplyRequest(String id) async => {
        'id': id,
        'number': 'SR-000007',
        'lines': [
          {'id': 'l1', 'name': 'حليب', 'baseUnit': 'مل', 'storageUnit': 'كرتون', 'storageFactor': '1000', 'issuedQty': '2000', 'issueLots': [{'expiryDate': '2026-11-30', 'qty': '1500'}, {'expiryDate': '2026-11-25', 'qty': '500'}]},
        ],
      };

  @override
  Future<Map<String, dynamic>> supplyCreate(Map<String, dynamic> body) async {
    sent.add(body);
    return {'id': 'r2', 'number': 'SR-000008'};
  }

  @override
  Future<Map<String, dynamic>> supplyReceive(String id, Map<String, dynamic> body) async {
    received.add(body);
    issuedStatus = 'RECEIVED';
    return {'id': id, 'status': 'RECEIVED'};
  }
}

Future<FakeSupplyApi> open(WidgetTester tester) async {
  ignoreTextOverflow();
  tester.view.physicalSize = const Size(1280, 900);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final api = FakeSupplyApi();
  await tester.pumpWidget(MaterialApp(home: SupplyScreen(sync: fakeSync(testMenu()), user: manager, api: api)));
  await tester.pumpAndSettle();
  return api;
}

void main() {
  test('الكمية بوحدة التخزين', () {
    expect(packLabel(3200, 'مل', 'كرتون', 1000), '3 كرتون + 200 مل');
    expect(packLabel(3000, 'مل', 'كرتون', 1000), '3 كرتون');
    expect(packLabel(40, 'حبة', null, 1), '40 حبة');
  });

  testWidgets('الطلب المقترح بالكراتين، والزيادة كرتون كامل، والإرسال بالوحدة الأساسية', (tester) async {
    final api = await open(tester);
    expect(find.text('حليب'), findsOneWidget);
    expect(find.text('3 كرتون'), findsOneWidget);
    expect(find.text('أكواب'), findsNothing, reason: 'لا اقتراح ولا مستوى');

    await tester.tap(find.byTooltip('زيادة'));
    await tester.pump();
    expect(find.text('4 كرتون'), findsOneWidget);
    await tester.tap(find.textContaining('إرسال الطلب'));
    await tester.pumpAndSettle();
    expect(api.sent.single['userId'], 'owner');
    expect(api.sent.single['lines'], [
      {'itemId': 'milk', 'quantity': '4000', 'suggestedQty': '3000'},
    ]);
  });

  testWidgets('الاستلام: النقص يحتاج سببًا، ثم يُرسل ما وصل فعلًا', (tester) async {
    final api = await open(tester);
    await tester.tap(find.textContaining('الطلبات'));
    await tester.pumpAndSettle();
    expect(find.textContaining('بانتظار الاستلام'), findsOneWidget);
    await tester.tap(find.widgetWithText(FilledButton, 'استلام'));
    await tester.pumpAndSettle();

    expect(find.text('أقرب انتهاء 2026-11-25'), findsOneWidget);
    await tester.enterText(find.widgetWithText(TextField, 'المستلم'), '1500');
    await tester.pump();
    await tester.tap(find.text('تأكيد الاستلام'));
    await tester.pump();
    expect(find.textContaining('اكتب سبب النقص'), findsOneWidget);
    expect(api.received, isEmpty);

    // السبب باختيار جاهز من القائمة بلا كتابة
    await tester.tap(find.byType(DropdownButtonFormField<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('تالف أو مكسور').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('تأكيد الاستلام'));
    await tester.pumpAndSettle();
    expect(api.received.single['lines'], [
      {'lineId': 'l1', 'receivedQty': '1500', 'shortReasonCode': 'DAMAGED'},
    ]);
    expect(find.textContaining('مستلم'), findsWidgets);
  });

  testWidgets('طلب جديد: كتابة الكمية مباشرة (أرقام عربية أيضًا) بدل الضغط على +', (tester) async {
    await open(tester);
    await tester.tap(find.text('كل الأصناف'));
    await tester.pumpAndSettle();
    // أول صنف بلا وحدة تعبئة: اضغط الرقم واكتب 10000
    final first = find.byTooltip('اضغط لكتابة الكمية').first;
    await tester.tap(first);
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), '١٠٠٠٠');
    await tester.tap(find.widgetWithText(FilledButton, 'تم'));
    await tester.pumpAndSettle();
    expect(find.textContaining('10000'), findsWidgets);
  });

  testWidgets('توريد المورّد: تعديل الكمية قبل الموعد، ثم الاستلام بفرق وسببه', (tester) async {
    final api = await open(tester);
    await tester.tap(find.textContaining('من المورّدين'));
    await tester.pumpAndSettle();
    expect(find.textContaining('مزرعة الخير'), findsOneWidget);
    expect(find.textContaining('بيض 8 طبق'), findsOneWidget);

    await tester.tap(find.widgetWithText(TextButton, 'تعديل'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, 'بيض'), '210');
    await tester.tap(find.widgetWithText(FilledButton, 'حفظ'));
    await tester.pumpAndSettle();
    expect(api.adjusted.single['lines'], [{'lineId': 'pl1', 'quantity': '210'}]);

    await tester.tap(find.widgetWithText(FilledButton, 'استلام'));
    await tester.pumpAndSettle();
    expect(find.textContaining('المطلوب'), findsOneWidget);
    await tester.enterText(find.widgetWithText(TextField, 'المستلم'), '230');
    await tester.pump();
    // «أخرى» تفتح حقل كتابة حرة، ويُرسل كودها مع النص
    await tester.tap(find.byType(DropdownButtonFormField<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('أخرى').last);
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, 'اكتب السبب'), 'طبق ناقص');
    await tester.tap(find.text('تأكيد الاستلام'));
    await tester.pumpAndSettle();
    expect(api.delivered.single['lines'], [{'lineId': 'pl1', 'receivedQty': '230', 'shortReasonCode': 'OTHER', 'shortReason': 'طبق ناقص'}]);
    expect(find.textContaining('بيض 7 طبق + 20 حبة'), findsOneWidget);
  });
}
