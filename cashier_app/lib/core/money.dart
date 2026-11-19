import '../core/i18n.dart';

/// عملة الفرع وضريبته كما يرسلها الخادم في المنيو (store.country).
/// المبالغ مخزّنة دائمًا بجزء من مئة من الوحدة (int)؛ عدد المنازل للعرض فقط.
class StoreCountry {
  final String code;
  final String currency;
  final String symbolAr;
  final String symbolEn;
  /// منازل العرض: 2 (ريال، درهم، دولار) أو 3 (دينار بحريني وكويتي وأردني، ريال عماني) أو 0 (دينار عراقي)
  final int decimals;
  /// نسبة الضريبة بنقاط الأساس: 1500 = 15%
  final int taxRateBp;
  /// فوترة هيئة الزكاة (السعودية فقط)
  final bool zatca;
  const StoreCountry({
    this.code = 'SA',
    this.currency = 'SAR',
    this.symbolAr = 'ر.س',
    this.symbolEn = 'SAR',
    this.decimals = 2,
    this.taxRateBp = 1500,
    this.zatca = true,
  });
  static const saudi = StoreCountry();

  factory StoreCountry.fromJson(Map<String, dynamic>? j) => j == null
      ? saudi
      : StoreCountry(
          code: j['code'] ?? 'SA',
          currency: j['currency'] ?? 'SAR',
          symbolAr: j['symbolAr'] ?? 'ر.س',
          symbolEn: j['symbolEn'] ?? 'SAR',
          decimals: j['decimals'] ?? 2,
          taxRateBp: j['taxRateBp'] ?? 1500,
          zatca: j['zatca'] ?? (j['code'] ?? 'SA') == 'SA',
        );

  /// الولايات المتحدة: ضريبة مبيعات، وغيرها ضريبة قيمة مضافة
  bool get salesTax => code == 'US';

  /// النسبة للعرض: 15 أو 7.5 أو 8.875
  String get ratePercent {
    final p = taxRateBp / 100;
    return p == p.roundToDouble() ? p.toInt().toString() : p.toString();
  }
}

/// بلد الفرع الحالي؛ يُضبط عند تحميل المنيو (السعودية حتى ذلك الحين)
StoreCountry activeCountry = StoreCountry.saudi;

/// رمز العملة بلغة الواجهة
String currencySymbol({bool arabic = false}) =>
    arabic || !isEn ? activeCountry.symbolAr : activeCountry.symbolEn;

/// الرقم وحده بمنازل عملة الفرع (بلا رمز)
String formatAmount(int minor, {StoreCountry? country}) {
  final c = country ?? activeCountry;
  final sign = minor < 0 ? '-' : '';
  final abs = minor.abs();
  switch (c.decimals) {
    case 0:
      return '$sign${(abs + 50) ~/ 100}';
    case 3:
      return '$sign${abs ~/ 100}.${((abs % 100) * 10).toString().padLeft(3, '0')}';
    default:
      return '$sign${abs ~/ 100}.${(abs % 100).toString().padLeft(2, '0')}';
  }
}

/// مبلغ بعملة الفرع. المبالغ بجزء من مئة من الوحدة (هللة للريال).
/// arabic: دائمًا بالرمز العربي (للإيصال المطبوع)، وإلا بلغة الواجهة.
String formatSar(int minor, {bool arabic = false}) {
  final n = formatAmount(minor);
  if (arabic || !isEn) return '$n ${activeCountry.symbolAr}';
  final s = activeCountry.symbolEn;
  return s.length == 1 ? '$s$n' : '$s $n';
}

/// عنوان سطر الضريبة في الشاشة: «ضريبة القيمة المضافة 15%»
String taxLabel() => activeCountry.salesTax
    ? tr('ضريبة المبيعات {0}%', [activeCountry.ratePercent])
    : tr('ضريبة القيمة المضافة {0}%', [activeCountry.ratePercent]);

/// جوال العميل: الصيغة السعودية في السعودية، وفي غيرها رقم دولي أو محلي من 7 إلى 15 رقمًا
bool validPhone(String phone) => activeCountry.code == 'SA'
    ? RegExp(r'^(\+?966|0)?5\d{8}$').hasMatch(phone)
    : RegExp(r'^\+?\d{7,15}$').hasMatch(phone);

/// يحوّل مبلغًا شاملًا للضريبة إلى الصافي قبل الضريبة.
/// taxRateBp بنقاط الأساس: 1500 = 15%.
int netFromGross(int gross, int taxRateBp) =>
    (gross * 10000 / (10000 + taxRateBp)).round();
