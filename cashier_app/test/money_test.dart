import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/core/i18n.dart';
import 'package:pos_cashier/core/money.dart';
import 'package:pos_cashier/models/menu.dart';

/// عملة الفرع وضريبته من store.country في المنيو
void main() {
  tearDown(() {
    activeCountry = StoreCountry.saudi;
    appLang.value = 'ar';
  });

  test('السعودية افتراضيًا: ريال بمنزلتين وضريبة 15% وفوترة الهيئة', () {
    final s = StoreInfo.fromJson({'companyName': 'كيان'});
    expect(s.country.currency, 'SAR');
    expect(s.country.zatca, isTrue);
    expect(formatSar(1250), '12.50 ر.س');
    expect(taxLabel(), 'ضريبة القيمة المضافة 15%');
  });

  test('الإمارات: درهم وضريبة 5% بلا فوترة الهيئة', () {
    final s = StoreInfo.fromJson({
      'country': {'code': 'AE', 'currency': 'AED', 'symbolAr': 'د.إ', 'symbolEn': 'AED', 'decimals': 2, 'taxRateBp': 500, 'zatca': false},
    });
    activeCountry = s.country;
    expect(s.country.zatca, isFalse);
    expect(formatSar(-1999), '-19.99 د.إ');
    expect(taxLabel(), 'ضريبة القيمة المضافة 5%');
    appLang.value = 'en';
    expect(formatSar(1999), 'AED 19.99');
    expect(taxLabel(), 'VAT 5%');
  });

  test('منازل العرض: ثلاث للدينار البحريني، وصفر للدينار العراقي', () {
    expect(formatAmount(1250, country: const StoreCountry(code: 'BH', decimals: 3)), '12.500');
    expect(formatAmount(1250050, country: const StoreCountry(code: 'IQ', decimals: 0)), '12501');
  });

  test('الولايات المتحدة: ضريبة مبيعات بكسور ورمز الدولار', () {
    activeCountry = const StoreCountry(code: 'US', currency: 'USD', symbolAr: r'$', symbolEn: r'$', taxRateBp: 888, zatca: false);
    appLang.value = 'en';
    expect(formatSar(350), r'$3.50');
    expect(taxLabel(), 'Sales tax 8.88%');
  });
}
