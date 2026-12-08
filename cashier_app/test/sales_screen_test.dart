// شاشة البيع من الواجهة: البيع والمقاسات والإضافات، الدفع والتقسيم والباقي، التعليق والاسترجاع،
// الخصم وموافقة المشرف، والتحقق من الجوال، وحركات النقد — بقاعدة في الذاكرة ودون إنترنت.
import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/models/menu.dart';
import 'package:pos_cashier/screens/sales_screen.dart';

import 'support/fake_sync.dart';

const supervisorPin = '741852';

Menu testMenu({bool blind = false, Map<String, dynamic> store = const {}, List<Map<String, dynamic>> users = const []}) => Menu.fromJson(jsonDecode(jsonEncode({
      'store': {
        'blindCashCount': blind,
        'companyName': 'كيان', 'vatNumber': '310874375800003', 'branchName': 'فرع العليا',
        'orderTypes': ['DRIVE_THRU', 'TAKEAWAY'], 'invoiceTemplate': 'RYD-01-1-{SEQ}',
        ...store,
      },
      'categories': [
        {'id': 'coffee', 'name': 'قهوة'},
        {'id': 'bakery', 'name': 'مخبوزات'},
      ],
      'products': [
        {'id': 'esp', 'categoryId': 'coffee', 'name': 'إسبريسو', 'price': 1000},
        {'id': 'latte', 'categoryId': 'coffee', 'name': 'لاتيه', 'price': 1500, 'modifierGroupIds': ['milk']},
        {'id': 'latte-s', 'parentId': 'latte', 'categoryId': 'coffee', 'name': 'لاتيه صغير', 'sizeName': 'صغير', 'sizeCode': 'S', 'price': 1500, 'sortOrder': 0},
        {'id': 'latte-l', 'parentId': 'latte', 'categoryId': 'coffee', 'name': 'لاتيه كبير', 'sizeName': 'كبير', 'sizeCode': 'L', 'price': 1900, 'sortOrder': 1},
        {'id': 'croissant', 'categoryId': 'bakery', 'name': 'كرواسون', 'price': 800},
      ],
      'modifierGroups': [
        {'id': 'milk', 'name': 'الحليب', 'maxSelect': 1, 'modifiers': [
          {'id': 'oat', 'name': 'شوفان', 'price': 300},
        ]},
      ],
      'tables': [],
      'users': [
        {'id': 'sup', 'name': 'المشرف خالد', 'pinHash': sha256.convert(utf8.encode(supervisorPin)).toString(),
          'role': {'permissions': ['orders.discount', 'orders.void', 'orders.refund', 'shift.cash']}},
        ...users,
      ],
      'tenders': [
        {'id': 't-cash', 'code': 'CASH', 'name': 'نقدًا', 'kind': 'CASH'},
        {'id': 't-mada', 'code': 'MADA', 'name': 'مدى', 'kind': 'CARD'},
      ],
    })));

StaffUser staff(String id, List<String> permissions) =>
    StaffUser.fromJson({'id': id, 'name': id == 'owner' ? 'سارة' : 'كاشير', 'role': {'permissions': permissions}});

final manager = staff('owner', ['*']);
final cashier = staff('cashier', ['orders.create', 'orders.pay', 'shift.open', 'shift.close']);

/// خط الاختبارات (Ahem) يرسم كل حرف مربعًا بعرض حجمه، فالنص العربي أعرض بكثير من الحقيقي
/// ويظهر «تجاوز» وهمي في صفوف السلة الضيقة؛ نتجاهل هذا الخطأ وحده.
void ignoreTextOverflow() {
  final original = FlutterError.onError;
  FlutterError.onError = (details) {
    if (details.exceptionAsString().contains('overflowed')) return;
    original?.call(details);
  };
  addTearDown(() => FlutterError.onError = original);
}

