import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/models/cart.dart';
import 'package:pos_cashier/models/menu.dart';
import 'package:pos_cashier/models/promotions.dart';

Menu _menu() => Menu.fromJson({
      'store': null,
      'categories': [
        {'id': 'c1', 'name': 'قهوة'},
        {'id': 'c2', 'name': 'حلويات'}
      ],
      'products': [
        {'id': 'latte', 'categoryId': 'c1', 'name': 'لاتيه', 'price': 2000},
        {'id': 'latte-s', 'categoryId': 'c1', 'name': 'لاتيه صغير', 'price': 1600, 'parentId': 'latte', 'sizeName': 'صغير'},
        {'id': 'latte-l', 'categoryId': 'c1', 'name': 'لاتيه كبير', 'price': 2400, 'parentId': 'latte', 'sizeName': 'كبير'},
        {'id': 'cake', 'categoryId': 'c2', 'name': 'كيك', 'price': 1500},
      ],
      'modifierGroups': [
        {'id': 'shot', 'name': 'إضافات', 'modifiers': [
          {'id': 'x', 'name': 'شوت', 'price': 300}
        ]}
      ],
      'tables': [],
      'deliveryProviders': [],
      'users': [],
    });

Promotion _p(Map<String, dynamic> j) => Promotion.fromJson({
      'id': 'p1', 'name': 'عرض', 'kind': 'PERCENT', 'value': 20,
      'productIds': [], 'categoryIds': [], 'sizeNames': [], 'orderTypes': [], 'days': [],
      ...j,
    });

Cart _cart(Menu m, List<Promotion> promos, {DateTime? at}) {
  final c = Cart()..promotions = promos;
  if (at != null) c.clock = () => at;
  return c;
}

Product _prod(Menu m, String id) => m.byId(id)!;

