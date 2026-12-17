/// التجزئة: البيع بالقياس (الوزن والحجم والطول) وقراءة الباركود وملصقات الموازين.
/// دوال نقية، ونسختها في الخادم: backend/src/retail/measure.ts
/// حالات الاختبار المشتركة: shared/retail-vectors.json (أي تغيير في القاعدة يُختبر في الطرفين).
///
/// المال أعداد صحيحة بالهللة. سطر القياس كميته 1، وسعره (unitPrice) سعر الجزء المقيس شاملًا الضريبة،
/// والقياس بالألف (جرام أو مل أو مم) في measureMilli، وسعر الوحدة الكاملة (الكيلو) في measureUnitPrice.
library;

/// وحدات البيع بالقياس: السعر لكل وحدة كاملة، والقياس يُحفظ بأجزائها من الألف
const measureUnits = ['KG', 'L', 'M'];

/// رمز الوحدة في الفاتورة الإلكترونية (UN/ECE Rec 20): السطر العادي PCE كما هو
const ublUnit = {'KG': 'KGM', 'L': 'LTR', 'M': 'MTR'};

/// أكبر قياس في سطر واحد: 999.999 وحدة
const maxMeasureMilli = 999999;

/// سعر الجزء المقيس: سعر الوحدة × القياس ÷ 1000، مقرّبًا لأقرب هللة (النصف لأعلى) كما تطبع الموازين
int measuredPrice(int unitPrice, int milli) => (unitPrice * milli + 500) ~/ 1000;

/// كمية سطر الفاتورة ووحدته: سطر القياس بالكيلو/اللتر/المتر، والعادي بعدد الحبات (unitCode = null)
({num quantity, String? unitCode}) ublQuantity(Map<String, dynamic> item) {
  final milli = item['measureMilli'];
  final unit = ublUnit[item['measureUnit']];
  if (milli is int && unit != null) return (quantity: milli / 1000, unitCode: unit);
  return (quantity: item['quantity'] as num, unitCode: null);
}

/// رقم التحقق لـ EAN-8 وEAN-13 وUPC-A: من اليمين الأوزان 3 ثم 1 بالتناوب
int eanCheckDigit(String data) {
  var sum = 0;
  for (var i = 0; i < data.length; i++) {
    final d = data.codeUnitAt(data.length - 1 - i) - 48;
    sum += i.isEven ? d * 3 : d;
  }
  return (10 - sum % 10) % 10;
}

final _digits = RegExp(r'^\d+$');

/// ينظّف ما أرسله القارئ ويتحقق منه: أرقام فقط، بطول 8 أو 12 أو 13، ورقم تحقق صحيح.
/// UPC-A (12) يُكمَّل بصفر في أوله ليطابق نفس الصنف المسجّل بـ EAN-13. يعيد null لغير الصالح.
String? normalizeBarcode(String raw) {
  final s = raw.trim();
  if (!_digits.hasMatch(s)) return null;
  if (s.length != 8 && s.length != 12 && s.length != 13) return null;
  if (eanCheckDigit(s.substring(0, s.length - 1)) != s.codeUnitAt(s.length - 1) - 48) return null;
  return s.length == 12 ? '0$s' : s;
}

/// صيغة ملصق ميزان (لكل منشأة، تأتي من الخادم مع المنيو)
class LabelFormat {
  final String id;
  /// بادئة تميّز الملصق، مثل 2 أو 22 أو 226
  final String prefix;
  /// طول كود الصنف شاملًا البادئة (كما يطبعه الميزان ويُسجَّل في الصنف)
  final int identityLength;
  /// WEIGHT | PRICE
  final String valueKind;
  final int valueLength;
  /// كسور القيمة: الوزن بالكيلو (حتى 3 = جرام)، والسعر (حتى 2 = هللة)
  final int valueDecimals;
  /// خانة تحقق للسعر بعد كود الصنف (بعض الأسواق): تُتخطّى، ورقم تحقق الباركود كاملًا يحمي القراءة
  final bool priceCheckDigit;

  const LabelFormat({
    required this.id,
    required this.prefix,
    required this.identityLength,
    required this.valueKind,
    required this.valueLength,
    required this.valueDecimals,
    this.priceCheckDigit = false,
  });

  factory LabelFormat.fromJson(Map<String, dynamic> j) => LabelFormat(
        id: j['id'] as String,
        prefix: j['prefix'] as String,
        identityLength: j['identityLength'] as int,
        valueKind: j['valueKind'] as String,
        valueLength: j['valueLength'] as int,
        valueDecimals: j['valueDecimals'] as int,
        priceCheckDigit: j['priceCheckDigit'] as bool? ?? false,
      );

  /// سبب رفض الصيغة، أو null إن كانت سليمة (نفس قواعد الخادم)
  String? get error {
    if (!RegExp(r'^\d{1,6}$').hasMatch(prefix)) return 'البادئة أرقام من 1 إلى 6 خانات';
    if (identityLength < prefix.length || identityLength > 10) return 'كود الصنف يشمل البادئة ولا يزيد على 10 خانات';
    if (valueKind != 'WEIGHT' && valueKind != 'PRICE') return 'نوع القيمة: وزن أو سعر';
    if (valueLength < 3 || valueLength > 6) return 'طول القيمة من 3 إلى 6 خانات';
    final maxDec = valueKind == 'WEIGHT' ? 3 : 2;
    if (valueDecimals < 0 || valueDecimals > maxDec) return valueKind == 'WEIGHT' ? 'كسور الوزن من 0 إلى 3' : 'كسور السعر من 0 إلى 2';
    if (identityLength + (priceCheckDigit ? 1 : 0) + valueLength + 1 != 13) {
      return 'كود الصنف + القيمة + خانة التحقق يجب أن تساوي 13 خانة';
    }
    return null;
  }
}

/// ملصق ميزان مقروء
class ScaleLabel {
  final String formatId;
  /// كود الصنف كما في الصنف (scaleCode)
  final String identity;
  /// WEIGHT | PRICE
  final String valueKind;
  /// الوزن بالجرام (WEIGHT)
  final int? milli;
  /// السعر بالهللة شامل الضريبة (PRICE)
  final int? price;
  const ScaleLabel({required this.formatId, required this.identity, required this.valueKind, this.milli, this.price});
}

int _pow10(int n) {
  var r = 1;
  for (var i = 0; i < n; i++) {
    r *= 10;
  }
  return r;
}

/// يقرأ ملصق الميزان بالصيغ المفعّلة. البادئة الأطول تفوز (226 قبل 22) حتى تتعايش موازين مختلفة.
/// يعيد null إن لم يكن ملصق ميزان (فيُبحث عنه كباركود عادي).
ScaleLabel? parseScaleLabel(String code, List<LabelFormat> formats) {
  if (code.length != 13 || normalizeBarcode(code) != code) return null;
  final candidates = formats.where((f) => code.startsWith(f.prefix) && f.error == null).toList()
    ..sort((a, b) => b.prefix.length.compareTo(a.prefix.length));
  if (candidates.isEmpty) return null;
  final f = candidates.first;
  final start = f.identityLength + (f.priceCheckDigit ? 1 : 0);
  final value = int.parse(code.substring(start, start + f.valueLength));
  final identity = code.substring(0, f.identityLength);
  if (f.valueKind == 'WEIGHT') {
    return ScaleLabel(formatId: f.id, identity: identity, valueKind: 'WEIGHT', milli: value * _pow10(3 - f.valueDecimals));
  }
  return ScaleLabel(formatId: f.id, identity: identity, valueKind: 'PRICE', price: value * _pow10(2 - f.valueDecimals));
}
