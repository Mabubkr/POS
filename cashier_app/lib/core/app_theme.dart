import 'package:flutter/material.dart';

import '../data/local_db.dart';

/// ثيم الكاشير الحالي: light (الأخضر المزرق الفاتح) أو violet (بنفسجي ليلي بلمسات ذهبية).
/// يُحفظ على الجهاز، والتبديل فوري. التصميم (المربعات وتوزيع الشاشة) واحد في الثيمين، والفرق ألوان فقط.
final appTheme = ValueNotifier<String>('light');

Future<void> loadAppTheme(LocalDb db) async {
  appTheme.value = (await db.get('ui_theme')) == 'violet' ? 'violet' : 'light';
}

Future<void> setAppTheme(LocalDb db, String name) async {
  await db.set('ui_theme', name);
  appTheme.value = name;
}

/// قيم تصميم شاشة البيع الزجاجي كما في النموذج المعتمد (مقاسات ألوان حرفية لكل ثيم)
@immutable
class PosDesign {
  const PosDesign({
    required this.btn, required this.btnBorder, required this.stroke, required this.online, required this.dotRing,
    required this.chipBg, required this.chipBorder, required this.rowBg, required this.rowBorder,
    required this.text, required this.sub, required this.muted,
    required this.qtyBg, required this.qtyBorder, required this.inputBg, required this.inputBorder, required this.hint,
    required this.selBg, required this.selBorder, required this.selText, required this.gold,
    required this.totBg, required this.totBorder, required this.totText,
    required this.madaBg, required this.madaBorder, required this.madaText,
    required this.visaBg, required this.visaBorder, required this.visaText, required this.splitBorder,
    required this.cart, required this.cartBorder, required this.bar, required this.barBorder,
    required this.card, required this.cardBorder, required this.imageBg, required this.letter,
    required this.cardShadow, required this.cartShadow,
  });
  final Color btn, btnBorder, stroke, online, dotRing, chipBg, chipBorder, rowBg, rowBorder, text, sub, muted;
  final Color qtyBg, qtyBorder, inputBg, inputBorder, hint, selBg, selBorder, selText, gold;
  final Color totBg, totBorder, totText, madaBg, madaBorder, madaText, visaBg, visaBorder, visaText, splitBorder;
  final Color cart, cartBorder, bar, barBorder, cardBorder, letter;
  final Gradient card, imageBg;
  final List<BoxShadow> cardShadow, cartShadow;

  static const dark = PosDesign(
    btn: Color(0x14FFFFFF), btnBorder: Color(0x2EFFFFFF), stroke: Color(0xFFE9E2FF), online: Color(0xFF4ADE80), dotRing: Color(0xFF140B36),
    chipBg: Color(0x12FFFFFF), chipBorder: Color(0x24FFFFFF), rowBg: Color(0x12FFFFFF), rowBorder: Color(0x14FFFFFF),
    text: Color(0xFFF1EEFF), sub: Color(0xFFCBC3EF), muted: Color(0xFFB3AAD8),
    qtyBg: Color(0x1AFFFFFF), qtyBorder: Color(0x38FFFFFF), inputBg: Color(0x730A0620), inputBorder: Color(0x2EFFFFFF), hint: Color(0xFFB3AAD8),
    selBg: Color(0x578B6FFF), selBorder: Color(0xFFB3A1FF), selText: Color(0xFFFBF9FF), gold: Color(0xFFF5C518),
    totBg: Color(0x1AF5C518), totBorder: Color(0xB3F5C518), totText: Color(0xFFF5C518),
    madaBg: Color(0x4D8B6FFF), madaBorder: Color(0x99B3A1FF), madaText: Color(0xFFF6F3FF),
    visaBg: Color(0x1AFFFFFF), visaBorder: Color(0x38FFFFFF), visaText: Color(0xFFF1EEFF), splitBorder: Color(0x4DFFFFFF),
    cart: Color(0xE00E0826), cartBorder: Color(0x24FFFFFF), bar: Color(0x12FFFFFF), barBorder: Color(0x24FFFFFF),
    card: LinearGradient(begin: Alignment.topRight, end: Alignment.bottomLeft, colors: [Color(0x21FFFFFF), Color(0x08FFFFFF)]),
    cardBorder: Color(0x2EFFFFFF),
    imageBg: LinearGradient(begin: Alignment.topRight, end: Alignment.bottomLeft, colors: [Color(0x1AFFFFFF), Color(0x148B6FFF)]),
    letter: Color(0xFFC1B4FF),
    cardShadow: [BoxShadow(color: Color(0x4D000000), blurRadius: 30, offset: Offset(0, 10))],
    cartShadow: [BoxShadow(color: Color(0x59000000), blurRadius: 32, offset: Offset(0, 8))],
  );

