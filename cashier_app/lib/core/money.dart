/// كل المبالغ بالهللة (int). 1 ريال = 100 هللة.
String formatSar(int halalas) {
  final sign = halalas < 0 ? '-' : '';
  final abs = halalas.abs();
  final riyals = abs ~/ 100;
  final rest = (abs % 100).toString().padLeft(2, '0');
  return '$sign$riyals.$rest ر.س';
}

/// يحوّل مبلغًا شاملًا للضريبة إلى الصافي قبل الضريبة.
/// taxRateBp بنقاط الأساس: 1500 = 15%.
int netFromGross(int gross, int taxRateBp) =>
    (gross * 10000 / (10000 + taxRateBp)).round();