/// يفتح شاشة البيع بوردية نقدها الافتتاحي 500 ريال
Future<FakeDb> openSales(WidgetTester tester, {StaffUser? user, bool blind = false, Map<String, String> kv = const {}, Size size = const Size(1400, 900), Map<String, dynamic> store = const {}, List<Map<String, dynamic>> users = const []}) async {
  ignoreTextOverflow();
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final db = FakeDb()..kv.addAll(kv);
  final sync = fakeSync(testMenu(blind: blind, store: store, users: users), db: db);
  final shift = {'id': 'shift-1', 'userId': (user ?? manager).id, 'openedAt': DateTime.now().toUtc().toIso8601String(), 'openingCash': 50000};
  // شاشة البيع فوق «شاشة الدخول» كما في التطبيق: إغلاق الوردية يرجع إليها
  final nav = GlobalKey<NavigatorState>();
  await tester.pumpWidget(MaterialApp(
    navigatorKey: nav,
    builder: (context, child) => Directionality(textDirection: TextDirection.rtl, child: child!),
    home: const Scaffold(body: Text('شاشة الدخول')),
  ));
  nav.currentState!.push(MaterialPageRoute<void>(builder: (_) => SalesScreen(sync: sync, user: user ?? manager, shift: shift)));
  await tester.pumpAndSettle();
  // إزالة الشاشة في النهاية توقف مؤقّتها الدوري
  addTearDown(() => tester.pumpWidget(const SizedBox()));
  return db;
}

/// بطاقة الصنف في شبكة المنيو (اسم الصنف يتكرر في سطر السلة بعد إضافته)
Future<void> tapProduct(WidgetTester tester, String name) async {
  await tester.tap(find.descendant(of: find.byType(GridView), matching: find.text(name)));
  await tester.pumpAndSettle();
}

Future<void> tapText(WidgetTester tester, String text) async {
  await tester.tap(find.text(text).last);
  await tester.pumpAndSettle();
}

/// قيمة صف «الإجمالي» في السلة
String totalShown(WidgetTester tester) {
  final row = find.ancestor(of: find.text('الإجمالي'), matching: find.byType(Row)).first;
  final texts = tester.widgetList<Text>(find.descendant(of: row, matching: find.byType(Text))).map((t) => t.data).toList();
  return texts.last!;
}

Map<String, dynamic> onlyOrder(FakeDb db) {
  expect(db.orders, hasLength(1));
  return db.orders.values.single;
}

