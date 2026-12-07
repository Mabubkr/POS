import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:http_parser/http_parser.dart' show MediaType;

import '../core/app_version.dart';

class DeviceConfig {
  final String serverUrl; // مثل: http://192.168.1.10:3000/api/v1
  final String deviceId;
  final String token;
  DeviceConfig(this.serverUrl, this.deviceId, this.token);

  Map<String, dynamic> toJson() =>
      {'serverUrl': serverUrl, 'deviceId': deviceId, 'token': token};
  factory DeviceConfig.fromJson(Map<String, dynamic> j) =>
      DeviceConfig(j['serverUrl'], j['deviceId'], j['token']);
}

class ApiException implements Exception {
  final int status;
  final String body;
  ApiException(this.status, this.body);
  @override
  String toString() => 'API $status: $body';

  /// رمز السبب من الخادم (code) إن وُجد، مثل DEVICE_UNKNOWN
  String? get code {
    try {
      final m = jsonDecode(body);
      final v = m is Map ? m['code'] : null;
      return v is String ? v : null;
    } catch (_) {
      return null;
    }
  }

  /// رسالة الخطأ من الخادم (message) إن وُجدت
  String get message {
    try {
      final m = jsonDecode(body);
      final v = m is Map ? m['message'] : null;
      if (v is List) return v.join('، ');
      if (v is String) return v;
    } catch (_) {}
    return body;
  }
}

class ApiClient {
  ApiClient(this.config);
  final DeviceConfig config;
  static const _timeout = Duration(seconds: 10);

  Map<String, String> get _headers => {
        'Content-Type': 'application/json',
        'x-device-id': config.deviceId,
        'Authorization': 'Bearer ${config.token}',
        'x-app-version': kAppVersion,
      };

  Uri _u(String path) => Uri.parse('${config.serverUrl}$path');

  /// رابط كامل لملف من الخادم (مثل صور المنتجات): /uploads/... → http://host:3000/uploads/...
  String fileUrl(String path) {
    final u = Uri.parse(config.serverUrl);
    return '${u.scheme}://${u.host}${u.hasPort ? ':${u.port}' : ''}$path';
  }

  Future<Map<String, dynamic>> getMenu() async {
    final r = await http.get(_u('/sync/menu'), headers: _headers).timeout(_timeout);
    if (r.statusCode != 200) throw ApiException(r.statusCode, r.body);
    readMinBuild(r.headers);
    return jsonDecode(utf8.decode(r.bodyBytes));
  }

  Future<Map<String, dynamic>> push({
    required List<Map<String, dynamic>> shifts,
    required List<Map<String, dynamic>> orders,
    List<Map<String, dynamic>> cashMovements = const [],
    int? pendingTotal,
    String? oldestOutsideBatch,
    List<Map<String, dynamic>> zatcaSignatures = const [],
  }) async {
    final r = await http
        .post(_u('/sync/push'),
            headers: _headers,
            body: jsonEncode({
              'shifts': shifts,
              'orders': orders,
              if (cashMovements.isNotEmpty) 'cashMovements': cashMovements,
              if (pendingTotal != null) 'pendingTotal': pendingTotal,
              if (oldestOutsideBatch != null) 'oldestOutsideBatch': oldestOutsideBatch,
              if (zatcaSignatures.isNotEmpty) 'zatcaSignatures': zatcaSignatures,
            }))
        // ح-02: دفعة كبيرة بعد انقطاع تحتاج وقتًا أطول (100 طلب ≈ دقيقة كحد أقصى)؛ المهلة القصيرة كانت تقطعها
        // قبل الرد فيعيد الجهاز إرسالها مرة بعد مرة
        .timeout(Duration(seconds: 10 + orders.length ~/ 2));
    if (r.statusCode != 200) throw ApiException(r.statusCode, r.body);
    return jsonDecode(utf8.decode(r.bodyBytes));
  }

  /// رمز فك الارتباط (بعد طلب المدير من اللوحة): يُصدر فقط بلا وردية مفتوحة ولا عمليات غير مرفوعة
  Future<Map<String, dynamic>> unlinkCode({required int pending, required int openShifts}) async {
    final r = await http
        .post(_u('/sync/unlink-code'), headers: _headers, body: jsonEncode({'pending': pending, 'openShifts': openShifts}))
        .timeout(_timeout);
    if (r.statusCode != 200) throw ApiException(r.statusCode, r.body);
    return jsonDecode(utf8.decode(r.bodyBytes));
  }

  /// حالة ربط هذا الجهاز بالهيئة (وهل يظهر خيار الربط)
  Future<Map<String, dynamic>> zatcaStatus() async {
    final r = await http.get(_u('/sync/zatca/status'), headers: _headers).timeout(_timeout);
    if (r.statusCode != 200) throw ApiException(r.statusCode, r.body);
    return jsonDecode(utf8.decode(r.bodyBytes));
  }

