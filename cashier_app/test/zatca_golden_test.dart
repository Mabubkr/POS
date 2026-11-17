// مطابقة التوقيع بين الكاشير والخادم: الشكل القانوني والتجزئة بايتًا ببايت، والتوقيع متبادل التحقق.
// ملف المطابقة يولّده الخادم: backend/scripts/zatca-fixture.ts
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:pointycastle/export.dart';
import 'package:pos_cashier/zatca/csr.dart';
import 'package:pos_cashier/zatca/key_store.dart';
import 'package:pos_cashier/zatca/signer.dart';
import 'package:pos_cashier/zatca/ubl.dart';

final _curve = ECDomainParameters('secp256k1');

BigInt _hex(String h) => BigInt.parse(h, radix: 16);

(BigInt, BigInt) _parseDerSig(Uint8List b) {
  var p = 2; // SEQUENCE + طول (قصير)
  BigInt readInt() {
    assert(b[p] == 0x02);
    final len = b[p + 1];
    final v = b.sublist(p + 2, p + 2 + len);
    p += 2 + len;
    return BigInt.parse(v.map((x) => x.toRadixString(16).padLeft(2, '0')).join(), radix: 16);
  }

  return (readInt(), readInt());
}

bool _verify(String pubHex, List<int> message, String sigB64) {
  final q = _curve.curve.decodePoint(List<int>.generate(pubHex.length ~/ 2, (i) => int.parse(pubHex.substring(i * 2, i * 2 + 2), radix: 16)))!;
  final (r, s) = _parseDerSig(base64Decode(sigB64));
  final v = ECDSASigner(SHA256Digest())..init(false, PublicKeyParameter<ECPublicKey>(ECPublicKey(q, _curve)));
  return v.verifySignature(Uint8List.fromList(message), ECSignature(r, s));
}

UblDocument _doc(Map<String, dynamic> j) {
  final s = j['seller'] as Map<String, dynamic>;
  return UblDocument(
    type: j['type'],
    number: j['number'],
    uuid: j['uuid'],
    issuedAt: DateTime.parse(j['issuedAt']),
    icv: j['icv'],
    previousHash: j['previousHash'],
    seller: UblSeller(
      name: s['name'], vatNumber: s['vatNumber'], crNumber: s['crNumber'], street: s['street'],
      buildingNumber: s['buildingNumber'], district: s['district'], city: s['city'], postalCode: s['postalCode'],
    ),
    lines: [
      for (final l in j['lines'] as List)
        UblLine(name: l['name'], quantity: l['quantity'], net: l['net'], vat: l['vat'], taxRateBp: l['taxRateBp']),
    ],
    discountNet: j['discountNet'],
    subtotal: j['subtotal'],
    vatAmount: j['vatAmount'],
    total: j['total'],
    paymentMeansCode: j['paymentMeansCode'],
    billingReference: j['billingReference'],
    creditReason: j['creditReason'],
  );
}

int _headerLen(List<int> b, [int p = 0]) => (b[p + 1] & 0x80) == 0 ? 2 : 2 + (b[p + 1] & 0x7f);
int _bodyLen(List<int> b, [int p = 0]) {
  final l = b[p + 1];
  if (l & 0x80 == 0) return l;
  var n = 0;
  for (var i = 0; i < (l & 0x7f); i++) {
    n = (n << 8) | b[p + 2 + i];
  }
  return n;
}

/// عناصر SEQUENCE الأعلى (كل عنصر بوسمه وطوله)
List<List<int>> _children(List<int> der) {
  final out = <List<int>>[];
  var p = _headerLen(der);
  final end = p + _bodyLen(der);
  while (p < end) {
    final size = _headerLen(der, p) + _bodyLen(der, p);
    out.add(der.sublist(p, p + size));
    p += size;
  }
  return out;
}

