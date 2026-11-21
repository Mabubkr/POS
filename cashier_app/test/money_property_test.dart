// ت-01 / ن-05: تطابق الأرقام بحسابات الكاشير نفسها.
//
// آلاف السلال العشوائية (أحجام، إضافات، كميات، عروض، خصم يدوي بالنسبة وبالمبلغ، أنواع الطلب،
// نقد بباقٍ ومدى وتقسيم) تُبنى بدالة الطلب التي يستعملها الكاشير، ثم يُتحقق من كل معادلة
// يتحقق منها الخادم قبل القبول، ومن أن الضريبة 15% من الإجمالي لآخر هللة.
//
// وتُكتب عيّنة ثابتة (400 طلب، بذرة ثابتة) في test/fixtures/random_orders.json يرسلها اختبار
// الخادم عبر المزامنة ويطابق بها التقارير والقيود. لو تغيّرت حسابات الكاشير فشل هذا الاختبار حتى
// تُحدَّث العيّنة: UPDATE_FIXTURES=1 flutter test test/money_property_test.dart
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/models/cart.dart';
import 'package:pos_cashier/models/menu.dart';
import 'package:pos_cashier/models/order_build.dart';
import 'package:pos_cashier/models/promotions.dart';

const fixturePath = 'test/fixtures/random_orders.json';

// أسعار شاملة الضريبة بكسور تعمّدًا (11.50، 17.25، 9.95، 0.05...) — منها صنف معفى (0%)
final catalog = <Map<String, dynamic>>[
  {'id': '00000000-0000-4000-8000-000000000001', 'categoryId': 'cat-coffee', 'name': 'إسبريسو', 'price': 1150, 'taxRateBp': 1500},
  {'id': '00000000-0000-4000-8000-000000000002', 'categoryId': 'cat-coffee', 'name': 'لاتيه', 'price': 1725, 'taxRateBp': 1500, 'sizeName': 'وسط'},
  {'id': '00000000-0000-4000-8000-000000000003', 'categoryId': 'cat-coffee', 'name': 'لاتيه', 'price': 2185, 'taxRateBp': 1500, 'sizeName': 'كبير'},
  {'id': '00000000-0000-4000-8000-000000000004', 'categoryId': 'cat-cold', 'name': 'موهيتو', 'price': 995, 'taxRateBp': 1500},
  {'id': '00000000-0000-4000-8000-000000000005', 'categoryId': 'cat-sweet', 'name': 'كوكيز', 'price': 333, 'taxRateBp': 1500},
  {'id': '00000000-0000-4000-8000-000000000006', 'categoryId': 'cat-sweet', 'name': 'كرواسون', 'price': 1100, 'taxRateBp': 1500},
  {'id': '00000000-0000-4000-8000-000000000007', 'categoryId': 'cat-cold', 'name': 'ماء', 'price': 100, 'taxRateBp': 0},
  {'id': '00000000-0000-4000-8000-000000000008', 'categoryId': 'cat-sweet', 'name': 'حلى صغير', 'price': 5, 'taxRateBp': 1500},
];
final modifiers = <Map<String, dynamic>>[
  {'id': '00000000-0000-4000-8000-0000000000a1', 'name': 'حليب شوفان', 'price': 300},
  {'id': '00000000-0000-4000-8000-0000000000a2', 'name': 'شوت إضافي', 'price': 575},
  {'id': '00000000-0000-4000-8000-0000000000a3', 'name': 'بدون سكر', 'price': 0},
  {'id': '00000000-0000-4000-8000-0000000000a4', 'name': 'كراميل', 'price': 199},
];
final promotions = <Map<String, dynamic>>[
  {'id': 'promo-sweet-20', 'name': 'الحلى 20%', 'kind': 'PERCENT', 'value': 20, 'categoryIds': ['cat-sweet']},
  {'id': 'promo-mojito-2x1', 'name': 'موهيتو 2+1', 'kind': 'BUY_GET', 'value': 100, 'buyQty': 2, 'getQty': 1, 'productIds': ['00000000-0000-4000-8000-000000000004']},
];

