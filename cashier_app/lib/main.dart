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
  final db = await LocalDb.open();
  final cfgJson = await db.get('device_config');
  // خدمة المزامنة تُنشأ مرة واحدة فقط طوال عمر التطبيق
  final sync = cfgJson == null
      ? null
      : (SyncService(db, ApiClient(DeviceConfig.fromJson(jsonDecode(cfgJson))))..start());
  runApp(PosApp(db: db, sync: sync));
}

class PosApp extends StatelessWidget {
  const PosApp({super.key, required this.db, this.sync});
  final LocalDb db;
  final SyncService? sync;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'نقاط البيع',
      debugShowCheckedModeBanner: false,
      locale: const Locale('ar'),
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
      home: sync == null ? SetupScreen(db: db) : PinScreen(sync: sync!),
    );
  }
}
