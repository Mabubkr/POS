import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/models/cart.dart';
import 'package:pos_cashier/models/menu.dart';

Menu _menu({bool withMocha = true}) => Menu.fromJson({
      'store': null,
      'categories': [
        {'id': 'c1', 'name': 'قهوة'}
      ],
      'products': [
        {'id': 'latte', 'categoryId': 'c1', 'name': 'لاتيه', 'price': 1700, 'modifierGroupIds': ['milk'],
          'channelPrices': [
            {'orderType': 'DINE_IN', 'price': 1800}
          ]},
        if (withMocha) {'id': 'mocha', 'categoryId': 'c1', 'name': 'موكا', 'price': 2000},
      ],
      'modifierGroups': [
        {'id': 'milk', 'name': 'الحليب', 'modifiers': [
          {'id': 'oat', 'name': 'شوفان', 'price': 300}
        ]}
      ],
      'tables': [
        {'id': 't1', 'name': 'طاولة 1'}
      ],
      'deliveryProviders': [],
      'users': [],
    });

void main() {
  test('تعليق السلة واسترجاعها كما كانت', () {
    final menu = _menu();
    final oat = menu.modifierGroups['milk']!.modifiers.first;
    final cart = Cart()
      ..setChannel(OrderType.DINE_IN, null)
      ..table = menu.tables.first;
    cart.add(menu.products[0], [oat]);
    cart.add(menu.products[0], [oat]);
    cart.add(menu.products[1], []);
    cart.setDiscount(percent: 10, approvedBy: 'u1');
    final total = cart.total;
    // يمر عبر JSON كما يُحفظ في قاعدة الجهاز
    final held = jsonDecode(jsonEncode(cart.toHeld())) as Map<String, dynamic>;
    cart.clear();
    expect(cart.isEmpty, true);

    final missing = Cart().restore(held, menu);
    expect(missing, isEmpty);
    final c2 = Cart()..restore(held, menu);
    expect(c2.type, OrderType.DINE_IN);
    expect(c2.table, same(menu.tables.first));
    expect(c2.lines.length, 2);
    expect(c2.lines[0].quantity, 2);
    expect(c2.lines[0].unitGross, 2100); // سعر المحلي 18 + شوفان 3
    expect(c2.discountPercent, 10);
    expect(c2.total, total);
    expect(c2.subtotal + c2.vat, c2.total);
  });

  test('صنف حُذف من المنيو لا يُسترجع ويُبلَّغ عنه', () {
    final cart = Cart()..add(_menu().products[1], []);
    final held = jsonDecode(jsonEncode(cart.toHeld())) as Map<String, dynamic>;
    final c2 = Cart();
    final missing = c2.restore(held, _menu(withMocha: false));
    expect(missing, ['موكا']);
    expect(c2.isEmpty, true);
  });
}
