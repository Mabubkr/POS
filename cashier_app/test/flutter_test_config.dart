// يُنفَّذ تلقائيًا قبل كل ملف اختبار. LocalDb.open يهيّئ sqflite_ffi على ويندوز ولينكس فقط، فعلى ماك
// (جهاز المطوّر) تفشل اختبارات القاعدة بـ «databaseFactory not initialized». هنا نهيّئه للاختبارات على كل المنصات.
import 'dart:async';

import 'package:sqflite_common_ffi/sqflite_ffi.dart';

Future<void> testExecutable(FutureOr<void> Function() testMain) async {
  sqfliteFfiInit();
  databaseFactory = databaseFactoryFfi;
  await testMain();
}
