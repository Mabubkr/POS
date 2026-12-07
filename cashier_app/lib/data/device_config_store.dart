import 'dart:convert';

import '../core/error_reporter.dart';
import '../zatca/key_store.dart';
import 'api_client.dart';
import 'local_db.dart';

/// إعداد ربط الجهاز: العنوان والمعرّف في قاعدة الجهاز، ورمز الجهاز في مخزن النظام المشفّر
/// (Windows: DPAPI بحساب المستخدم، iPad: سلسلة المفاتيح) — فنسخ ملف القاعدة وحده لا يكفي لانتحال الجهاز.
class DeviceConfigStore {
  DeviceConfigStore(this.db, {SecretStore? store}) : store = store ?? SecureSecretStore();
  final LocalDb db;
  final SecretStore store;

  static const _key = 'device_config';
  static String _tokenKey(String deviceId) => 'device.token.$deviceId';

  /// null = الجهاز غير مربوط (أو فُقد رمزه من المخزن الآمن) → شاشة الإعداد
  Future<DeviceConfig?> load() async {
    final raw = await db.get(_key);
    if (raw == null) return null;
    final j = jsonDecode(raw) as Map<String, dynamic>;
    final deviceId = j['deviceId'] as String;
    final legacy = j['token'] as String?;
    if (legacy != null && legacy.isNotEmpty) {
      // نسخة قديمة: الرمز صريح في القاعدة → يُنقل للمخزن الآمن ويُحذف منها
      if (await _secure(deviceId, legacy)) {
        await db.set(_key, jsonEncode({'serverUrl': j['serverUrl'], 'deviceId': deviceId}));
      }
      return DeviceConfig(j['serverUrl'] as String, deviceId, legacy);
    }
    final token = await store.read(_tokenKey(deviceId));
    return token == null ? null : DeviceConfig(j['serverUrl'] as String, deviceId, token);
  }

  Future<void> save(DeviceConfig c) async {
    final ok = await _secure(c.deviceId, c.token);
    // تعذّر المخزن الآمن على هذا الجهاز: يبقى الرمز في القاعدة كي لا يتوقف البيع
    await db.set(_key, jsonEncode(ok ? {'serverUrl': c.serverUrl, 'deviceId': c.deviceId} : c.toJson()));
  }

  /// فصل الجهاز: يحذف رمزه من المخزن الآمن وإعداد الربط من القاعدة (تغيير الفرع أو الخادم أو بيع الجهاز)
  Future<void> clear() async {
    final raw = await db.get(_key);
    if (raw != null) {
      try {
        final id = (jsonDecode(raw) as Map<String, dynamic>)['deviceId'] as String?;
        if (id != null) await store.delete(_tokenKey(id));
      } catch (e, st) {
        ErrorReporter.add(e, st, screen: 'device-token');
      }
    }
    await db.delete(_key);
  }

  Future<bool> _secure(String deviceId, String token) async {
    try {
      await store.write(_tokenKey(deviceId), token);
      return await store.read(_tokenKey(deviceId)) == token;
    } catch (e, st) {
      ErrorReporter.add(e, st, screen: 'device-token');
      return false;
    }
  }
}
