import 'dart:convert';

import 'dart:ui';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';

import 'core/error_reporter.dart';
import 'data/api_client.dart';
import 'data/local_db.dart';
import 'screens/pin_screen.dart';
import 'screens/setup_screen.dart';
import 'sync/sync_service.dart';
import 'core/i18n.dart';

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
      final cfgJson = await db.get('device_config');
      // خدمة المزامنة تُنشأ مرة واحدة فقط طوال عمر التطبيق
      final sync = cfgJson == null
          ? null
          : (SyncService(db, ApiClient(DeviceConfig.fromJson(jsonDecode(cfgJson))))..start());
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
              const Icon(Icons.point_of_sale, size: 72, color: Color(0xFF0F766E)),
              const SizedBox(height: 16),
              Text(tr('نقاط البيع'), style: TextStyle(fontSize: 26, fontWeight: FontWeight.bold)),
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
      builder: (context, lang, _) => _app(lang),
    );
  }

  Widget _app(String lang) {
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
      theme: ThemeData(
        colorSchemeSeed: const Color(0xFF0F766E),
        useMaterial3: true,
        visualDensity: VisualDensity.comfortable,
      ),
      home: (sync ?? runningSync) == null ? SetupScreen(db: db) : PinScreen(sync: (sync ?? runningSync)!),
    );
  }
}
