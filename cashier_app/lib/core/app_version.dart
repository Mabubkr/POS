import 'package:flutter/foundation.dart';

/// نسخة التطبيق تصل وقت البناء (codemagic: --dart-define=APP_VERSION="1.0.0 (42)")
/// وتُقبل أيضًا بصيغة pubspec «1.0.0+42». تُرسل للخادم مع كل طلب ليعرف مدير النظام نسخة كل جهاز.
const _raw = String.fromEnvironment('APP_VERSION', defaultValue: '1.0.0+1');
final _m = RegExp(r'^(\d+\.\d+\.\d+)\s*(?:\+|\()\s*(\d+)\)?$').firstMatch(_raw.trim());

/// بصيغة الخادم الموحّدة: 1.0.0+42
String get kAppVersion {
  final m = _m;
  return m != null ? '${m.group(1)}+${m.group(2)}' : _raw;
}
int get kAppBuild => int.tryParse(_m?.group(2) ?? '') ?? 0;

/// أقل رقم بناء تسمح به المنشأة (يصل من الخادم مع الردود). null = بلا قيد أو لم يُعرف بعد (بلا إنترنت)
final minAppBuild = ValueNotifier<int?>(null);

/// يقرأ الحد من رأس الرد ويحدّثه (غيابه في رد ناجح = أُلغي القيد)
void readMinBuild(Map<String, String> headers) {
  final v = headers['x-min-app-build'];
  minAppBuild.value = v == null ? null : int.tryParse(v);
}

bool get appOutdated => minAppBuild.value != null && kAppBuild < minAppBuild.value!;
