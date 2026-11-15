import '../core/i18n.dart';
/// كل المبالغ بالهللة (int). 1 ريال = 100 هللة.
/// arabic: دائمًا «ر.س» (للإيصال المطبوع)، وإلا بلغة الواجهة
String formatSar(int halalas, {bool arabic = false}) {
  final sign = halalas < 0 ? '-' : '';
  final abs = halalas.abs();
  final riyals = abs ~/ 100;
  final rest = (abs % 100).toString().padLeft(2, '0');
  return arabic ? '$sign$riyals.$rest ر.س' : tr('{0}{1}.{2} ر.س', [sign, riyals, rest]);
}

/// يحوّل مبلغًا شاملًا للضريبة إلى الصافي قبل الضريبة.
/// taxRateBp بنقاط الأساس: 1500 = 15%.
int netFromGross(int gross, int taxRateBp) =>
    (gross * 10000 / (10000 + taxRateBp)).round();