final products = [for (final p in catalog) Product.fromJson({...p, 'modifierGroupIds': const []})];
final mods = [for (final m in modifiers) Modifier.fromJson(m)];
final promos = [for (final p in promotions) Promotion.fromJson(p)];
const cash = Tender(id: '00000000-0000-4000-8000-0000000000c1', code: 'CASH', name: 'نقدًا', kind: 'CASH');
const mada = Tender(id: '00000000-0000-4000-8000-0000000000c2', code: 'MADA', name: 'مدى', kind: 'CARD');

/// سلة عشوائية بحسابات الكاشير، وطلبها المدفوع كما يُرسل
Map<String, dynamic> randomOrder(Random r, int n, {bool withPromos = true}) {
  final cart = Cart()
    ..promotions = withPromos ? promos : const []
    ..clock = () => DateTime(2026, 11, 21, 10, 30);
  cart.setChannel(OrderType.values[r.nextInt(OrderType.values.length)], null);
  final lines = 1 + r.nextInt(6);
  for (var i = 0; i < lines; i++) {
    final p = products[r.nextInt(products.length)];
    final chosen = <Modifier>[for (final m in mods) if (r.nextInt(5) == 0) m];
    cart.add(p, chosen);
    final l = cart.lines.last;
    l.quantity = 1 + r.nextInt(r.nextInt(4) == 0 ? 12 : 3);
  }
  switch (r.nextInt(4)) {
    case 0:
      cart.setDiscount(percent: 5 + r.nextInt(46), approvedBy: 'sup');
    case 1:
      cart.setDiscount(fixed: 1 + r.nextInt(cart.grossAfterPromo + 50), approvedBy: 'sup');
  }
  final total = cart.total;
  final at = '2026-11-21T07:30:00.000Z';
  final payments = <Map<String, dynamic>>[];
  switch (r.nextInt(3)) {
    case 0: // نقد بفئة أكبر
      final note = [500, 1000, 5000, 10000, 50000].firstWhere((v) => v >= total, orElse: () => total);
      payments.add(cash.payment('p$n-1', total, at, tendered: note));
    case 1:
      payments.add(mada.payment('p$n-1', total, at, reference: 'RRN$n'));
    default: // تقسيم
      final part = total <= 1 ? total : 1 + r.nextInt(total - 1);
      payments.add(cash.payment('p$n-1', part, at));
      if (total - part > 0) payments.add(mada.payment('p$n-2', total - part, at));
  }
  return paidOrderMap(
    cart: cart, id: 'o$n', invoice: const {}, shiftId: 'shift', userId: 'user', orderNumber: n,
    payments: payments, now: at,
  );
}

/// ما يتحقق منه الخادم قبل القبول (validateTotals في sync.service.ts) + سلامة الضريبة
List<String> problems(Map<String, dynamic> o) {
  final out = <String>[];
  final items = (o['items'] as List).cast<Map<String, dynamic>>();
  final subtotal = o['subtotal'] as int, discount = o['discount'] as int, vat = o['vatAmount'] as int, total = o['total'] as int;
  final itemsNet = items.fold<int>(0, (s, i) => s + (i['lineTotal'] as int));
  final gross = items.fold<int>(0, (s, i) => s + (i['unitPrice'] as int) * (i['quantity'] as int));
  if (itemsNet - discount != subtotal) out.add('الصافي: $itemsNet − $discount ≠ $subtotal');
  if (subtotal + vat != total) out.add('الإجمالي: $subtotal + $vat ≠ $total');
  if (subtotal < 0 || discount < 0 || vat < 0 || total < 0) out.add('قيمة سالبة');
  if (total > gross) out.add('الإجمالي أكبر من مجموع الأسعار');
  final pays = (o['payments'] as List).cast<Map<String, dynamic>>();
  final paid = pays.fold<int>(0, (s, p) => s + (p['amount'] as int));
  if (paid != total) out.add('المدفوع $paid ≠ $total');
  for (final p in pays) {
    if (p['tendered'] != null && (p['tendered'] as int) < (p['amount'] as int)) out.add('النقد المستلم أقل من المبلغ');
  }
  // الضريبة: كل الأسطر 15% → ضريبة الإجمالي = round(الإجمالي × 15 ÷ 115) بفارق هللة على الأكثر
  final allStd = items.every((i) => i['taxRateBp'] == 1500);
  final noTax = items.every((i) => i['taxRateBp'] == 0);
  // بلا خصم: ضريبة الأسطر مجموعة (فرق تقريب يصل نصف هللة لكل سطر)؛ مع الخصم: على الإجمالي بالضبط
  final exact = (total * 1500 / 11500).round();
  final tolerance = discount > 0 ? 0 : (items.length / 2).ceil();
  if (allStd && (vat - exact).abs() > tolerance) out.add('ضريبة $vat بدل $exact');
  if (noTax && vat != 0) out.add('ضريبة على صنف معفى');
  if (!allStd && vat > (total * 1500 / 11500).round() + 1) out.add('ضريبة أكبر من 15%');
  // كل سطر: الصافي + ضريبته = سعره
  for (final i in items) {
    final g = (i['unitPrice'] as int) * (i['quantity'] as int);
    final net = i['lineTotal'] as int;
    final rate = i['taxRateBp'] as int;
    if ((net - (g * 10000 / (10000 + rate)).round()).abs() > 0) out.add('صافي السطر');
  }
  return out;
}