  static const light = PosDesign(
    btn: Color(0xE0FFFFFF), btnBorder: Color(0x733C2D82), stroke: Color(0xFF24146A), online: Color(0xFF15803D), dotRing: Color(0xFFFFFFFF),
    chipBg: Color(0xE0FFFFFF), chipBorder: Color(0x613C2D82), rowBg: Color(0xEBFFFFFF), rowBorder: Color(0x243C2D82),
    text: Color(0xFF140D3A), sub: Color(0xFF3D3566), muted: Color(0xFF4F4878),
    qtyBg: Color(0xF5FFFFFF), qtyBorder: Color(0x803C2D82), inputBg: Color(0xF5FFFFFF), inputBorder: Color(0x733C2D82), hint: Color(0xFF5A5282),
    selBg: Color(0xFF2D1B78), selBorder: Color(0xFF2D1B78), selText: Color(0xFFF4F1FF), gold: Color(0xFF7A4D00),
    totBg: Color(0xFF1E1250), totBorder: Color(0xFFF5C518), totText: Color(0xFFF5C518),
    madaBg: Color(0xFF2D1B78), madaBorder: Color(0xFF2D1B78), madaText: Color(0xFFF4F1FF),
    visaBg: Color(0xEBFFFFFF), visaBorder: Color(0x8C3C2D82), visaText: Color(0xFF140D3A), splitBorder: Color(0xFF2D1B78),
    cart: Color(0xCCFFFFFF), cartBorder: Color(0x383C2D82), bar: Color(0xC7FFFFFF), barBorder: Color(0x383C2D82),
    card: LinearGradient(begin: Alignment.topRight, end: Alignment.bottomLeft, colors: [Color(0xDBFFFFFF), Color(0x99FFFFFF)]),
    cardBorder: Color(0x473C2D82),
    imageBg: LinearGradient(begin: Alignment.topRight, end: Alignment.bottomLeft, colors: [Color(0xCCFFFFFF), Color(0x1A7864D2)]),
    letter: Color(0xFF5B3FD1),
    cardShadow: [BoxShadow(color: Color(0x1A32237A), blurRadius: 20, offset: Offset(0, 6))],
    cartShadow: [BoxShadow(color: Color(0x1F32237A), blurRadius: 28, offset: Offset(0, 8))],
  );

  static PosDesign of(BuildContext context) => Theme.of(context).brightness == Brightness.dark ? dark : light;
}

/// ألوان شاشة البيع التي لا يغطيها ColorScheme: المربعات، لوحة الطلب، صندوق الإجمالي، شرائح الأقسام.
@immutable
class PosColors extends ThemeExtension<PosColors> {
  const PosColors({
    required this.pageBg,
    required this.tile,
    required this.tileBorder,
    required this.tileText,
    required this.tilePrice,
    required this.tileShadow,
    required this.panel,
    required this.panelBorder,
    required this.panelShadow,
    required this.lineBg,
    required this.totalBg,
    required this.totalBorder,
    required this.totalText,
    required this.payBg,
    required this.payText,
    required this.pillOnBg,
    required this.pillOnText,
    required this.pillOffBg,
    required this.pillOffText,
    required this.pillBorder,
  });

  final Gradient? pageBg;
  final Gradient tile;
  final Color tileBorder, tileText, tilePrice;
  final List<BoxShadow> tileShadow;
  final Color panel, panelBorder;
  final List<BoxShadow> panelShadow;
  final Color lineBg;
  final Color totalBg, totalBorder, totalText;
  final Color? payBg, payText;
  final Color pillOnBg, pillOnText, pillOffBg, pillOffText, pillBorder;

