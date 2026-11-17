// توقيع فاتورة ZATCA على جهاز الكاشير (المرحلة الثانية) — نقل لـ backend/src/zatca/signer.ts.
// المتطلب 1.2 في معايير الأمان: الكاشير يُنشئ الفاتورة مع QR يتضمن التوقيع الرقمي لحظة البيع.
import 'dart:convert';
import 'dart:typed_data';

import 'package:crypto/crypto.dart' as c;
import 'package:pointycastle/export.dart';

import 'der.dart';
import 'ubl.dart';

const _nsDs = 'http://www.w3.org/2000/09/xmldsig#';
const _nsXades = 'http://uri.etsi.org/01903/v1.3.2#';
const _sha256 = 'http://www.w3.org/2001/04/xmlenc#sha256';
const _xpath = 'http://www.w3.org/TR/1999/REC-xpath-19991116';
const _c14n11 = 'http://www.w3.org/2006/12/xml-c14n11';

/// تنسيق ZATCA للتجزئات المساعدة: Base64 لنص Hex
String sha256Hex(String data) => c.sha256.convert(utf8.encode(data)).toString();
String _hexB64(String data) => base64Encode(utf8.encode(sha256Hex(data)));

/// بيانات الشهادة (عامة) — يستخرجها الخادم مرة واحدة ويرسلها للجهاز مع الشهادة،
/// والمفتاح الخاص لا يغادر الجهاز أبدًا.
class DeviceCertificate {
  final String certificateBase64;
  final String issuer;
  final String serial; // عشري
  final Uint8List publicKeyDer; // SPKI
  final Uint8List certSignature;
  /// انتهاء الشهادة (إن عُرف)
  final DateTime? validTo;
  const DeviceCertificate({
    required this.certificateBase64,
    required this.issuer,
    required this.serial,
    required this.publicKeyDer,
    required this.certSignature,
    this.validTo,
  });

  /// بالصيغة التي يعيدها الخادم (certificatePayload في device-onboarding.ts)
  factory DeviceCertificate.fromJson(Map<String, dynamic> j) => DeviceCertificate(
        certificateBase64: j['certificateBase64'] as String,
        issuer: j['issuer'] as String,
        serial: j['serial'] as String,
        publicKeyDer: base64Decode(j['publicKeyDer'] as String),
        certSignature: base64Decode(j['certSignature'] as String),
        validTo: j['validTo'] == null ? null : DateTime.tryParse(j['validTo'] as String),
      );

  Map<String, dynamic> toJson() => {
        'certificateBase64': certificateBase64,
        'issuer': issuer,
        'serial': serial,
        'publicKeyDer': base64Encode(publicKeyDer),
        'certSignature': base64Encode(certSignature),
        if (validTo != null) 'validTo': validTo!.toUtc().toIso8601String(),
      };
}

class SignedDocument {
  final String xml;
  final String invoiceHash;
  final String signatureValue;
  final String qr;
  const SignedDocument(this.xml, this.invoiceHash, this.signatureValue, this.qr);
}

final _curve = ECDomainParameters('secp256k1');

/// توقيع ECDSA-SHA256 (secp256k1) بصيغة DER ثم Base64 — حتمي (RFC 6979) فلا يحتاج مصدر عشوائية
String ecdsaSign(BigInt privateKey, List<int> message) => base64Encode(ecdsaSignDer(privateKey, message));

/// نفس التوقيع بصيغة DER خام (لطلب الشهادة)
Uint8List ecdsaSignDer(BigInt privateKey, List<int> message) {
  final signer = ECDSASigner(SHA256Digest(), HMac(SHA256Digest(), 64))
    ..init(true, PrivateKeyParameter<ECPrivateKey>(ECPrivateKey(privateKey, _curve)));
  final sig = signer.generateSignature(Uint8List.fromList(message)) as ECSignature;
  // صيغة low-S (BIP-62): بعض المدققين يرفضون s > n/2
  final n = _curve.n;
  final s = sig.s > (n >> 1) ? n - sig.s : sig.s;
  return derSeq([derBigInt(sig.r), derBigInt(s)]);
}

String signedProperties(String time, String certHash, String issuer, String serial, bool forHash) {
  final xa = forHash ? ' xmlns:xades="$_nsXades"' : '';
  final ds = forHash ? ' xmlns:ds="$_nsDs"' : '';
  return '<xades:SignedProperties$xa Id="xadesSignedProperties">'
      '<xades:SignedSignatureProperties>'
      '<xades:SigningTime>$time</xades:SigningTime>'
      '<xades:SigningCertificate><xades:Cert><xades:CertDigest>'
      '<ds:DigestMethod$ds Algorithm="$_sha256"/>'
      '<ds:DigestValue$ds>$certHash</ds:DigestValue>'
      '</xades:CertDigest><xades:IssuerSerial>'
      '<ds:X509IssuerName$ds>${xmlEsc(issuer)}</ds:X509IssuerName>'
      '<ds:X509SerialNumber$ds>$serial</ds:X509SerialNumber>'
      '</xades:IssuerSerial></xades:Cert></xades:SigningCertificate>'
      '</xades:SignedSignatureProperties></xades:SignedProperties>';
}

