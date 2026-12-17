// التجزئة على الكاشير: فكّ الباركود والملصقات، وأسطر الوزن في السلة، والطلب المرسل للخادم.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/models/cart.dart';
import 'package:pos_cashier/models/menu.dart';
import 'package:pos_cashier/models/order_build.dart';
import 'package:pos_cashier/retail/catalog.dart';
import 'package:pos_cashier/retail/measure.dart';
import 'package:pos_cashier/retail/scan_buffer.dart';

final _vectors = jsonDecode(File('../shared/retail-vectors.json').readAsStringSync()) as Map<String, dynamic>;

Menu retailMenu({bool retail = true}) => Menu.fromJson(jsonDecode(jsonEncode({
      'store': {'companyName': 'كيان', 'branchName': 'فرع العليا', 'orderTypes': ['TAKEAWAY', 'DELIVERY']},
      'categories': [
        {'id': 'veg', 'name': 'خضار'},
        {'id': 'dairy', 'name': 'ألبان'},
      ],
      'products': [
        {'id': 'potato', 'categoryId': 'veg', 'name': 'بطاطس حلوة', 'price': 495, 'measureUnit': 'KG', 'scaleCode': '2260028'},
        {'id': 'pepper', 'categoryId': 'veg', 'name': 'فلفل أخضر', 'price': 650, 'measureUnit': 'KG', 'scaleCode': '2260095'},
        {'id': 'olive', 'categoryId': 'veg', 'name': 'زيتون أخضر', 'price': 1720, 'measureUnit': 'KG', 'scaleCode': '2270062',
          'channelPrices': [{'orderType': 'DELIVERY', 'price': 1900}]},
        {'id': 'beans', 'categoryId': 'veg', 'name': 'فول سوداني', 'price': 1495, 'measureUnit': 'KG', 'scaleCode': '2230154',
          'channelPrices': [{'orderType': 'DELIVERY', 'price': 1700}]},
        {'id': 'water', 'categoryId': 'dairy', 'name': 'ماء 330 مل', 'price': 100},
        {'id': 'piece', 'categoryId': 'dairy', 'name': 'صنف بالحبة له ملصق وزن خطأً', 'price': 500, 'scaleCode': '2260011'},
      ],
      'modifierGroups': [],
      'tables': [],
      'users': [],
      if (retail)
        'retail': {
          'barcodes': [
            {'productId': 'water', 'code': '6281115923406', 'packQty': 1},
            {'productId': 'water', 'code': '96385074', 'packQty': 12},
            {'productId': 'gone', 'code': '036000291452', 'packQty': 1},
          ],
          'labelFormats': _vectors['labelFormats'],
        },
    })));

/// قاعدة الخادم نفسها (measuredLineError): سعر الجزء = سعر الكيلو × الوزن ÷ 1000
bool serverAccepts(Map<String, dynamic> i) =>
    i['measureMilli'] == null || (i['quantity'] == 1 && measuredPrice(i['measureUnitPrice'] as int, i['measureMilli'] as int) == i['unitPrice']);

Map<String, dynamic> orderOf(Cart cart) => paidOrderMap(
      cart: cart, id: 'o1', invoice: const {}, shiftId: 's1', userId: 'u1', orderNumber: 1,
      payments: [{'amount': cart.total}], now: '2026-12-17T12:00:00Z',
    );

