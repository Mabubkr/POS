/// التجزئة على الكاشير: ما يصل من الخادم (الباركودات وصيغ الملصقات)، وفكّ ما يقرؤه القارئ إلى صنف وكمية.
/// منطق نقي بلا واجهة حتى يُختبر وحده (test/retail_scan_test.dart).
library;

import '../core/i18n.dart';
import '../models/menu.dart';
import 'measure.dart';

/// باركودات الصنف وصيغ ملصقات الموازين للمنشأة المفعّلة لها خاصية التجزئة
class RetailCatalog {
  /// الباركود المنظّف ← الصنف وعدد حباته (الكرتونة = 12)
  final Map<String, ({String productId, int packQty})> barcodes;
  final List<LabelFormat> labelFormats;

  const RetailCatalog({this.barcodes = const {}, this.labelFormats = const []});

  /// null إن لم تكن التجزئة مفعّلة (منيو المطاعم يصل بـ retail: null)
  static RetailCatalog? fromJson(dynamic j) {
    if (j is! Map) return null;
    final codes = <String, ({String productId, int packQty})>{};
    for (final b in (j['barcodes'] as List? ?? const [])) {
      final code = normalizeBarcode('${b['code']}');
      if (code != null) codes[code] = (productId: b['productId'] as String, packQty: (b['packQty'] as num?)?.toInt() ?? 1);
    }
    return RetailCatalog(
      barcodes: codes,
      labelFormats: [
        for (final f in (j['labelFormats'] as List? ?? const [])) LabelFormat.fromJson(Map<String, dynamic>.from(f as Map))
      ],
    );
  }
}

/// نتيجة قراءة باركود
sealed class ScanResult {
  const ScanResult();
}

/// صنف بباركود عادي: يُضاف بعدد حباته (packQty للكرتونة)
class ScanItem extends ScanResult {
  final Product product;
  final int quantity;
  final String code;
  const ScanItem(this.product, this.quantity, this.code);
}

/// ملصق وزن: الصنف ووزنه، والسعر يُحسب بسعر الكيلو الحالي في القناة
class ScanMeasured extends ScanResult {
  final Product product;
  final int milli;
  final String code;
  const ScanMeasured(this.product, this.milli, this.code);
}

/// ملصق سعر: الميزان حسب السعر وطبعه، فيُباع به كما هو (الوزن غير معروف بدقة)
class ScanPriced extends ScanResult {
  final Product product;
  final int price;
  final String code;
  const ScanPriced(this.product, this.price, this.code);
}

/// باركود صالح لكن لا صنف له في المنيو (أو الصنف غير متاح في الفرع)
class ScanUnknown extends ScanResult {
  final String code;
  const ScanUnknown(this.code);
}

/// ليس باركودًا صالحًا (رقم تحقق خاطئ، طول غير مدعوم، أحرف)
class ScanInvalid extends ScanResult {
  final String raw;
  const ScanInvalid(this.raw);
}

/// يفكّ ما أرسله القارئ. الترتيب: ملصق ميزان بصيغه، ثم باركود الصنف. ملصق كوده مسجّل كباركود
/// عادي أيضًا يُقرأ ملصقًا (الصيغة أدق، وهي ما يطبعه ميزان المحل).
ScanResult resolveScan(String raw, Menu menu) {
  final code = normalizeBarcode(raw);
  if (code == null) return ScanInvalid(raw.trim());
  final retail = menu.retail;
  if (retail == null) return ScanUnknown(code);
  final label = parseScaleLabel(code, retail.labelFormats);
  if (label != null) {
    final p = _byScaleCode(menu)[label.identity];
    if (p == null) return ScanUnknown(code);
    if (label.valueKind == 'WEIGHT') {
      // ملصق وزن لصنف ليس بالقياس: إعداد خاطئ في المنيو، لا نخمّن سعره
      if (!p.byMeasure || label.milli == null || label.milli! < 1 || label.milli! > maxMeasureMilli) return ScanUnknown(code);
      return ScanMeasured(p, label.milli!, code);
    }
    if (label.price == null || label.price! < 1) return ScanUnknown(code);
    return ScanPriced(p, label.price!, code);
  }
  final hit = retail.barcodes[code];
  final p = hit == null ? null : menu.byId(hit.productId);
  if (hit == null || p == null) return ScanUnknown(code);
  return ScanItem(p, hit.packQty < 1 ? 1 : hit.packQty, code);
}

final _scaleCodes = Expando<Map<String, Product>>();
Map<String, Product> _byScaleCode(Menu menu) =>
    _scaleCodes[menu] ??= {for (final p in menu.products) if (p.scaleCode != null) p.scaleCode!: p};

/// اسم الوحدة للعرض
String unitLabel(String unit) => switch (unit) {
      'KG' => tr('كجم'),
      'L' => tr('لتر'),
      'M' => tr('م'),
      _ => unit,
    };

/// القياس بثلاث منازل كما في الفواتير: 0.365 كجم
String formatMeasure(int milli, String unit) {
  final whole = milli ~/ 1000;
  final frac = (milli % 1000).toString().padLeft(3, '0');
  return '$whole.$frac ${unitLabel(unit)}';
}

/// يقرأ وزنًا كتبه الكاشير بالكيلو (0.365 أو 0,365 أو ٠٫٣٦٥) إلى جرامات، أو null إن لم يكن صالحًا
int? parseMeasureInput(String input) {
  var s = input.trim();
  const ar = '٠١٢٣٤٥٦٧٨٩';
  for (var i = 0; i < 10; i++) {
    s = s.replaceAll(ar[i], '$i');
  }
  s = s.replaceAll('٫', '.').replaceAll(',', '.');
  if (!RegExp(r'^\d{0,3}(\.\d{0,3})?$').hasMatch(s) || s.isEmpty || s == '.') return null;
  final parts = s.split('.');
  final whole = parts[0].isEmpty ? 0 : int.parse(parts[0]);
  final frac = parts.length > 1 ? int.parse(parts[1].padRight(3, '0')) : 0;
  final milli = whole * 1000 + frac;
  return milli < 1 || milli > maxMeasureMilli ? null : milli;
}

/// الكمية للعرض من سطر طلب محفوظ: «0.365 كجم» لسطر الوزن، وعدد الحبات لغيره
String itemQuantityText(Map i) {
  final milli = i['measureMilli'];
  if (milli is int) return formatMeasure(milli, (i['measureUnit'] as String?) ?? 'KG');
  return '${i['quantity']}';
}