/// رمز QR بترميز TLV ثم Base64 (القسم 4 من المعايير: الوسوم 1–9)
String tlvQr(List<(int, List<int>)> fields) {
  final out = <int>[];
  for (final (tag, v) in fields) {
    if (v.length > 255) throw StateError('QR tag $tag too long');
    out
      ..add(tag)
      ..add(v.length)
      ..addAll(v);
  }
  return base64Encode(out);
}

SignedDocument signDocument(UblDocument d, BigInt privateKey, DeviceCertificate cert, {DateTime? signingTime}) {
  final canonical = buildCanonicalXml(d);
  final invoiceHash = hashXml(canonical);
  // مثل createSign('sha256').update(hashBytes): التوقيع على SHA-256 لبايتات التجزئة
  final signatureValue = ecdsaSign(privateKey, base64Decode(invoiceHash));

  final certHash = _hexB64(cert.certificateBase64);
  final time = isoSeconds(signingTime ?? DateTime.now());
  final propsHash = _hexB64(signedProperties(time, certHash, cert.issuer, cert.serial, true));

  String transform(String xpath) => '<ds:Transform Algorithm="$_xpath"><ds:XPath>$xpath</ds:XPath></ds:Transform>';

  final ublExtensions = '<ext:UBLExtensions><ext:UBLExtension>'
      '<ext:ExtensionURI>urn:oasis:names:specification:ubl:dsig:enveloped:xades</ext:ExtensionURI>'
      '<ext:ExtensionContent>'
      '<sig:UBLDocumentSignatures xmlns:sac="urn:oasis:names:specification:ubl:schema:xsd:SignatureAggregateComponents-2"'
      ' xmlns:sbc="urn:oasis:names:specification:ubl:schema:xsd:SignatureBasicComponents-2"'
      ' xmlns:sig="urn:oasis:names:specification:ubl:schema:xsd:CommonSignatureComponents-2">'
      '<sac:SignatureInformation>'
      '<cbc:ID>urn:oasis:names:specification:ubl:signature:1</cbc:ID>'
      '<sbc:ReferencedSignatureID>urn:oasis:names:specification:ubl:signature:Invoice</sbc:ReferencedSignatureID>'
      '<ds:Signature xmlns:ds="$_nsDs" Id="signature">'
      '<ds:SignedInfo>'
      '<ds:CanonicalizationMethod Algorithm="$_c14n11"></ds:CanonicalizationMethod>'
      '<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256"></ds:SignatureMethod>'
      '<ds:Reference Id="invoiceSignedData" URI="">'
      '<ds:Transforms>'
      '${transform('not(//ancestor-or-self::ext:UBLExtensions)')}'
      '${transform('not(//ancestor-or-self::cac:Signature)')}'
      '${transform("not(//ancestor-or-self::cac:AdditionalDocumentReference[cbc:ID='QR'])")}'
      '<ds:Transform Algorithm="$_c14n11"></ds:Transform>'
      '</ds:Transforms>'
      '<ds:DigestMethod Algorithm="$_sha256"></ds:DigestMethod>'
      '<ds:DigestValue>$invoiceHash</ds:DigestValue>'
      '</ds:Reference>'
      '<ds:Reference Type="http://www.w3.org/2000/09/xmldsig#SignatureProperties" URI="#xadesSignedProperties">'
      '<ds:DigestMethod Algorithm="$_sha256"></ds:DigestMethod>'
      '<ds:DigestValue>$propsHash</ds:DigestValue>'
      '</ds:Reference>'
      '</ds:SignedInfo>'
      '<ds:SignatureValue>$signatureValue</ds:SignatureValue>'
      '<ds:KeyInfo><ds:X509Data><ds:X509Certificate>${cert.certificateBase64}</ds:X509Certificate></ds:X509Data></ds:KeyInfo>'
      '<ds:Object><xades:QualifyingProperties xmlns:xades="$_nsXades" Target="signature">'
      '${signedProperties(time, certHash, cert.issuer, cert.serial, false)}'
      '</xades:QualifyingProperties></ds:Object>'
      '</ds:Signature>'
      '</sac:SignatureInformation></sig:UBLDocumentSignatures>'
      '</ext:ExtensionContent></ext:UBLExtension></ext:UBLExtensions>';

  final iso = isoSeconds(d.issuedAt);
  final qr = tlvQr([
    (1, utf8.encode(d.seller.name)),
    (2, utf8.encode(d.seller.vatNumber)),
    (3, utf8.encode(iso)),
    (4, utf8.encode(amt(d.total))),
    (5, utf8.encode(amt(d.vatAmount))),
    (6, utf8.encode(invoiceHash)),
    (7, utf8.encode(signatureValue)),
    (8, cert.publicKeyDer),
    (9, cert.certSignature),
  ]);

  return SignedDocument(finalXml(buildCanonicalXml(d, SignatureParts(ublExtensions, qr))), invoiceHash, signatureValue, qr);
}