List<(int, List<int>)> _decodeTlv(String b64) {
  final b = base64Decode(b64);
  final out = <(int, List<int>)>[];
  var p = 0;
  while (p < b.length) {
    final tag = b[p], len = b[p + 1];
    out.add((tag, b.sublist(p + 2, p + 2 + len)));
    p += 2 + len;
  }
  return out;
}

void main() {
  final fx = jsonDecode(File('test/fixtures/zatca_golden.json').readAsStringSync()) as Map<String, dynamic>;
  final priv = _hex(fx['privateKeyHex']);
  final pub = fx['publicKeyHex'] as String;
  final dartSigs = <String, String>{};

  for (final raw in fx['docs'] as List) {
    final d = raw as Map<String, dynamic>;
    group(d['label'], () {
      final doc = _doc(d['input']);
      test('الشكل القانوني مطابق للخادم بايتًا ببايت', () {
        expect(buildCanonicalXml(doc), d['canonical']);
      });
      test('التجزئة مطابقة', () {
        expect(hashXml(buildCanonicalXml(doc)), d['hash']);
      });
      test('الكاشير يتحقق من توقيع الخادم', () {
        expect(_verify(pub, base64Decode(d['hash']), d['serverSignature']), isTrue);
      });
      test('توقيع الكاشير صالح', () {
        final sig = ecdsaSign(priv, base64Decode(d['hash']));
        expect(_verify(pub, base64Decode(d['hash']), sig), isTrue);
        dartSigs[d['hash']] = sig;
      });
    });
  }

  test('تجزئة SignedProperties مطابقة', () {
    final p = fx['signedProps'] as Map<String, dynamic>;
    final xml = signedProperties(p['time'], p['certHash'], p['issuer'], p['serial'], true);
    expect(base64Encode(utf8.encode(sha256Hex(xml))), p['hash']);
  });

  test('المستند الموقّع: QR بالوسوم 1–9 والتوقيع داخل الملف', () {
    final d0 = (fx['docs'] as List).first as Map<String, dynamic>;
    final doc = _doc(d0['input']);
    final cert = DeviceCertificate(
      certificateBase64: 'Q0VSVElGSUNBVEU=',
      issuer: 'CN=TSZEINVOICE-SubCA-1, DC=extgazt, DC=gov, DC=local',
      serial: '379112742831380471835263969587287663520528387',
      publicKeyDer: base64Decode(fx['publicKeySpkiB64']),
      certSignature: Uint8List.fromList(List.filled(71, 7)),
    );
    final s = signDocument(doc, priv, cert, signingTime: DateTime.utc(2026, 11, 17, 6, 5, 10));
    expect(s.invoiceHash, d0['hash']);
    final tags = _decodeTlv(s.qr);
    expect(tags.map((t) => t.$1).toList(), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(utf8.decode(tags[0].$2), doc.seller.name);
    expect(utf8.decode(tags[2].$2), '2026-11-17T06:05:09');
    expect(utf8.decode(tags[3].$2), '37.81');
    expect(utf8.decode(tags[4].$2), '4.93');
    expect(utf8.decode(tags[5].$2), d0['hash']);
    expect(_verify(pub, base64Decode(d0['hash']), utf8.decode(tags[6].$2)), isTrue);
    expect(s.xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<Invoice'), isTrue);
    expect(s.xml.contains('<ds:SignatureValue>${s.signatureValue}</ds:SignatureValue>'), isTrue);
    expect(s.xml.contains(s.qr), isTrue);
  });

  // ───── مفتاح الجهاز وطلب الشهادة ─────
  final csrInput = CsrInput.fromJson((fx['csr'] as Map<String, dynamic>)['input']);
  late CsrResult fixedCsr;
  late BigInt deviceKey;
  late CsrResult deviceCsr;

  group('طلب الشهادة (CSR)', () {
    test('المفتاح العام المشتق مطابق لمفتاح الخادم', () {
      expect(publicKeySpki(priv), base64Decode(fx['publicKeySpkiB64']));
      expect(keyFromHex(keyToHex(priv)), priv);
    });

    test('الجزء الموقَّع مطابق لبناء الخادم بايتًا ببايت', () {
      fixedCsr = buildCsr(csrInput, priv);
      expect(base64Encode(fixedCsr.infoDer), (fx['csr'] as Map<String, dynamic>)['infoB64']);
      expect(fixedCsr.csrPem.startsWith('-----BEGIN CERTIFICATE REQUEST-----\n'), isTrue);
      expect(utf8.decode(base64Decode(fixedCsr.csrForApi)), fixedCsr.csrPem);
    });

    test('مفتاح جديد على الجهاز: فريد، ويوقّع طلبًا صالحًا', () {
      deviceKey = generateDeviceKey();
      expect(generateDeviceKey() == deviceKey, isFalse);
      expect(publicPointOf(deviceKey).length, 65);
      deviceCsr = buildCsr(csrInput, deviceKey);
      final pubHex = publicPointOf(deviceKey).map((b) => b.toRadixString(16).padLeft(2, '0')).join();
      final der = base64Decode(deviceCsr.csrPem.replaceAll(RegExp(r'-----[^-]+-----|\s'), ''));
      final parts = _children(der);
      expect(parts.length, 3); // info, الخوارزمية، التوقيع
      final info = parts[0];
      expect(info, deviceCsr.infoDer);
      final bit = parts[2];
      expect(bit[0], 0x03);
      final sig = bit.sublist(_headerLen(bit) + 1); // نتجاوز بايت unused bits
      expect(_verify(pubHex, info, base64Encode(sig)), isTrue);
    });

    test('بيئة غير معروفة تُرفض', () {
      final bad = CsrInput.fromJson({...(fx['csr'] as Map<String, dynamic>)['input'], 'env': 'X'});
      expect(() => buildCsr(bad, priv), throwsArgumentError);
    });
  });

  group('خزنة المفتاح', () {
    test('معلّق ← فعّال، ومحاولة ربط فاشلة لا تمس المفتاح الفعّال', () async {
      final store = MemorySecretStore();
      final vault = DeviceKeyVault(store, 'dev-1');
      expect(await vault.active(), isNull);

      final k1 = await vault.newPending();
      expect(await vault.pending(), k1);
      expect(await vault.matches(publicKeySpki(k1), pendingKey: true), isTrue);
      expect(await vault.promote(), k1);
      expect(await vault.active(), k1);
      expect(await vault.pending(), isNull);
      expect(await vault.matches(publicKeySpki(k1)), isTrue);

      // محاولة ثانية فشلت: المعلّق يُلغى والفعّال باقٍ
      final k2 = await vault.newPending();
      expect(k2 == k1, isFalse);
      await vault.discardPending();
      expect(await vault.active(), k1);
      expect(await vault.matches(publicKeySpki(k2)), isFalse);

      // جهاز آخر على نفس المخزن لا يرى المفتاح
      expect(await DeviceKeyVault(store, 'dev-2').active(), isNull);
      // المخزن يحمل نصًا سداسيًا فقط (لا PEM ولا شيء آخر)
      expect(store.data['zatca.key.dev-1'], keyToHex(k1));
    });

    test('قيمة تالفة في المخزن تُعامل كأن لا مفتاح', () async {
      final store = MemorySecretStore()..data['zatca.key.d'] = 'not-hex';
      expect(await DeviceKeyVault(store, 'd').active(), isNull);
      expect(() => DeviceKeyVault(store, 'd').promote(), throwsStateError);
    });
  });

  tearDownAll(() {
    // ما أنتجه الكاشير ليتحقق منه الخادم (backend/scripts/zatca-verify.ts)
    File('test/fixtures/dart_signatures.json').writeAsStringSync(jsonEncode({
      'signatures': dartSigs,
      'csrForApi': fixedCsr.csrForApi,
      'devicePublicKeySpkiB64': base64Encode(publicKeySpki(deviceKey)),
      'deviceCsrForApi': deviceCsr.csrForApi,
    }));
  });
}