void main() {
  testWidgets('بيع صنف مرتين بالنقد: الطلب يُحفظ بالضريبة والفاتورة، والسلة تفرغ، والطلب بانتظار التسليم', (tester) async {
    final db = await openSales(tester);
    await tapProduct(tester, 'إسبريسو');
    await tapProduct(tester, 'إسبريسو');
    expect(totalShown(tester), '20.00 ر.س');

    await tapText(tester, 'نقدًا');
    expect(find.text('طلب جديد'), findsOneWidget, reason: 'نافذة الإيصال');
    final o = onlyOrder(db);
    expect(o['status'], 'PAID');
    expect(o['type'], 'DRIVE_THRU', reason: 'أول نوع مفعّل هو الافتراضي');
    expect(o['total'], 2000);
    expect(o['vatAmount'], 261);
    expect(o['subtotal'] + o['vatAmount'], o['total']);
    expect(o['invoiceNumber'], 'RYD-01-1-0000001');
    expect(o['shiftId'], 'shift-1');
    expect(o['items'], [isA<Map>().having((i) => i['quantity'], 'quantity', 2).having((i) => i['unitPrice'], 'unitPrice', 1000)]);
    expect(o['payments'], [isA<Map>().having((p) => p['method'], 'method', 'CASH').having((p) => p['amount'], 'amount', 2000)]);

    await tapText(tester, 'طلب جديد');
    expect(totalShown(tester), '0.00 ر.س');
    expect(find.textContaining('بانتظار التسليم (1)'), findsOneWidget);
  });

  testWidgets('المقاس والإضافة: السعر = سعر المقاس + الإضافة، ويُحفظان في الطلب', (tester) async {
    final db = await openSales(tester);
    await tapProduct(tester, 'لاتيه');
    expect(find.text('المقاس'), findsOneWidget);
    await tapText(tester, 'كبير');
    await tapText(tester, 'شوفان +3.00 ر.س');
    await tapText(tester, 'إضافة 22.00 ر.س');
    expect(totalShown(tester), '22.00 ر.س');

    await tapText(tester, 'مدى');
    final item = (onlyOrder(db)['items'] as List).single as Map;
    expect(item['productId'], 'latte-l');
    expect(item['unitPrice'], 2200);
    expect((item['modifiers'] as List).single['id'], 'oat');
    expect((onlyOrder(db)['payments'] as List).single['method'], 'CARD');
  });

  testWidgets('البحث يجد الصنف من أي تصنيف ويطبّع الهمزات', (tester) async {
    await openSales(tester);
    final searchBox = find.byWidgetPredicate((w) => w is TextField && w.decoration?.hintText == 'بحث عن صنف');
    final grid = find.byType(GridView);
    expect(find.descendant(of: grid, matching: find.text('كرواسون')), findsOneWidget, reason: 'تبويب «الكل» هو الافتراضي ويعرض كل الأصناف');
    await tester.enterText(searchBox, 'كرواسون');
    await tester.pumpAndSettle();
    expect(find.descendant(of: grid, matching: find.text('كرواسون')), findsOneWidget);
    expect(find.descendant(of: grid, matching: find.text('إسبريسو')), findsNothing);
    await tester.enterText(searchBox, 'اسبريسو');
    await tester.pumpAndSettle();
    expect(find.descendant(of: grid, matching: find.text('إسبريسو')), findsOneWidget, reason: 'ا تطابق إ');
  });

  testWidgets('تقسيم الدفع: نقد وبطاقة بزر «الباقي» يغطيان الإجمالي', (tester) async {
    final db = await openSales(tester);
    await tapProduct(tester, 'إسبريسو');
    await tapProduct(tester, 'إسبريسو');
    await tapText(tester, 'تقسيم الدفع');
    expect(find.text('الدفع — 20.00 ر.س'), findsOneWidget);
    final fields = find.descendant(of: find.byType(AlertDialog), matching: find.byType(TextField));
    await tester.enterText(fields.at(0), '12');
    await tester.pumpAndSettle();
    // «الباقي» بجانب مدى يملأ المتبقي 8.00
    await tester.tap(find.descendant(of: find.byType(AlertDialog), matching: find.widgetWithText(TextButton, 'الباقي')).at(1));
    await tester.pumpAndSettle();
    await tapText(tester, 'تأكيد الدفع');

    final pays = onlyOrder(db)['payments'] as List;
    expect(pays.map((p) => [p['method'], p['amount']]).toList(), [['CASH', 1200], ['CARD', 800]]);
  });

  testWidgets('نقد أكثر من الإجمالي: يظهر الباقي للعميل، والدفعة بالإجمالي مع المستلم', (tester) async {
    final db = await openSales(tester);
    await tapProduct(tester, 'إسبريسو');
    await tapProduct(tester, 'إسبريسو');
    await tapText(tester, 'تقسيم الدفع');
    await tester.enterText(find.descendant(of: find.byType(AlertDialog), matching: find.byType(TextField)).at(0), '50');
    await tester.pumpAndSettle();
    expect(find.text('الباقي للعميل'), findsOneWidget);
    expect(find.text('30.00 ر.س'), findsOneWidget);
    await tapText(tester, 'تأكيد الدفع');

    final cash = (onlyOrder(db)['payments'] as List).single as Map;
    expect(cash['amount'], 2000);
    expect(cash['tendered'], 5000);
    expect(find.text('الباقي للعميل: 30.00 ر.س'), findsOneWidget);
  });

  testWidgets('تعليق الطلب باسم العميل ثم استرجاعه كما كان', (tester) async {
    final db = await openSales(tester);
    await tapProduct(tester, 'إسبريسو');
    await tester.tap(find.widgetWithText(OutlinedButton, 'تعليق'));
    await tester.pumpAndSettle();
    await tester.enterText(find.descendant(of: find.byType(AlertDialog), matching: find.byType(TextField)), 'أحمد');
    await tester.tap(find.descendant(of: find.byType(AlertDialog), matching: find.text('تعليق')));
    await tester.pumpAndSettle();
    expect(totalShown(tester), '0.00 ر.س');
    expect(db.held.single['label'], 'أحمد');
    expect(db.orders, isEmpty, reason: 'المعلّق ليس بيعًا');

    await tester.tap(find.widgetWithText(OutlinedButton, 'المعلّقة'));
    await tester.pumpAndSettle();
    await tapText(tester, 'أحمد');
    expect(totalShown(tester), '10.00 ر.س');
    expect(db.held, isEmpty);
  });

  testWidgets('لا يوجد زر لمسح الطلب كاملًا: الكاشير يعلّق أو يحذف أصنافًا، فلا طلب يختفي بلا أثر', (tester) async {
    await openSales(tester);
    await tapProduct(tester, 'إسبريسو');
    expect(find.byTooltip('مسح الطلب'), findsNothing);
    expect(find.byIcon(Icons.delete_sweep_outlined), findsNothing);
    expect(find.widgetWithText(OutlinedButton, 'تعليق'), findsOneWidget);
  });

  testWidgets('حذف وحدة من طلب لم يُدفع يُسجَّل للرقابة: من، ماذا، وإجمالي السلة قبل الحذف؛ والإضافة لا تُسجَّل', (tester) async {
    final db = await openSales(tester);
    List<Map<String, dynamic>> logs() => [
          for (final e in db.kv.entries)
            if (e.key.startsWith('cartlog:')) jsonDecode(e.value) as Map<String, dynamic>
        ];
    await tapProduct(tester, 'إسبريسو');
    await tapProduct(tester, 'إسبريسو'); // الكمية 2
    expect(logs(), isEmpty, reason: 'الإضافة ليست حذفًا');

    await tester.tap(find.byIcon(Icons.remove_circle_outline)); // 2 → 1
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.remove_circle_outline)); // 1 → اختفى السطر
    await tester.pumpAndSettle();
    expect(totalShown(tester), '0.00 ر.س');

    final l = logs()..sort((a, b) => (b['cartTotal'] as int).compareTo(a['cartTotal'] as int));
    expect(l.length, 2);
    expect(l.map((e) => e['cartTotal']), [2000, 1000], reason: 'إجمالي السلة قبل كل حذف');
    for (final e in l) {
      expect(e['name'], 'إسبريسو');
      expect(e['unitPrice'], 1000);
      expect(e['quantity'], 1);
      expect(e['userId'], 'owner');
      expect(e['shiftId'], 'shift-1');
      expect(e['productId'], 'esp');
      expect(DateTime.tryParse(e['at'] as String), isNotNull);
    }
    expect(l.map((e) => e['id']).toSet().length, 2, reason: 'معرّف فريد لكل حذف (للإرسال الآمن المتكرر)');
    expect(db.orders, isEmpty);
  });

  testWidgets('خصم 10% بصلاحية الكاشير: الإجمالي ينقص والطلب يحمل الخصم ومن وافق', (tester) async {
    final db = await openSales(tester);
    await tapProduct(tester, 'إسبريسو');
    await tapProduct(tester, 'إسبريسو');
    await tester.tap(find.widgetWithText(OutlinedButton, 'خصم'));
    await tester.pumpAndSettle();
    await tapText(tester, '10%');
    expect(find.text('الخصم 10%'), findsOneWidget);
    expect(totalShown(tester), '18.00 ر.س');

    await tapText(tester, 'نقدًا');
    final o = onlyOrder(db);
    expect(o['total'], 1800);
    expect(o['discountById'], 'owner');
    expect(o['discount'], greaterThan(0));
  });

  testWidgets('كاشير بلا صلاحية الخصم: يلزم رمز المشرف، والرمز الخاطئ لا يمرّ', (tester) async {
    final db = await openSales(tester, user: cashier);
    await tapProduct(tester, 'إسبريسو');
    await tester.tap(find.widgetWithText(OutlinedButton, 'خصم'));
    await tester.pumpAndSettle();
    await tapText(tester, '10%');
    expect(find.text('موافقة المشرف'), findsOneWidget);

    await tester.enterText(find.widgetWithText(TextField, 'رمز المشرف'), '111111');
    await tapText(tester, 'موافقة');
    expect(find.text('رمز غير صحيح'), findsOneWidget);
    expect(find.text('الخصم 10%'), findsNothing);

    await tester.enterText(find.widgetWithText(TextField, 'رمز المشرف'), supervisorPin);
    await tapText(tester, 'موافقة');
    expect(find.text('الخصم 10%'), findsOneWidget);
    await tapText(tester, 'نقدًا');
    expect(onlyOrder(db)['discountById'], 'sup');
  });

  testWidgets('جوال عميل غير صحيح يوقف الدفع برسالة ولا يُحفظ طلب', (tester) async {
    final db = await openSales(tester);
    await tapProduct(tester, 'إسبريسو');
    await tester.enterText(find.widgetWithText(TextFormField, 'جوال العميل'), '12345');
    await tester.pump();
    await tapText(tester, 'نقدًا');
    expect(find.text('رقم الجوال غير صحيح (مثال: 0501234567)'), findsOneWidget);
    expect(db.orders, isEmpty);
  });

  testWidgets('نافذة ضيقة (آيباد): الأدوات الثانوية في «المزيد» ولا يُفقد منها شيء', (tester) async {
    await openSales(tester, size: const Size(1050, 800));
    expect(find.textContaining('فرع العليا · '), findsOneWidget, reason: 'اسم الفرع في الشريط');
    expect(find.byTooltip('جهاز الشبكة'), findsNothing);
    expect(find.byTooltip('إغلاق الوردية'), findsOneWidget);
    await tester.tap(find.byTooltip('المزيد'));
    await tester.pumpAndSettle();
    for (final t in ['حركة نقد: إيداع، مصروف نثري، فكة', 'جهاز الشبكة', 'إعدادات الطابعة']) {
      expect(find.text(t), findsOneWidget, reason: t);
    }
    await tester.tap(find.text('حركة نقد: إيداع، مصروف نثري، فكة'));
    await tester.pumpAndSettle();
    expect(find.text('المتوقع في الدرج الآن: 500.00 ر.س'), findsOneWidget);
  });

  testWidgets('حركة نقد: الإخراج بأكثر من المتوقع في الدرج مرفوض، والصحيح يُسجَّل وينقص المتوقع', (tester) async {
    final db = await openSales(tester);
    await tester.tap(find.byTooltip('حركة نقد: إيداع، مصروف نثري، فكة'));
    await tester.pumpAndSettle();
    expect(find.text('المتوقع في الدرج الآن: 500.00 ر.س'), findsOneWidget);
    final amount = find.widgetWithText(TextField, 'المبلغ (ريال)');
    await tester.enterText(amount, '600');
    await tester.pumpAndSettle();
    expect(find.textContaining('أكبر من النقد المتوقع في الدرج'), findsOneWidget);
    expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'إخراج')).onPressed, isNull);

    await tester.enterText(amount, '100');
    await tester.pumpAndSettle();
    await tapText(tester, 'إخراج');
    final move = db.cashMoves.single;
    expect(move['type'], 'OUT');
    expect(move['reason'], 'BANK_DEPOSIT');
    expect(move['amount'], 10000);
    expect(move['shiftId'], 'shift-1');
    expect(find.textContaining('المتوقع في الدرج الآن 400.00 ر.س'), findsOneWidget);
  });

  testWidgets('إغلاق الوردية: تقرير Z بالمبيعات وحركات النقد والعجز، ثم الرجوع لشاشة الدخول', (tester) async {
    final db = await openSales(tester);
    await tapProduct(tester, 'إسبريسو');
    await tapText(tester, 'نقدًا');
    await tapText(tester, 'طلب جديد');
    // إخراج 10 ريالات من الدرج
    await tester.tap(find.byTooltip('حركة نقد: إيداع، مصروف نثري، فكة'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, 'المبلغ (ريال)'), '10');
    await tester.pumpAndSettle();
    await tapText(tester, 'إخراج');

    await tester.tap(find.byTooltip('إغلاق الوردية'));
    await tester.pumpAndSettle();
    // المتوقع: 500 افتتاحي + 10 مبيعات نقدية − 10 إخراج = 500؛ المعدود 495
    expect(find.text('النقد المتوقع في الدرج: 500.00 ر.س'), findsOneWidget);
    final count = find.widgetWithText(TextField, 'النقد المعدود فعليًا (ريال)');
    // الحقل الفارغ لا يُغلق (الفراغ ليس صفرًا)
    expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'إغلاق')).onPressed, isNull);
    await tester.enterText(count, '495');
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'إغلاق'));
    await tester.pumpAndSettle();
    // فرق: تأكيد قبل الإغلاق
    expect(find.text('عجز في الصندوق: 5.00 ر.س'), findsOneWidget);
    await tapText(tester, 'تأكيد الإغلاق');

    expect(find.text('تقرير إغلاق الوردية (Z)'), findsOneWidget);
    Finder row(String label) => find.ancestor(of: find.text(label), matching: find.byType(Row)).first;
    expect(find.descendant(of: row('عدد الطلبات المدفوعة'), matching: find.text('1')), findsOneWidget);
    expect(find.descendant(of: row('المبيعات النقدية'), matching: find.text('10.00 ر.س')), findsOneWidget);
    expect(find.descendant(of: row('إيداع بنكي'), matching: find.text('-10.00 ر.س')), findsOneWidget);
    expect(find.descendant(of: row('النقد المعدود'), matching: find.text('495.00 ر.س')), findsOneWidget);
    expect(find.descendant(of: row('عجز في الصندوق'), matching: find.text('-5.00 ر.س')), findsOneWidget);
    expect(find.text('أُرسلت كل بيانات الجهاز للخادم'), findsOneWidget);
    final closed = db.shifts.single;
    expect([closed['closingCash'], closed['expectedCash']], [49500, 50000]);

    await tapText(tester, 'تم');
    expect(find.text('شاشة الدخول'), findsOneWidget);
  });

  testWidgets('فرق عند الإغلاق: «رجوع للعدّ» يعيد النافذة بالمبلغ، والتصحيح يُغلق دون سؤال', (tester) async {
    final db = await openSales(tester);
    await tester.tap(find.byTooltip('إغلاق الوردية'));
    await tester.pumpAndSettle();
    final count = find.widgetWithText(TextField, 'النقد المعدود فعليًا (ريال)');
    await tester.enterText(count, '0');
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'إغلاق'));
    await tester.pumpAndSettle();
    expect(find.text('عجز في الصندوق: 500.00 ر.س'), findsOneWidget);
    await tapText(tester, 'رجوع للعدّ');
    expect(db.shifts, isEmpty, reason: 'لم تُغلق');
    expect(tester.widget<TextField>(count).controller!.text, '0', reason: 'المبلغ المُدخل باقٍ');
    await tester.enterText(count, '500');
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'إغلاق'));
    await tester.pumpAndSettle();
    expect(find.text('تقرير إغلاق الوردية (Z)'), findsOneWidget);
    expect(find.text('الصندوق مطابق'), findsOneWidget);
    expect(db.shifts.single['closingCash'], 50000);
  });

  testWidgets('العدّ الأعمى: نافذة الإغلاق لا تعرض النقد المتوقع', (tester) async {
    await openSales(tester, blind: true);
    await tester.tap(find.byTooltip('إغلاق الوردية'));
    await tester.pumpAndSettle();
    expect(find.textContaining('النقد المتوقع في الدرج'), findsNothing);
    expect(find.text('عُدّ النقد في الدرج وأدخل المبلغ. يظهر الفرق بعد الإدخال.'), findsOneWidget);
  });

  group('جهاز الشبكة (المحاكاة)', () {
    const sim = {'terminal_type': 'simulator', 'terminal_sim': 'approve'};

    testWidgets('ضغطة مدى ترسل المبلغ للجهاز، والموافقة تملأ رقم العملية ثم يُحفظ الطلب', (tester) async {
      final db = await openSales(tester, kv: sim);
      await tapProduct(tester, 'إسبريسو');
      await tester.tap(find.text('مدى').last);
      await tester.pump();
      await tester.pump();
      expect(find.text('بانتظار العميل على جهاز الشبكة…'), findsOneWidget);
      expect(db.orders, isEmpty, reason: 'لا يُحفظ قبل رد الجهاز');
      await tester.pump(const Duration(seconds: 3));
      await tester.pumpAndSettle();
      expect(find.textContaining('معتمدة'), findsOneWidget);
      await tapText(tester, 'تأكيد الدفع');
      final pay = (onlyOrder(db)['payments'] as List).single as Map;
      expect(pay['method'], 'CARD');
      expect(pay['amount'], 1000);
      expect(pay['reference'], matches(RegExp(r'^\d{12}$')));
    });

    testWidgets('الرفض يُعرض بسببه ولا يُحفظ الطلب', (tester) async {
      final db = await openSales(tester, kv: {...sim, 'terminal_sim': 'decline'});
      await tapProduct(tester, 'إسبريسو');
      await tester.tap(find.text('مدى').last);
      await tester.pump();
      await tester.pump(const Duration(seconds: 3));
      await tester.pumpAndSettle();
      expect(find.textContaining('مرفوضة'), findsOneWidget);
      expect(find.text('إعادة الإرسال'), findsOneWidget);
      final confirm = tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'تأكيد الدفع'));
      expect(confirm.onPressed, isNull);
      await tapText(tester, 'إلغاء');
      expect(db.orders, isEmpty);
    });

    testWidgets('إلغاء الدفع بعد الموافقة يعكس الخصم على الجهاز أولًا', (tester) async {
      final db = await openSales(tester, kv: sim);
      await tapProduct(tester, 'إسبريسو');
      await tester.tap(find.text('مدى').last);
      await tester.pump();
      await tester.pump(const Duration(seconds: 3));
      await tester.pumpAndSettle();
      await tapText(tester, 'إلغاء');
      expect(find.text('إلغاء الدفع'), findsOneWidget);
      await tapText(tester, 'إلغاء الخصم');
      expect(find.text('تأكيد الدفع'), findsNothing, reason: 'أُغلقت نافذة الدفع');
      expect(db.orders, isEmpty);
    });

    testWidgets('تقسيم: نقد ومدى، والبطاقة لا تُقبل قبل الجهاز', (tester) async {
      final db = await openSales(tester, kv: sim);
      await tapProduct(tester, 'إسبريسو');
      await tapText(tester, 'تقسيم الدفع');
      final fields = find.descendant(of: find.byType(AlertDialog), matching: find.byType(TextField));
      await tester.enterText(fields.at(0), '4');
      await tester.enterText(fields.at(1), '6');
      await tester.pumpAndSettle();
      expect(find.text('أرسل مبلغ مدى لجهاز الشبكة'), findsOneWidget);
      await tapText(tester, 'إرسال للجهاز');
      await tester.pump(const Duration(seconds: 3));
      await tester.pumpAndSettle();
      await tapText(tester, 'تأكيد الدفع');
      final pays = (onlyOrder(db)['payments'] as List).cast<Map>();
      expect(pays.map((p) => [p['method'], p['amount']]).toList(), [['CASH', 400], ['CARD', 600]]);
    });
  });
}