void main() {
  group('قراءة الباركود', () {
    final menu = retailMenu();
    test('ملصق وزن: الصنف بكود الميزان ووزنه بالجرام', () {
      final r = resolveScan('2260028010346', menu);
      expect(r, isA<ScanMeasured>());
      r as ScanMeasured;
      expect(r.product.id, 'potato');
      expect(r.milli, 1034);
      expect(r.code, '2260028010346');
    });
    test('ملصق سعر (رامز): الصنف وسعره المطبوع', () {
      final r = resolveScan('2230154002171', menu) as ScanPriced;
      expect(r.product.id, 'beans');
      expect(r.price, 217);
    });
    test('باركود عادي يضيف حبة، وباركود الكرتونة يضيف عدد حباتها، وUPC/مسافات القارئ تُنظَّف', () {
      expect((resolveScan(' 6281115923406\r', menu) as ScanItem).quantity, 1);
      expect((resolveScan('96385074', menu) as ScanItem).quantity, 12);
    });
    test('باركود صالح لصنف غير موجود في المنيو: غير معروف', () {
      expect(resolveScan('036000291452', menu), isA<ScanUnknown>());
      expect(resolveScan('5901234123457', menu), isA<ScanUnknown>());
    });
    test('ملصق وزن لصنف بالحبة (إعداد خاطئ): غير معروف، لا نخمّن سعره', () {
      final code = '2260011003650';
      final fixed = code.substring(0, 12) + '${eanCheckDigit(code.substring(0, 12))}';
      expect(resolveScan(fixed, menu), isA<ScanUnknown>());
    });
    test('قراءة تالفة: غير صالحة', () {
      expect(resolveScan('2260028010347', menu), isA<ScanInvalid>());
      expect(resolveScan('abc', menu), isA<ScanInvalid>());
    });
    test('منشأة بلا تجزئة (المطاعم): لا شيء يُضاف من باركود', () {
      final plain = retailMenu(retail: false);
      expect(plain.retail, isNull);
      expect(resolveScan('6281115923406', plain), isA<ScanUnknown>());
      expect(resolveScan('2260028010346', plain), isA<ScanUnknown>());
    });
  });

  group('السلة بأسطر الوزن (أرقام فاتورة حقيقية)', () {
    test('5 أسطر وزن من الفاتورة: كل سطر بسعره المطبوع، والمجاميع متسقة', () {
      final menu = retailMenu();
      final cart = Cart()..type = OrderType.TAKEAWAY;
      for (final c in ['2260028010346', '2260095003654', '2270062003105']) {
        final r = resolveScan(c, menu) as ScanMeasured;
        cart.addMeasured(r.product, r.milli, scanCode: r.code);
      }
      expect([for (final l in cart.lines) l.unitGross], [512, 237, 533]);
      expect(cart.total, 512 + 237 + 533);
      expect(cart.subtotal + cart.vat, cart.total);
      final o = orderOf(cart);
      for (final i in (o['items'] as List).cast<Map<String, dynamic>>()) {
        expect(serverAccepts(i), isTrue, reason: '$i');
        expect(i['measureUnit'], 'KG');
        expect(i['scanCode'], isNotNull);
      }
      final first = (o['items'] as List).first as Map<String, dynamic>;
      expect(first['measureMilli'], 1034);
      expect(first['measureUnitPrice'], 495);
      expect(first['unitPrice'], 512);
      expect(first['quantity'], 1);
      expect(first['nameSnapshot'], 'بطاطس حلوة');
    });

    test('سطر الوزن لا يُدمج: نفس الصنف مرتين = سطران، والصنف بالحبة يُدمج كما كان', () {
      final menu = retailMenu();
      final cart = Cart();
      final potato = menu.byId('potato')!;
      cart.addMeasured(potato, 1034);
      cart.addMeasured(potato, 1034);
      expect(cart.lines.length, 2);
      final water = menu.byId('water')!;
      cart.addScanned(water, 1);
      cart.addScanned(water, 12);
      cart.add(water, const []);
      expect(cart.lines.length, 3);
      expect(cart.lines.last.quantity, 14);
      expect(cart.lines.where((l) => l.fixedQty).every((l) => l.quantity == 1), isTrue);
    });

    test('ملصق السعر: يُباع بسعره، وسطره بلا حقول وزن (الخادم يقبله سطرًا عاديًا)', () {
      final menu = retailMenu();
      final cart = Cart();
      final r = resolveScan('2230154002171', menu) as ScanPriced;
      cart.addLabelPriced(r.product, r.price, r.code);
      expect(cart.total, 217);
      final i = (orderOf(cart)['items'] as List).first as Map<String, dynamic>;
      expect(i['unitPrice'], 217);
      expect(i['quantity'], 1);
      expect(i.containsKey('measureMilli'), isFalse);
      expect(i['scanCode'], '2230154002171');
    });

    test('كشف تكرار الملصق، والباركود العادي لا يُسأل عنه', () {
      final menu = retailMenu();
      final cart = Cart();
      final r = resolveScan('2260028010346', menu) as ScanMeasured;
      expect(cart.hasLabel(r.code), isFalse);
      cart.addMeasured(r.product, r.milli, scanCode: r.code);
      expect(cart.hasLabel(r.code), isTrue);
      cart.addScanned(menu.byId('water')!, 1);
      expect(cart.hasLabel('6281115923406'), isFalse);
    });

    test('تغيير القناة: الوزن يُسعّر بسعر كيلو القناة، وملصق السعر يبقى كما طُبع', () {
      final menu = retailMenu();
      final cart = Cart();
      cart.addMeasured(menu.byId('olive')!, 310);
      cart.addLabelPriced(menu.byId('beans')!, 217, '2230154002171');
      expect(cart.lines[0].unitGross, 533);
      cart.setChannel(OrderType.DELIVERY, null);
      expect(cart.lines[0].basePrice, 1900);
      expect(cart.lines[0].unitGross, measuredPrice(1900, 310));
      expect(cart.lines[1].unitGross, 217);
      expect(serverAccepts((orderOf(cart)['items'] as List).first as Map<String, dynamic>), isTrue);
    });

    test('الخصم مع أسطر الوزن: المعادلات صحيحة والخادم يقبل الأسطر', () {
      final menu = retailMenu();
      final cart = Cart();
      cart.addMeasured(menu.byId('potato')!, 1034);
      cart.addMeasured(menu.byId('pepper')!, 365);
      cart.addScanned(menu.byId('water')!, 3);
      cart.setDiscount(percent: 10, approvedBy: 'sup');
      expect(cart.subtotal + cart.vat, cart.total);
      final o = orderOf(cart);
      final items = (o['items'] as List).cast<Map<String, dynamic>>();
      expect(items.every(serverAccepts), isTrue);
      expect(items.fold<int>(0, (s, i) => s + (i['lineTotal'] as int)) - (o['discount'] as int), o['subtotal']);
    });

    test('تعليق الطلب واسترجاعه: الوزن والملصق يرجعان كما هما', () {
      final menu = retailMenu();
      final cart = Cart();
      cart.addMeasured(menu.byId('potato')!, 1034, scanCode: '2260028010346');
      cart.addLabelPriced(menu.byId('beans')!, 217, '2230154002171');
      cart.addScanned(menu.byId('water')!, 2);
      final held = jsonDecode(jsonEncode(cart.toHeld())) as Map<String, dynamic>;
      final back = Cart();
      expect(back.restore(held, menu), isEmpty);
      expect([for (final l in back.lines) l.unitGross], [512, 217, 100]);
      expect(back.lines[0].measureMilli, 1034);
      expect(back.lines[0].scanCode, '2260028010346');
      expect(back.lines[1].labelPrice, 217);
      expect(back.lines[2].quantity, 2);
      expect(back.total, cart.total);
    });

    test('صنف وزن معلّق لم يعد بالوزن في المنيو: لا يُسترجع بسعر الكيلو كأنه حبة', () {
      final cart = Cart()..addMeasured(retailMenu().byId('potato')!, 1034);
      final held = jsonDecode(jsonEncode(cart.toHeld())) as Map<String, dynamic>;
      final changed = Menu.fromJson(jsonDecode(jsonEncode({
        'store': {'companyName': 'كيان', 'branchName': 'فرع'},
        'categories': [{'id': 'veg', 'name': 'خضار'}],
        'products': [{'id': 'potato', 'categoryId': 'veg', 'name': 'بطاطس حلوة', 'price': 495}],
        'modifierGroups': [], 'tables': [], 'users': [],
      })));
      final back = Cart();
      expect(back.restore(held, changed), ['بطاطس حلوة']);
      expect(back.lines, isEmpty);
    });
  });

  group('إدخال الوزن يدويًا', () {
    test('صيغ الكتابة المقبولة', () {
      expect(parseMeasureInput('0.365'), 365);
      expect(parseMeasureInput('.5'), 500);
      expect(parseMeasureInput('1'), 1000);
      expect(parseMeasureInput('0,5'), 500);
      expect(parseMeasureInput('٠٫٣٦٥'), 365);
      expect(parseMeasureInput(' 2.25 '), 2250);
    });
    test('المرفوض', () {
      for (final s in ['', '.', '0', '0.000', '1.0345', 'abc', '-1', '1000', '1.2.3']) {
        expect(parseMeasureInput(s), isNull, reason: s);
      }
    });
    test('عرض الوزن بثلاث منازل', () {
      expect(formatMeasure(365, 'KG'), '0.365 كجم');
      expect(formatMeasure(1034, 'KG'), '1.034 كجم');
      expect(itemQuantityText({'quantity': 2}), '2');
      expect(itemQuantityText({'quantity': 1, 'measureMilli': 710, 'measureUnit': 'KG'}), '0.710 كجم');
    });
  });

  group('قارئ الباركود', () {
    final t0 = DateTime(2026, 12, 17, 12);
    String? feed(ScanBuffer b, String s, int gapMs, {int enterAfterMs = 10}) {
      var t = t0;
      for (final ch in s.split('')) {
        t = t.add(Duration(milliseconds: gapMs));
        b.add(ch, t);
      }
      return b.enter(t.add(Duration(milliseconds: enterAfterMs)));
    }

    test('أرقام بسرعة القارئ ثم Enter: باركود', () => expect(feed(ScanBuffer(), '2260028010346', 5), '2260028010346'));
    test('كتابة الكاشير البطيئة: ليست مسحًا', () => expect(feed(ScanBuffer(), '2260028010346', 200), isNull));
    test('أقصر من EAN-8: ليس باركودًا', () => expect(feed(ScanBuffer(), '1234', 5), isNull));
    test('Enter متأخر بعد آخر رقم: ليس مسحًا', () => expect(feed(ScanBuffer(), '96385074', 5, enterAfterMs: 500), isNull));
    test('كتابة بطيئة ثم مسح سريع: يُؤخذ المسح وحده', () {
      final b = ScanBuffer();
      var t = t0;
      for (final ch in '12'.split('')) {
        t = t.add(const Duration(milliseconds: 400));
        b.add(ch, t);
      }
      t = t.add(const Duration(milliseconds: 400));
      for (final ch in '96385074'.split('')) {
        t = t.add(const Duration(milliseconds: 5));
        b.add(ch, t);
      }
      expect(b.enter(t.add(const Duration(milliseconds: 5))), '96385074');
    });
  });
}
