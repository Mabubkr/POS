// تدفق الربط على الجهاز مقابل خادم مزيّف: المفتاح يبقى على الجهاز، والمعلّق يُلغى عند أي فشل.
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:pointycastle/export.dart';
import 'package:pos_cashier/zatca/csr.dart';
import 'package:pos_cashier/zatca/key_store.dart';
import 'package:pos_cashier/zatca/onboarding.dart';
import 'package:pos_cashier/zatca/signer.dart';

final _curve = ECDomainParameters('secp256k1');

int _hl(List<int> b, int p) => (b[p + 1] & 0x80) == 0 ? 2 : 2 + (b[p + 1] & 0x7f);
int _bl(List<int> b, int p) {
  final l = b[p + 1];
  if (l & 0x80 == 0) return l;
  var n = 0;
  for (var i = 0; i < (l & 0x7f); i++) {
    n = (n << 8) | b[p + 2 + i];
  }
  return n;
}

List<List<int>> _children(List<int> der) {
  final out = <List<int>>[];
  var p = _hl(der, 0);
  final end = p + _bl(der, 0);
  while (p < end) {
    final size = _hl(der, p) + _bl(der, p);
    out.add(der.sublist(p, p + size));
    p += size;
  }
  return out;
}

/// المفتاح العام (SPKI) من طلب الشهادة
List<int> _spkiOf(String csrForApi) {
  final pem = utf8.decode(base64Decode(csrForApi));
  final der = base64Decode(pem.replaceAll(RegExp(r'-----[^-]+-----|\s'), ''));
  return _children(_children(der)[0])[2];
}

bool _verify(List<int> spki, List<int> message, String sigB64) {
  final q = _curve.curve.decodePoint(spki.sublist(spki.length - 65))!;
  final sig = base64Decode(sigB64);
  final parts = _children(sig);
  BigInt big(List<int> el) => BigInt.parse(el.sublist(2).map((x) => x.toRadixString(16).padLeft(2, '0')).join(), radix: 16);
  final v = ECDSASigner(SHA256Digest())..init(false, PublicKeyParameter<ECPublicKey>(ECPublicKey(q, _curve)));
  return v.verifySignature(Uint8List.fromList(message), ECSignature(big(parts[0]), big(parts[1])));
}

Map<String, dynamic> _cert(List<int> spki) => {
      'certificateBase64': base64Encode(utf8.encode('CERT')),
      'issuer': 'CN=TSZEINVOICE-SubCA-1',
      'serial': '12345',
      'publicKeyDer': base64Encode(spki),
      'certSignature': base64Encode(List.filled(71, 9)),
      'validTo': '2031-01-01T00:00:00.000Z',
    };

class FakeServer {
  final Map<String, dynamic> csrInput;
  String complianceStatus = 'COMPLIANCE';
  bool wrongCertKey = false;
  bool throwOnFinish = false;
  bool throwOnCsr = false;
  List<int>? spki;
  final verified = <String>[];
  FakeServer(this.csrInput);

  Future<Map<String, dynamic>> start(Map<String, dynamic> b) async => {
        'env': 'SIMULATION',
        'csr': csrInput,
        'seller': {'name': 'كيان', 'vatNumber': '300000000000003', 'street': 'شارع', 'buildingNumber': '1234', 'district': 'العليا', 'city': 'الرياض', 'postalCode': '12345'},
      };

  Future<Map<String, dynamic>> csr(Map<String, dynamic> b) async {
    if (throwOnCsr) throw const SocketException('offline');
    expect(b['otp'], '123456');
    if (complianceStatus != 'COMPLIANCE') return {'status': 'FAILED', 'error': 'Invalid OTP'};
    spki = _spkiOf(b['csr'] as String);
    final key = wrongCertKey ? publicKeySpki(generateDeviceKey()) : spki!;
    return {'status': 'COMPLIANCE', 'certificate': _cert(key)};
  }

  Future<Map<String, dynamic>> finish(Map<String, dynamic> b) async {
    if (throwOnFinish) throw const SocketException('offline');
    final samples = (b['samples'] as List).cast<Map<String, dynamic>>();
    expect(samples.map((s) => s['type']), ['INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE']);
    for (final s in samples) {
      final xml = s['xml'] as String;
      final sig = RegExp(r'<ds:SignatureValue>([A-Za-z0-9+/=]+)</ds:SignatureValue>').firstMatch(xml)!.group(1)!;
      expect(_verify(spki!, base64Decode(s['invoiceHash'] as String), sig), isTrue, reason: 'توقيع ${s['type']} بمفتاح الطلب');
      verified.add(s['type'] as String);
    }
    return {'status': 'ACTIVE', 'certificate': _cert(spki!), 'chain': {'icv': 41, 'pih': 'UElILTQx'}};
  }
}

