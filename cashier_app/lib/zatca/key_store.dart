// خزنة مفتاح الجهاز: المفتاح الخاص يُحفظ في مخزن النظام الآمن ولا يُكتب في قاعدة البيانات ولا يُرسل.
//  • iPad/iOS: سلسلة المفاتيح (Keychain) بخاصية «هذا الجهاز فقط» فلا يُنقل مع النسخ الاحتياطي.
//  • Windows: مخزن بيانات الاعتماد المشفّر بحساب المستخدم (DPAPI).
// دورة المفتاح: «معلّق» عند طلب الشهادة ← «فعّال» بعد إصدار الهيئة للشهادة.
// طلب ربط جديد يولّد مفتاحًا معلّقًا جديدًا ولا يمس المفتاح الفعّال حتى ينجح.
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'csr.dart';

/// واجهة تخزين القيم السرية (تُستبدل في الاختبارات)
abstract class SecretStore {
  Future<String?> read(String key);
  Future<void> write(String key, String value);
  Future<void> delete(String key);
}

class SecureSecretStore implements SecretStore {
  static const _storage = FlutterSecureStorage(
    iOptions: IOSOptions(accessibility: KeychainAccessibility.first_unlock_this_device),
    mOptions: MacOsOptions(accessibility: KeychainAccessibility.first_unlock_this_device),
    aOptions: AndroidOptions(encryptedSharedPreferences: true),
  );

  @override
  Future<String?> read(String key) => _storage.read(key: key);
  @override
  Future<void> write(String key, String value) => _storage.write(key: key, value: value);
  @override
  Future<void> delete(String key) => _storage.delete(key: key);
}

class MemorySecretStore implements SecretStore {
  final Map<String, String> data = {};
  @override
  Future<String?> read(String key) async => data[key];
  @override
  Future<void> write(String key, String value) async => data[key] = value;
  @override
  Future<void> delete(String key) async => data.remove(key);
}

/// مفتاح الهيئة لجهاز مسجّل واحد (المفتاح مرتبط بمعرّف الجهاز في المنصة)
class DeviceKeyVault {
  final SecretStore store;
  final String deviceId;
  DeviceKeyVault(this.store, this.deviceId);

  String get _active => 'zatca.key.$deviceId';
  String get _pending => 'zatca.pending.$deviceId';

  Future<BigInt?> _read(String k) async {
    final v = await store.read(k);
    if (v == null || !RegExp(r'^[0-9a-f]{64}$').hasMatch(v)) return null;
    return keyFromHex(v);
  }

  /// المفتاح الفعّال (المرتبط بشهادة صادرة) — null إن لم يُربط الجهاز بعد
  Future<BigInt?> active() => _read(_active);

  /// مفتاح جديد لطلب شهادة. كل محاولة ربط تبدأ بمفتاح جديد.
  Future<BigInt> newPending() async {
    final d = generateDeviceKey();
    await store.write(_pending, keyToHex(d));
    return d;
  }

  Future<BigInt?> pending() => _read(_pending);

  /// بعد إصدار الشهادة: المعلّق يصبح الفعّال (المفتاح السابق يُستبدل)
  Future<BigInt> promote() async {
    final d = await _read(_pending);
    if (d == null) throw StateError('لا يوجد مفتاح معلّق');
    await store.write(_active, keyToHex(d));
    await store.delete(_pending);
    return d;
  }

  Future<void> discardPending() => store.delete(_pending);

  /// هل يطابق هذا المفتاح العام (SPKI) المفتاح الفعّال؟ للتحقق من الشهادة المستلمة.
  Future<bool> matches(List<int> spki, {bool pendingKey = false}) async {
    final d = await _read(pendingKey ? _pending : _active);
    if (d == null) return false;
    final mine = publicKeySpki(d);
    if (mine.length != spki.length) return false;
    for (var i = 0; i < mine.length; i++) {
      if (mine[i] != spki[i]) return false;
    }
    return true;
  }
}
