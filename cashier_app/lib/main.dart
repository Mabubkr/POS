import 'dart:ui';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';

import 'core/error_reporter.dart';
import 'data/api_client.dart';
import 'data/device_config_store.dart';
import 'data/local_db.dart';
import 'screens/pin_screen.dart';
import 'screens/setup_screen.dart';
import 'sync/sync_service.dart';
import 'core/i18n.dart';
import 'core/app_theme.dart';
import 'core/app_version.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // الأخطاء غير المتوقعة تُرسل لفريق الدعم مع المزامنة (التطبيق يستمر في العمل)
  FlutterError.onError = (details) {
    FlutterError.presentError(details);
    ErrorReporter.add(details.exception, details.stack, screen: details.library);
  };
  PlatformDispatcher.instance.onError = (error, stack) {
    ErrorReporter.add(error, stack);
    return true;
  };
  // تظهر النافذة فورًا بشاشة تحميل، وتُفتح قاعدة البيانات والمزامنة خلفها
  runApp(const _Boot());
}

/// شاشة بدء التشغيل: تمنع انطباع «البرنامج لا يفتح» أثناء تحميل البيانات المحلية
class _Boot extends StatefulWidget {
  const _Boot();
  @override
  State<_Boot> createState() => _BootState();
}

class _BootState extends State<_Boot> {
  LocalDb? _db;
  SyncService? _sync;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _start();
  }

  Future<void> _start() async {
    setState(() => _error = null);
    try {
      final db = await LocalDb.open();
      appLang.value = (await db.get('ui_lang')) == 'en' ? 'en' : 'ar';
      await loadAppTheme(db);
      final cfg = await DeviceConfigStore(db).load();
      // خدمة المزامنة تُنشأ مرة واحدة فقط طوال عمر التطبيق
      final sync = cfg == null ? null : (SyncService(db, ApiClient(cfg))..start());
      runningSync = sync;
      if (!mounted) return;
      setState(() {
        _db = db;
        _sync = sync;
      });
    } catch (e, st) {
      ErrorReporter.add(e, st, screen: 'startup');
      if (mounted) setState(() => _error = e);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_db != null) return PosApp(db: _db!, sync: _sync);
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: ThemeData(colorSchemeSeed: const Color(0xFF0F766E), useMaterial3: true),
      home: Directionality(
        textDirection: TextDirection.rtl,
        child: Scaffold(
          body: Center(
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              Image.asset('assets/brand/zimam-icon.png', height: 96),
              const SizedBox(height: 14),
              Image.asset('assets/brand/zimam-word.png', height: 40),
              const SizedBox(height: 28),
              if (_error == null) ...[
                const SizedBox(width: 36, height: 36, child: CircularProgressIndicator(strokeWidth: 3)),
                const SizedBox(height: 14),
                Text(tr('جارٍ التشغيل… لا تفتح البرنامج مرة أخرى')),
              ] else ...[
                Text(tr('تعذّر تشغيل البرنامج'), style: TextStyle(fontSize: 18, color: Colors.red)),
                const SizedBox(height: 8),
                SizedBox(width: 520, child: Text('$_error', textAlign: TextAlign.center, maxLines: 4, overflow: TextOverflow.ellipsis)),
                const SizedBox(height: 16),
                FilledButton(onPressed: _start, child: Text(tr('إعادة المحاولة'))),
              ],
            ]),
          ),
        ),
      ),
    );
  }
}

class PosApp extends StatelessWidget {
  const PosApp({super.key, required this.db, this.sync});
  final LocalDb db;
  final SyncService? sync;

  @override
  Widget build(BuildContext context) {
    // تغيير اللغة يعيد بناء التطبيق من شاشة الدخول (الزر في شاشتي الدخول والإعداد فقط)
    return ValueListenableBuilder<String>(
      valueListenable: appLang,
      builder: (context, lang, _) => ValueListenableBuilder<String>(
        valueListenable: appTheme,
        builder: (context, themeName, _) => _app(lang, themeName),
      ),
    );
  }

  Widget _app(String lang, String themeName) {
    return MaterialApp(
      key: ValueKey(lang),
      title: tr('نقاط البيع'),
      debugShowCheckedModeBanner: false,
      locale: Locale(lang),
      supportedLocales: const [Locale('ar'), Locale('en')],
      localizationsDelegates: const [
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      theme: themeName == 'violet' ? violetTheme() : lightTheme(),
      // بعد «ربط من جديد» تتغير خدمة المزامنة: runningSync هي الحالية دائمًا
      home: (runningSync ?? sync) == null ? SetupScreen(db: db) : PinScreen(sync: (runningSync ?? sync)!),
      // نسخة أقدم مما تسمح به المنشأة: يتوقف البيع حتى التحديث، والمزامنة تكمل رفع المحفوظ في الخلفية
      builder: (context, child) => ValueListenableBuilder<int?>(
        valueListenable: minAppBuild,
        builder: (context, min, _) => Stack(children: [
          if (child != null) child,
          if (appOutdated) UpdateRequired(min: min!),
        ]),
      ),
    );
  }
}

/// شاشة «حدّث التطبيق»: تغطي التطبيق كله وتمنع البيع
class UpdateRequired extends StatelessWidget {
  const UpdateRequired({super.key, required this.min});
  final int min;

  @override
  Widget build(BuildContext context) {
    return Positioned.fill(
      child: Material(
        color: Colors.white,
        child: Directionality(
          textDirection: isEn ? TextDirection.ltr : TextDirection.rtl,
          child: Center(
            child: Padding(
              padding: const EdgeInsets.all(32),
              child: Column(mainAxisSize: MainAxisSize.min, children: [
                const Icon(Icons.system_update, size: 72, color: Color(0xFF0F766E)),
                const SizedBox(height: 16),
                Text(tr('حدّث التطبيق لمتابعة البيع'), style: const TextStyle(fontSize: 24, fontWeight: FontWeight.bold)),
                const SizedBox(height: 10),
                Text(tr('نسخة هذا الجهاز {0} أقدم من المسموح ({1}). الطلبات المحفوظة تُرفع تلقائيًا.', [kAppVersion, min]), textAlign: TextAlign.center),
                const SizedBox(height: 6),
                Text(tr('ثبّت النسخة الأحدث من متجر التطبيقات أو من مدير النظام، ثم افتح البرنامج.'), textAlign: TextAlign.center, style: const TextStyle(color: Colors.black54)),
              ]),
            ),
          ),
        ),
      ),
    );
  }
}