/// العيّنة بلا المعرّفات العشوائية (تُولَّد معرّفات الأسطر من uuid عند كل تشغيل)
Map<String, dynamic> stable(Map<String, dynamic> o) => {
      for (final e in o.entries)
        if (e.key != 'id' && e.key != 'startedAt')
          e.key: e.value is List
              ? [for (final x in e.value as List) x is Map<String, dynamic> ? stable(x) : x]
              : e.value,
    };

void main() {
  test('10,000 سلة عشوائية: كل معادلات الخادم صحيحة والضريبة لآخر هللة', () {
    final r = Random(20261121);
    final failures = <String>[];
    var promoOrders = 0, discounted = 0;
    for (var n = 1; n <= 10000; n++) {
      final o = randomOrder(r, n);
      if (o['promotions'] != null) promoOrders++;
      if ((o['discount'] as int) > 0) discounted++;
      final p = problems(o);
      if (p.isNotEmpty && failures.length < 10) failures.add('طلب $n: ${p.join('، ')}\n${jsonEncode(o)}');
    }
    expect(failures, isEmpty, reason: failures.join('\n\n'));
    // العيّنة غطّت الحالات فعلًا
    expect(promoOrders, greaterThan(1000));
    expect(discounted, greaterThan(4000));
  });

  test('خصم يدوي بمبلغ أكبر من الطلب: يصير الطلب صفرًا ولا يُرفض', () {
    final cart = Cart();
    cart.add(products[4], const []); // كوكيز 3.33
    cart.setDiscount(fixed: 100000, approvedBy: 'sup');
    expect(cart.total, 0);
    expect(cart.vat, 0);
    expect(cart.subtotal, 0);
    expect(cart.discountNet, cart.lines.first.lineNet);
  });

  test('العيّنة الثابتة لاختبار الخادم مطابقة لحسابات الكاشير الحالية', () {
    final r = Random(7);
    final orders = [for (var n = 1; n <= 400; n++) randomOrder(r, n)];
    final fixture = {
      'note': 'مولّدة من cashier_app/test/money_property_test.dart — لا تُعدّل يدويًا',
      'catalog': catalog,
      'modifiers': modifiers,
      'promotions': promotions,
      'tenders': [
        {'id': cash.id, 'code': cash.code, 'kind': cash.kind},
        {'id': mada.id, 'code': mada.code, 'kind': mada.kind},
      ],
      'orders': [for (final o in orders) stable(o)],
    };
    final text = const JsonEncoder.withIndent(' ').convert(fixture);
    final file = File(fixturePath);
    if (Platform.environment['UPDATE_FIXTURES'] == '1' || !file.existsSync()) {
      file.createSync(recursive: true);
      file.writeAsStringSync('$text\n');
    }
    // نهايات الأسطر قد تتحول في ويندوز عند السحب من git
    expect(file.readAsStringSync().replaceAll('\r\n', '\n').trim(), text.trim(),
        reason: 'حسابات الكاشير تغيّرت: حدّث العيّنة بـ UPDATE_FIXTURES=1 وشغّل اختبار الخادم reconcile');
  });
}
