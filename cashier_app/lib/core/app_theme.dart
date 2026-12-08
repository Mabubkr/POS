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
    pageBg: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFFF3F3FA), Color(0xFFECEBF7)]),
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
    pageBg: RadialGradient(center: Alignment(-0.7, -1), radius: 1.3, colors: [Color(0xFF2A1060), Color(0xFF130529)]),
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