  // الفاتح (زجاجي): خلفية رمادية بنفسجية هادئة بلون واحد، نص غامق، حدود واضحة، وصندوق إجمالي غامق بنص ذهبي
  static const light = PosColors(
    pageBg: LinearGradient(begin: Alignment.topRight, end: Alignment.bottomLeft, colors: [Color(0xFFF3F3FA), Color(0xFFECEBF7)]),
    tile: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFFFFFFFF), Color(0xFFF6F5FC)]),
    tileBorder: Color(0x733C2D82),
    tileText: Color(0xFF140D3A),
    tilePrice: Color(0xFF7A4D00),
    tileShadow: [BoxShadow(color: Color(0x1F1E1250), blurRadius: 14, offset: Offset(0, 5))],
    panel: Color(0xF2FFFFFF),
    panelBorder: Color(0x733C2D82),
    panelShadow: [BoxShadow(color: Color(0x261E1250), blurRadius: 28, offset: Offset(0, 10))],
    lineBg: Color(0xFFEFEEF9),
    totalBg: Color(0xFF1E1250),
    totalBorder: Color(0xFFF5C518),
    totalText: Color(0xFFF5C518),
    payBg: Color(0xFFF5C518),
    payText: Color(0xFF1A102B),
    pillOnBg: Color(0xFF2D1B78),
    pillOnText: Color(0xFFF4F1FF),
    pillOffBg: Color(0xCCFFFFFF),
    pillOffText: Color(0xFF140D3A),
    pillBorder: Color(0x733C2D82),
  );

  // الداكن (زجاجي): بنفسجي عميق، نص أبيض مائل للبنفسجي (لا أبيض نقي لتقليل الوهج)، السلة وشريط الدفع شبه معتمين
  static const violet = PosColors(
    pageBg: LinearGradient(begin: Alignment.topRight, end: Alignment.bottomLeft, stops: [0, 0.55, 1], colors: [Color(0xFF120A33), Color(0xFF0B0620), Color(0xFF0A1424)]),
    tile: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFF3A2570), Color(0xFF241150)]),
    tileBorder: Color(0x40C4B5FD),
    tileText: Color(0xFFF1EEFF),
    tilePrice: Color(0xFFF5C518),
    tileShadow: [BoxShadow(color: Color(0x66080218), blurRadius: 16, offset: Offset(0, 8))],
    panel: Color(0xE00E0826),
    panelBorder: Color(0x47C4B5FD),
    panelShadow: [BoxShadow(color: Color(0x80080218), blurRadius: 40, offset: Offset(0, 20))],
    lineBg: Color(0x14FFFFFF),
    totalBg: Color(0xFF0D0320),
    totalBorder: Color(0x73F5C518),
    totalText: Color(0xFFF5C518),
    payBg: Color(0xFFF5C518),
    payText: Color(0xFF1A102B),
    pillOnBg: Color(0xFFF5C518),
    pillOnText: Color(0xFF1A102B),
    pillOffBg: Color(0x14FFFFFF),
    pillOffText: Color(0xFFE9E3FF),
    pillBorder: Color(0x40C4B5FD),
  );

  /// بدون ثيم التطبيق (اختبارات أو شاشة معزولة): الفاتح
  static PosColors of(BuildContext context) => Theme.of(context).extension<PosColors>() ?? light;

  @override
  PosColors copyWith() => this;

  @override
  PosColors lerp(ThemeExtension<PosColors>? other, double t) => other is PosColors && t >= 0.5 ? other : this;
}

ThemeData lightTheme() {
  final scheme = ColorScheme.fromSeed(seedColor: const Color(0xFF2D1B78)).copyWith(
    primary: const Color(0xFF2D1B78),
    onPrimary: const Color(0xFFF4F1FF),
    onSurface: const Color(0xFF140D3A),
    outline: const Color(0xFF5B4FA0),
    outlineVariant: const Color(0x733C2D82),
  );
  return ThemeData(
    colorScheme: scheme,
    useMaterial3: true,
    fontFamily: 'Inter',
    fontFamilyFallback: const ['IBMPlexSansArabic'],
    visualDensity: VisualDensity.comfortable,
    scaffoldBackgroundColor: const Color(0xFFF3F3FA),
    extensions: const [PosColors.light],
  );
}

ThemeData violetTheme() {
  const gold = Color(0xFFF5C518);
  final scheme = ColorScheme.fromSeed(seedColor: const Color(0xFF5B21B6), brightness: Brightness.dark).copyWith(
    primary: const Color(0xFF7C3AED),
    onPrimary: const Color(0xFFF4F1FF),
    primaryContainer: const Color(0xFF4C1D95),
    onPrimaryContainer: Colors.white,
    secondary: gold,
    onSecondary: const Color(0xFF1A102B),
    secondaryContainer: const Color(0xFF3A2570),
    onSecondaryContainer: Colors.white,
    tertiary: gold,
    surface: const Color(0xFF1B0A38),
    onSurface: const Color(0xFFF1EEFF),
    onSurfaceVariant: const Color(0xFFD8CCF5),
    surfaceContainerLowest: const Color(0xFF150629),
    surfaceContainerLow: const Color(0xFF1F0E40),
    surfaceContainer: const Color(0xFF241247),
    surfaceContainerHigh: const Color(0xFF2A1650),
    surfaceContainerHighest: const Color(0xFF2E1A55),
    outline: const Color(0xFFA78BFA),
    outlineVariant: const Color(0xFF4C3A7A),
  );
  return ThemeData(
    colorScheme: scheme,
    useMaterial3: true,
    fontFamily: 'Inter',
    fontFamilyFallback: const ['IBMPlexSansArabic'],
    visualDensity: VisualDensity.comfortable,
    scaffoldBackgroundColor: const Color(0xFF130529),
    appBarTheme: const AppBarTheme(
      backgroundColor: Color(0xFF210A42),
      foregroundColor: Colors.white,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
    ),
    // البنفسجي الأساسي غامق على الخلفية الليلية: النصوص والإطارات تستعمل بنفسجيًا فاتحًا
    textButtonTheme: TextButtonThemeData(style: TextButton.styleFrom(foregroundColor: const Color(0xFFDDD6FE))),
    outlinedButtonTheme: OutlinedButtonThemeData(style: OutlinedButton.styleFrom(foregroundColor: const Color(0xFFDDD6FE))),
    dialogTheme: const DialogThemeData(backgroundColor: Color(0xFF22103F), surfaceTintColor: Colors.transparent),
    extensions: const [PosColors.violet],
  );
}
