// مفتاح الجهاز وطلب الشهادة (CSR) — نقل لـ backend/src/zatca/csr.ts.
// معايير الأمان: المفتاح الخاص يُولَّد على الجهاز ولا يغادره؛ الخادم يستلم الطلب (CSR) فقط.
import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:pointycastle/export.dart';

import 'der.dart';
import 'signer.dart';

final _curve = ECDomainParameters('secp256k1');

/// اسم قالب الشهادة يختلف حسب بيئة الهيئة
const _template = {
  'SANDBOX': 'TSTZATCA-Code-Signing',
  'SIMULATION': 'PREZATCA-Code-Signing',
  'PRODUCTION': 'ZATCA-Code-Signing',
};

const _oidCountry = '2.5.4.6';
const _oidOrg = '2.5.4.10';
const _oidOrgUnit = '2.5.4.11';
const _oidCommonName = '2.5.4.3';
const _oidSurname = '2.5.4.4';
const _oidUid = '0.9.2342.19200300.100.1.1';
const _oidTitle = '2.5.4.12';
const _oidRegisteredAddress = '2.5.4.26';
const _oidBusinessCategory = '2.5.4.15';
const _oidEcPublicKey = '1.2.840.10045.2.1';
const _oidSecp256k1 = '1.3.132.0.10';
const _oidEcdsaSha256 = '1.2.840.10045.4.3.2';
const _oidExtensionRequest = '1.2.840.113549.1.9.14';
const _oidSubjectAltName = '2.5.29.17';
const _oidCertificateTemplateName = '1.3.6.1.4.1.311.20.2';

/// بيانات الطلب — يرسلها الخادم للجهاز (الرقم الضريبي واسم المنشأة والفرع…)
class CsrInput {
  final String env; // SANDBOX | SIMULATION | PRODUCTION
  final String vatNumber;
  final String organizationName;
  final String organizationUnit;
  final String commonName;
  final String serialNumber;
  final String invoiceTypes;
  final String location;
  final String industry;
  const CsrInput({
    required this.env,
    required this.vatNumber,
    required this.organizationName,
    required this.organizationUnit,
    required this.commonName,
    required this.serialNumber,
    required this.invoiceTypes,
    required this.location,
    required this.industry,
  });

  factory CsrInput.fromJson(Map<String, dynamic> j) => CsrInput(
        env: j['env'],
        vatNumber: j['vatNumber'],
        organizationName: j['organizationName'],
        organizationUnit: j['organizationUnit'],
        commonName: j['commonName'],
        serialNumber: j['serialNumber'],
        invoiceTypes: j['invoiceTypes'],
        location: j['location'],
        industry: j['industry'],
      );
}

class CsrResult {
  final String csrPem;
  /// الصيغة التي تطلبها واجهة الهيئة: Base64 لنص PEM كاملًا
  final String csrForApi;
  /// CertificationRequestInfo (الجزء الموقَّع)
  final Uint8List infoDer;
  const CsrResult(this.csrPem, this.csrForApi, this.infoDer);
}

SecureRandom _random() {
  final seed = Random.secure();
  return FortunaRandom()..seed(KeyParameter(Uint8List.fromList(List.generate(32, (_) => seed.nextInt(256)))));
}

/// مفتاح secp256k1 جديد (الرقم السري d)
BigInt generateDeviceKey() {
  final gen = ECKeyGenerator()..init(ParametersWithRandom(ECKeyGeneratorParameters(_curve), _random()));
  return (gen.generateKeyPair().privateKey as ECPrivateKey).d!;
}

/// النقطة العامة غير المضغوطة (04 ‖ X ‖ Y)
Uint8List publicPointOf(BigInt d) => (_curve.G * d)!.getEncoded(false);

/// المفتاح العام بصيغة SubjectPublicKeyInfo (DER)
Uint8List publicKeySpki(BigInt d) => derSeq([
      derSeq([derOid(_oidEcPublicKey), derOid(_oidSecp256k1)]),
      derBitString(publicPointOf(d)),
    ]);

String keyToHex(BigInt d) => d.toRadixString(16).padLeft(64, '0');
BigInt keyFromHex(String h) => BigInt.parse(h, radix: 16);

CsrResult buildCsr(CsrInput input, BigInt privateKey) {
  final template = _template[input.env];
  if (template == null) throw ArgumentError('بيئة غير معروفة: ${input.env}');

  final subject = derName([
    (_oidCountry, derPrintable('SA')),
    (_oidOrgUnit, derUtf8(input.organizationUnit)),
    (_oidOrg, derUtf8(input.organizationName)),
    (_oidCommonName, derUtf8(input.commonName)),
  ]);

  final altName = derSeq([
    // directoryName [4] — وسم صريح لأن Name من نوع CHOICE
    derCtx(4, derName([
      (_oidSurname, derUtf8(input.serialNumber)),
      (_oidUid, derUtf8(input.vatNumber)),
      (_oidTitle, derUtf8(input.invoiceTypes)),
      (_oidRegisteredAddress, derUtf8(input.location)),
      (_oidBusinessCategory, derUtf8(input.industry)),
    ])),
  ]);

  final extensions = derSeq([
    derSeq([derOid(_oidCertificateTemplateName), derOctet(derPrintable(template))]),
    derSeq([derOid(_oidSubjectAltName), derOctet(altName)]),
  ]);

  final info = derSeq([
    derSmallInt(0),
    subject,
    publicKeySpki(privateKey),
    derCtx(0, derSeq([derOid(_oidExtensionRequest), derSet([extensions])])),
  ]);

  final csrDer = derSeq([info, derSeq([derOid(_oidEcdsaSha256)]), derBitString(ecdsaSignDer(privateKey, info))]);
  final b64 = base64Encode(csrDer);
  final lines = [for (var i = 0; i < b64.length; i += 64) b64.substring(i, min(i + 64, b64.length))];
  final pem = '-----BEGIN CERTIFICATE REQUEST-----\n${lines.join('\n')}\n-----END CERTIFICATE REQUEST-----\n';
  return CsrResult(pem, base64Encode(utf8.encode(pem)), info);
}
