// ث3 — رمز الجهاز في المخزن الآمن لا في قاعدة الجهاز، ونقل النسخ القديمة تلقائيًا.
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/data/api_client.dart';
import 'package:pos_cashier/data/device_config_store.dart';
import 'package:pos_cashier/zatca/key_store.dart';

import 'support/fake_sync.dart';

class _BrokenStore implements SecretStore {
  @override
  Future<String?> read(String key) async => throw Exception('no vault');
  @override
  Future<void> write(String key, String value) async => throw Exception('no vault');
  @override
  Future<void> delete(String key) async {}
}

void main() {
  test('الحفظ: الرمز في المخزن الآمن فقط، والقاعدة بلا رمز', () async {
    final db = FakeDb();
    final vault = MemorySecretStore();
    await DeviceConfigStore(db, store: vault).save(DeviceConfig('https://x/api/v1', 'dev-1', 'secret-token'));
    expect(db.kv['device_config'], isNot(contains('secret-token')));
    expect(vault.data['device.token.dev-1'], 'secret-token');
    final cfg = await DeviceConfigStore(db, store: vault).load();
    expect([cfg!.serverUrl, cfg.deviceId, cfg.token], ['https://x/api/v1', 'dev-1', 'secret-token']);
  });

  test('نسخة قديمة برمز صريح: يُنقل للمخزن الآمن ويُحذف من القاعدة دون إعادة ربط', () async {
    final db = FakeDb()..kv['device_config'] = jsonEncode({'serverUrl': 'https://x/api/v1', 'deviceId': 'dev-2', 'token': 'old'});
    final vault = MemorySecretStore();
    final cfg = await DeviceConfigStore(db, store: vault).load();
    expect(cfg!.token, 'old');
    expect(vault.data['device.token.dev-2'], 'old');
    expect(db.kv['device_config'], isNot(contains('old')));
  });

  test('تعذّر المخزن الآمن: يبقى الرمز في القاعدة ولا يتوقف البيع', () async {
    final db = FakeDb();
    await DeviceConfigStore(db, store: _BrokenStore()).save(DeviceConfig('https://x/api/v1', 'dev-3', 'tok'));
    expect(db.kv['device_config'], contains('tok'));
    final cfg = await DeviceConfigStore(db, store: _BrokenStore()).load();
    expect(cfg!.token, 'tok');
  });

  test('رمز مفقود من المخزن الآمن (حساب Windows آخر): يعود لشاشة الربط', () async {
    final db = FakeDb()..kv['device_config'] = jsonEncode({'serverUrl': 'https://x/api/v1', 'deviceId': 'dev-4'});
    expect(await DeviceConfigStore(db, store: MemorySecretStore()).load(), isNull);
  });
}