  /// ربط بمفتاح على الجهاز (ح1-3): ثلاث مراحل — انظر lib/zatca/onboarding.dart
  Future<Map<String, dynamic>> zatcaOnboardStep(String step, Map<String, dynamic> body) async {
    final r = await http
        .post(_u('/sync/zatca/onboard/$step'), headers: _headers, body: jsonEncode(body))
        .timeout(const Duration(seconds: 90));
    if (r.statusCode != 200) throw ApiException(r.statusCode, r.body);
    return jsonDecode(utf8.decode(r.bodyBytes));
  }

  // ───── التوريد من المستودع ─────

  /// الطلب المقترح والطلبات المفتوحة لهذا الفرع
  Future<Map<String, dynamic>> supplyOverview() async {
    final r = await http.get(_u('/sync/supply'), headers: _headers).timeout(_timeout);
    if (r.statusCode != 200) throw ApiException(r.statusCode, r.body);
    return jsonDecode(utf8.decode(r.bodyBytes));
  }

  Future<Map<String, dynamic>> supplyRequest(String id) async {
    final r = await http.get(_u('/sync/supply/requests/$id'), headers: _headers).timeout(_timeout);
    if (r.statusCode != 200) throw ApiException(r.statusCode, r.body);
    return jsonDecode(utf8.decode(r.bodyBytes));
  }

  /// إرسال طلب توريد باسم موظف يملك الصلاحية
  Future<Map<String, dynamic>> supplyCreate(Map<String, dynamic> body) async {
    final r = await http.post(_u('/sync/supply/requests'), headers: _headers, body: jsonEncode(body)).timeout(_timeout);
    if (r.statusCode != 201 && r.statusCode != 200) throw ApiException(r.statusCode, r.body);
    return jsonDecode(utf8.decode(r.bodyBytes));
  }

  /// استلام ما وصل فعلًا من طلب مصروف
  Future<Map<String, dynamic>> supplyReceive(String id, Map<String, dynamic> body) async {
    final r = await http.post(_u('/sync/supply/requests/$id/receive'), headers: _headers, body: jsonEncode(body)).timeout(_timeout);
    if (r.statusCode != 200) throw ApiException(r.statusCode, r.body);
    return jsonDecode(utf8.decode(r.bodyBytes));
  }

  /// توريد المورّد المباشر: تعديل كميات الفرع قبل الموعد
  Future<Map<String, dynamic>> deliveryAdjust(String id, Map<String, dynamic> body) async {
    final r = await http.post(_u('/sync/supply/deliveries/$id/adjust'), headers: _headers, body: jsonEncode(body)).timeout(_timeout);
    if (r.statusCode != 200) throw ApiException(r.statusCode, r.body);
    return jsonDecode(utf8.decode(r.bodyBytes));
  }

  /// استلام توريد المورّد في الفرع
  Future<Map<String, dynamic>> deliveryReceive(String id, Map<String, dynamic> body) async {
    final r = await http.post(_u('/sync/supply/deliveries/$id/receive'), headers: _headers, body: jsonEncode(body)).timeout(_timeout);
    if (r.statusCode != 200) throw ApiException(r.statusCode, r.body);
    return jsonDecode(utf8.decode(r.bodyBytes));
  }

  /// صورة إيصال المشتريات النقدية (بعد مزامنة حركة النقد). 404 = لم تصل الحركة للخادم بعد
  Future<void> pettyReceipt(String id, List<int> bytes, String mime) async {
    final req = http.MultipartRequest('POST', _u('/sync/supply/petty/$id/receipt'))
      ..headers.addAll({'x-device-id': config.deviceId, 'Authorization': 'Bearer ${config.token}'})
      ..files.add(http.MultipartFile.fromBytes('file', bytes, filename: 'receipt.${mime.split('/').last}', contentType: MediaType.parse(mime)));
    final r = await http.Response.fromStream(await req.send().timeout(const Duration(seconds: 30)));
    if (r.statusCode != 200) throw ApiException(r.statusCode, r.body);
  }

  /// أصناف حذفها الكاشير من طلب لم يُدفع (رقابة). الخادم يتجاهل المكرر بمعرّفه
  Future<void> cartRemovals(List<Map<String, dynamic>> removals) async {
    final r = await http.post(_u('/sync/cart-removals'), headers: _headers, body: jsonEncode({'removals': removals})).timeout(_timeout);
    if (r.statusCode != 200) throw ApiException(r.statusCode, r.body);
  }

  /// أخطاء التطبيق (لفريق الدعم)
  Future<void> postErrors(List<Map<String, String>> errors, String version) async {
    final r = await http
        .post(_u('/sync/errors'), headers: _headers, body: jsonEncode({'errors': errors, 'version': version}))
        .timeout(_timeout);
    if (r.statusCode != 200) throw ApiException(r.statusCode, r.body);
  }
}
