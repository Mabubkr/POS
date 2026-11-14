import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/models/menu.dart';

Map<String, dynamic> menuJson([List? tenders]) => {
      'store': {'companyName': 'x'},
      'categories': [],
      'products': [],
      'modifierGroups': [],
      'tables': [],
      'users': [],
      if (tenders != null) 'tenders': tenders,
    };

void main() {
  test('خادم قديم بلا طرق دفع: الطرق البديلة', () {
    final m = Menu.fromJson(menuJson());
    expect(m.tenders.map((t) => t.code), ['CASH', 'CARD', 'ONLINE']);
    expect(m.tenders.first.payment('p1', 1000, 'now'), {'id': 'p1', 'method': 'CASH', 'name': 'نقدًا', 'amount': 1000, 'createdAt': 'now'});
  });

  test('الطرق بأكوادها، والدفعة تحمل tenderId والباقي', () {
    final m = Menu.fromJson(menuJson([
      {'id': 't-cash', 'code': 'CASH', 'name': 'نقدًا', 'kind': 'CASH'},
      {'id': 't-mada', 'code': 'MADA', 'name': 'مدى', 'kind': 'CARD', 'requiresRef': true},
    ]));
    final cash = m.tenders.first.payment('p1', 1150, 'now', tendered: 2000);
    expect(cash['tenderId'], 't-cash');
    expect(cash['tendered'], 2000);
    // البطاقة لا تحمل نقدًا مستلمًا
    final mada = m.tenders[1].payment('p2', 500, 'now', tendered: 900, reference: ' 123 ');
    expect(mada.containsKey('tendered'), false);
    expect(mada['reference'], '123');
    // دفعة قديمة بلا tenderId تُعرض بالطريقة المقابلة لتصنيفها
    expect(m.tenderOf({'method': 'CARD'}).code, 'MADA');
    expect(m.tenderOf({'tenderId': 't-cash', 'method': 'CASH'}).code, 'CASH');
  });
}