void main() {
  final fx = jsonDecode(File('test/fixtures/zatca_golden.json').readAsStringSync()) as Map<String, dynamic>;
  final input = (fx['csr'] as Map<String, dynamic>)['input'] as Map<String, dynamic>;

  late MemorySecretStore store;
  late DeviceKeyVault vault;
  late FakeServer server;
  DeviceCertificate? saved;
  (int, String)? chain;

  DeviceOnboarding flow() => DeviceOnboarding(
        start: server.start,
        csr: server.csr,
        finish: server.finish,
        vault: vault,
        onLinked: (c, icv, pih) async {
          saved = c;
          chain = (icv, pih);
        },
      );

  setUp(() {
    store = MemorySecretStore();
    vault = DeviceKeyVault(store, 'dev-1');
    server = FakeServer(input);
    saved = null;
  });

  test('ربط ناجح: الطلب والمستندات موقّعة بمفتاح الجهاز، والمفتاح يصبح فعّالًا والشهادة تُحفظ', () async {
    final steps = <String>[];
    final r = await flow().run(userId: 'u', pin: '1', otp: '123456', onStep: steps.add);
    expect(r.ok, isTrue, reason: r.error);
    expect(steps.length, 5);
    expect(server.verified, ['INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE']);
    final active = await vault.active();
    expect(active, isNotNull);
    expect(publicKeySpki(active!), server.spki);
    expect(await vault.pending(), isNull);
    expect(saved!.publicKeyDer, server.spki);
    expect(saved!.validTo!.year, 2031);
    expect(chain, (41, 'UElILTQx'));
    // الشهادة تُحفظ وتُقرأ
    final back = certificateFromKv(jsonEncode(saved!.toJson()))!;
    expect(back.serial, '12345');
    expect(back.certSignature, saved!.certSignature);
  });

  test('رفض الهيئة (OTP خاطئ): المفتاح المعلّق يُلغى والمفتاح الفعّال السابق باقٍ', () async {
    await flow().run(userId: 'u', pin: '1', otp: '123456');
    final before = await vault.active();
    server.complianceStatus = 'FAILED';
    final r = await flow().run(userId: 'u', pin: '1', otp: '123456');
    expect(r.ok, isFalse);
    expect(r.error, 'Invalid OTP');
    expect(await vault.pending(), isNull);
    expect(await vault.active(), before);
  });

  test('شهادة لا تطابق مفتاح الجهاز تُرفض', () async {
    server.wrongCertKey = true;
    final r = await flow().run(userId: 'u', pin: '1', otp: '123456');
    expect(r.ok, isFalse);
    expect(await vault.active(), isNull);
    expect(await vault.pending(), isNull);
  });

  test('ضاع رد الإنهاء: المفتاح المعلّق يبقى، ثم يُكمل الربط من حالة الخادم', () async {
    server.throwOnFinish = true;
    await expectLater(flow().run(userId: 'u', pin: '1', otp: '123456'), throwsA(isA<SocketException>()));
    expect(await vault.pending(), isNotNull, reason: 'الخادم ربما حفظ هذا المفتاح — لا يُحذف');
    expect(await vault.active(), isNull);
    expect(saved, isNull);

    Future<void> onLinked(DeviceCertificate c, int icv, String pih) async {
      saved = c;
      chain = (icv, pih);
    }

    final status = {
      'status': 'ACTIVE', 'keyOnDevice': true, 'deviceKey': base64Encode(server.spki!),
      'certificate': _cert(server.spki!), 'chain': {'icv': 7, 'pih': 'UElILTc='},
    };
    // مفتاح آخر على الخادم: لا يُعتمد المعلّق
    final other = {...status, 'deviceKey': base64Encode(publicKeySpki(generateDeviceKey()))};
    expect(await recoverLostLink(status: other, vault: vault, onLinked: onLinked), isFalse);
    expect(await vault.active(), isNull);

    expect(await recoverLostLink(status: status, vault: vault, onLinked: onLinked), isTrue);
    expect(publicKeySpki((await vault.active())!), server.spki);
    expect(await vault.pending(), isNull);
    expect(saved!.publicKeyDer, server.spki);
    expect(chain, (7, 'UElILTc='));
    // مرة ثانية: لا شيء
    expect(await recoverLostLink(status: status, vault: vault, onLinked: onLinked), isFalse);
  });

  test('انقطاع قبل الإنهاء (طلب الشهادة): المعلّق يُلغى', () async {
    server.throwOnCsr = true;
    await expectLater(flow().run(userId: 'u', pin: '1', otp: '123456'), throwsA(isA<SocketException>()));
    expect(await vault.pending(), isNull);
  });
}
