import 'dart:convert';

/// رمز QR للفاتورة المبسّطة حسب ZATCA: ترميز TLV ثم Base64.
/// الوسوم 1–5 مطلوبة في المرحلتين. في المرحلة الثانية تُضاف الوسوم 6–9
/// (تجزئة الفاتورة، التوقيع، المفتاح العام، توقيع الشهادة) بعد ربط شهادة الجهاز (CSID).
String zatcaQr({
  required String sellerName,
  required String vatNumber,
  required DateTime timestamp,
  required int totalWithVat, // بالهللة
  required int vatTotal, // بالهللة
}) {
  String amount(int h) => (h / 100).toStringAsFixed(2);
  final fields = <int, String>{
    1: sellerName,
    2: vatNumber,
    3: '${timestamp.toUtc().toIso8601String().split('.').first}Z',
    4: amount(totalWithVat),
    5: amount(vatTotal),
  };
  final bytes = <int>[];
  fields.forEach((tag, value) {
    final v = utf8.encode(value);
    bytes
      ..add(tag)
      ..add(v.length)
      ..addAll(v);
  });
  return base64.encode(bytes);
}
