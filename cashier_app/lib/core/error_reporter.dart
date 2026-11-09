import 'package:flutter/foundation.dart';

import '../data/api_client.dart';

/// أخطاء التطبيق غير المتوقعة: تُجمع في الذاكرة وتُرسل للخادم مع المزامنة التالية
/// لتظهر لفريق الدعم في لوحة المنصة (لا تُرسل أي بيانات طلبات أو عملاء).
class ErrorReporter {
  ErrorReporter._();
  static const version = String.fromEnvironment('APP_VERSION', defaultValue: '1.0.0');
  static final List<Map<String, String>> _queue = [];

  static void add(Object error, StackTrace? stack, {String? screen}) {
    final message = error.toString().split('\n').first;
    if (message.isEmpty) return;
    // نفس الخطأ المتكرر يكفي مرة في الدفعة الواحدة
    if (_queue.any((e) => e['message'] == message)) return;
    if (_queue.length >= 20) _queue.removeAt(0);
    _queue.add({
      'message': message.length > 400 ? message.substring(0, 400) : message,
      'detail': (stack?.toString() ?? '').split('\n').take(25).join('\n'),
      if (screen != null) 'screen': screen,
    });
  }

  /// يُستدعى بعد مزامنة ناجحة. عند الفشل تبقى الأخطاء للمحاولة التالية.
  static Future<void> flush(ApiClient api) async {
    if (_queue.isEmpty) return;
    final batch = List<Map<String, String>>.from(_queue);
    try {
      await api.postErrors(batch, version);
      _queue.removeWhere(batch.contains);
    } catch (e) {
      debugPrint('error report failed (will retry): $e');
    }
  }
}