void main() {
  final menu = _menu();
  // الأربعاء 17 نوفمبر 2026، 3:30 م بتوقيت الجهاز
  final wed3pm = DateTime(2026, 11, 18, 15, 30);

  test('عرض على المقاس الصغير فقط', () {
    final c = _cart(menu, [_p({'sizeNames': ['صغير']})], at: wed3pm);
    c.add(_prod(menu, 'latte-s'), []);
    c.add(_prod(menu, 'latte-l'), []);
    expect(c.promoGross, 320); // 20% من 16.00
    expect(c.promo.byLine.length, 1);
    expect(c.total, 1600 + 2400 - 320);
  });

  test('اختيار المنتج الأب يشمل مقاساته، والفئة تُقيّد', () {
    final c = _cart(menu, [_p({'productIds': ['latte']})], at: wed3pm);
    c.add(_prod(menu, 'latte-s'), []);
    c.add(_prod(menu, 'latte-l'), []);
    c.add(_prod(menu, 'cake'), []);
    expect(c.promoGross, 320 + 480);
    final c2 = _cart(menu, [_p({'categoryIds': ['c2']})], at: wed3pm)..add(_prod(menu, 'cake'), []);
    expect(c2.promoGross, 300);
  });

  test('الخصم على سعر الصنف دون الإضافات', () {
    final c = _cart(menu, [_p({'sizeNames': ['صغير'], 'value': 50})], at: wed3pm);
    c.add(_prod(menu, 'latte-s'), [menu.modifierGroups['shot']!.modifiers.first]);
    expect(c.lines.first.unitGross, 1900);
    expect(c.promoGross, 800); // 50% من 16.00 فقط
  });

  test('مبلغ وسعر ثابت', () {
    final a = _cart(menu, [_p({'kind': 'AMOUNT', 'value': 500})], at: wed3pm)..add(_prod(menu, 'cake'), []);
    expect(a.promoGross, 500);
    final f = _cart(menu, [_p({'kind': 'FIXED_PRICE', 'value': 1000, 'sizeNames': ['صغير']})], at: wed3pm)
      ..add(_prod(menu, 'latte-s'), []);
    expect(f.promoGross, 600);
    // السعر الثابت لا يرفع السعر
    final g = _cart(menu, [_p({'kind': 'FIXED_PRICE', 'value': 5000})], at: wed3pm)..add(_prod(menu, 'cake'), []);
    expect(g.promoGross, 0);
  });

  test('اشترِ 2 واحصل على 1 مجانًا: الأرخص هو المجاني', () {
    final c = _cart(menu, [_p({'kind': 'BUY_GET', 'value': 100, 'buyQty': 2, 'getQty': 1, 'productIds': ['latte']})], at: wed3pm);
    c.add(_prod(menu, 'latte-l'), []);
    c.add(_prod(menu, 'latte-s'), []);
    expect(c.promoGross, 0); // وحدتان فقط
    c.add(_prod(menu, 'latte-l'), []); // الكبير صار 2
    expect(c.promoGross, 1600); // الصغير (الأرخص) مجانًا
    expect(c.total, 2400 * 2);
  });

  test('الحد الأقصى للوحدات المخفّضة', () {
    final c = _cart(menu, [_p({'maxUnits': 1})], at: wed3pm);
    c.add(_prod(menu, 'cake'), []);
    c.lines.first.quantity = 3;
    expect(c.promoGross, 300);
  });

  test('أفضل عرض لكل وحدة بلا تراكم', () {
    final c = _cart(menu, [
      _p({'id': 'a', 'name': 'أ', 'value': 10}),
      _p({'id': 'b', 'name': 'ب', 'value': 30}),
    ], at: wed3pm)
      ..add(_prod(menu, 'cake'), []);
    expect(c.promoGross, 450);
    expect(c.promo.byPromo.keys.toList(), ['b']);
  });

  test('الجدولة: الأيام والساعات وعبور منتصف الليل والتواريخ ونوع الطلب', () {
    // الأربعاء = 3 (الأحد = 0)
    expect(_p({'days': [3]}).activeAt(wed3pm, 'TAKEAWAY'), isTrue);
    expect(_p({'days': [1, 2]}).activeAt(wed3pm, 'TAKEAWAY'), isFalse);
    final window = _p({'fromMinute': 14 * 60, 'toMinute': 17 * 60});
    expect(window.activeAt(wed3pm, 'TAKEAWAY'), isTrue);
    expect(window.activeAt(DateTime(2026, 11, 18, 17, 0), 'TAKEAWAY'), isFalse);
    // فترة ليلية 22:00 → 02:00 يوم الأربعاء: 1 فجر الخميس تتبع الأربعاء
    final night = _p({'fromMinute': 22 * 60, 'toMinute': 2 * 60, 'days': [3]});
    expect(night.activeAt(DateTime(2026, 11, 18, 23, 0), 'TAKEAWAY'), isTrue);
    expect(night.activeAt(DateTime(2026, 11, 19, 1, 0), 'TAKEAWAY'), isTrue);
    expect(night.activeAt(DateTime(2026, 11, 18, 1, 0), 'TAKEAWAY'), isFalse); // فجر الأربعاء يتبع الثلاثاء
    expect(_p({'orderTypes': ['DELIVERY']}).activeAt(wed3pm, 'TAKEAWAY'), isFalse);
    expect(_p({'startsAt': '2030-01-01T00:00:00.000Z'}).activeAt(wed3pm, 'TAKEAWAY'), isFalse);
    expect(_p({'endsAt': '2020-01-01T00:00:00.000Z'}).activeAt(wed3pm, 'TAKEAWAY'), isFalse);
  });

  test('الخصم اليدوي يُحسب بعد العروض، والمجاميع متسقة', () {
    final c = _cart(menu, [_p({'sizeNames': ['صغير']})], at: wed3pm);
    c.add(_prod(menu, 'latte-s'), []);
    expect(c.grossAfterPromo, 1280);
    c.setDiscount(percent: 10, approvedBy: 'u1');
    expect(c.manualGross, 128);
    expect(c.discountGross, 320 + 128);
    expect(c.total, 1600 - 448);
    // الصافي + الضريبة = الإجمالي دائمًا (ما يتحقق منه الخادم)
    expect(c.subtotal + c.vat, c.total);
    expect(c.lines.fold<int>(0, (s, l) => s + l.lineNet) - c.discountNet, c.subtotal);
    c.clearDiscount();
    expect(c.hasManualDiscount, isFalse);
    expect(c.hasDiscount, isTrue); // العرض يبقى
  });

  test('لقطة العروض للطلب', () {
    final c = _cart(menu, [_p({'name': 'سعادة العصر', 'sizeNames': ['صغير']})], at: wed3pm);
    c.add(_prod(menu, 'latte-s'), []);
    expect(c.promo.snapshot, [
      {'id': 'p1', 'name': 'سعادة العصر', 'amount': 320}
    ]);
  });

  test('بلا عروض: لا تغيير في السلوك القديم', () {
    final c = Cart()..add(_prod(menu, 'cake'), []);
    expect(c.promoGross, 0);
    expect(c.hasDiscount, isFalse);
    c.setDiscount(fixed: 200, approvedBy: 'u1');
    expect(c.discountGross, 200);
    expect(c.total, 1300);
  });
}
