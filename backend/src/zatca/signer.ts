import { X509Certificate, createHash, createPrivateKey, createSign } from 'crypto';
import { certificateSignature } from './der';
import { UblDocument, buildCanonicalXml, finalXml, hashXml } from './ubl';

/**
 * التوقيع الرقمي لفاتورة ZATCA (المرحلة الثانية) بصيغة XAdES-BES المضمّنة في UBLExtensions:
 * 1) تجزئة المستند القانوني (بدون أجزاء التوقيع)  → DigestValue الأول
 * 2) توقيع ECDSA (secp256k1) على بايتات التجزئة      → SignatureValue
 * 3) تجزئة الشهادة، والمُصدر، والرقم التسلسلي          → SignedProperties
 * 4) تجزئة SignedProperties بالشكل القانوني الحصري     → DigestValue الثاني
 * 5) رمز QR بالوسوم 1–9
 */

export interface SigningCredentials {
  privateKeyPem: string;
  /** الشهادة: Base64 لـ DER (= فك Base64 مرة واحدة لـ binarySecurityToken) */
  certificateBase64: string;
}

const NS_DS = 'http://www.w3.org/2000/09/xmldsig#';
const NS_XADES = 'http://uri.etsi.org/01903/v1.3.2#';
const SHA256 = 'http://www.w3.org/2001/04/xmlenc#sha256';
const XPATH = 'http://www.w3.org/TR/1999/REC-xpath-19991116';
const C14N11 = 'http://www.w3.org/2006/12/xml-c14n11';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** تنسيق ZATCA للتجزئات المساعدة: Base64 لنص Hex */
export const hexB64 = (data: string) => Buffer.from(createHash('sha256').update(data, 'utf8').digest('hex')).toString('base64');

/** tokenFromApi = binarySecurityToken كما تُرجعه ZATCA */
export const certificateFromToken = (tokenFromApi: string) => Buffer.from(tokenFromApi, 'base64').toString('utf8');

/** الرقم الضريبي المسجّل في الشهادة (حقل UID) */
export function certificateVat(certificateBase64: string): string | null {
  const der = Buffer.from(certificateBase64, 'base64');
  const x509 = new X509Certificate(der);
  const text = `${x509.subjectAltName ?? ''}\n${x509.subject}`;
  const m = /UID=(\d{15})/.exec(text) ?? /(3\d{13}3)/.exec(text) ?? /(3\d{13}3)/.exec(der.toString('latin1'));
  return m ? m[1] : null;
}

export function certificateInfo(certificateBase64: string) {
  const der = Buffer.from(certificateBase64, 'base64');
  const x509 = new X509Certificate(der);
  return {
    x509,
    issuer: x509.issuer.split('\n').reverse().join(', '),
    serial: BigInt('0x' + x509.serialNumber).toString(10),
    publicKeyDer: x509.publicKey.export({ type: 'spki', format: 'der' }),
    signature: certificateSignature(der),
    validTo: new Date(x509.validTo),
  };
}

/**
 * عنصر SignedProperties. [forHash]=true يعطي الشكل القانوني الحصري (Exclusive C14N)
 * الذي تُحسب عليه التجزئة: كل عنصر ds يحمل تعريف النطاق بنفسه.
 */
export function signedProperties(time: string, certHash: string, issuer: string, serial: string, forHash: boolean) {
  const xa = forHash ? ` xmlns:xades="${NS_XADES}"` : '';
  const ds = forHash ? ` xmlns:ds="${NS_DS}"` : '';
  return (
    `<xades:SignedProperties${xa} Id="xadesSignedProperties">` +
    `<xades:SignedSignatureProperties>` +
    `<xades:SigningTime>${time}</xades:SigningTime>` +
    `<xades:SigningCertificate><xades:Cert><xades:CertDigest>` +
    // ZATCA يحسب التجزئة على العنصر بشكل مغلق ذاتيًا (<…/>) — أي اختلاف بايت واحد يُفسد التجزئة
    `<ds:DigestMethod${ds} Algorithm="${SHA256}"/>` +
    `<ds:DigestValue${ds}>${certHash}</ds:DigestValue>` +
    `</xades:CertDigest><xades:IssuerSerial>` +
    `<ds:X509IssuerName${ds}>${esc(issuer)}</ds:X509IssuerName>` +
    `<ds:X509SerialNumber${ds}>${serial}</ds:X509SerialNumber>` +
    `</xades:IssuerSerial></xades:Cert></xades:SigningCertificate>` +
    `</xades:SignedSignatureProperties></xades:SignedProperties>`
  );
}

function tlv(fields: [number, Buffer][]): string {
  const parts: Buffer[] = [];
  for (const [tag, v] of fields) {
    if (v.length > 255) throw new Error(`QR tag ${tag} too long`);
    parts.push(Buffer.from([tag, v.length]), v);
  }
  return Buffer.concat(parts).toString('base64');
}

export interface SignedDocument {
  xml: string; // الملف النهائي الموقّع
  invoiceHash: string; // Base64(SHA-256)
  signatureValue: string;
  qr: string;
}

export function signDocument(d: UblDocument, creds: SigningCredentials, signingTime = new Date()): SignedDocument {
  const invoiceHash = hashXml(buildCanonicalXml(d));
  const key = createPrivateKey(creds.privateKeyPem);
  const signatureValue = createSign('sha256').update(Buffer.from(invoiceHash, 'base64')).sign(key, 'base64');
  const cert = certificateInfo(creds.certificateBase64);
  return assembleSigned(d, invoiceHash, signatureValue, {
    certificateBase64: creds.certificateBase64, issuer: cert.issuer, serial: cert.serial,
    publicKeyDer: Buffer.from(cert.publicKeyDer), signature: cert.signature,
  }, signingTime);
}

/** بيانات الشهادة العامة اللازمة لتجميع المستند الموقّع ورمز QR */
export interface CertParts {
  certificateBase64: string;
  issuer: string;
  serial: string;
  publicKeyDer: Buffer;
  signature: Buffer;
}

/**
 * يجمّع المستند الموقّع من توقيع جاهز: يستعمله الخادم لتوقيع الخادم، ولتجميع ما وقّعه جهاز الكاشير
 * (الجهاز يرسل التوقيع ووقته، والملف الناتج مطابق بايتًا ببايت لما بناه الجهاز — signer.dart).
 */
export function assembleSigned(d: UblDocument, invoiceHash: string, signatureValue: string, cert: CertParts, signingTime: Date): SignedDocument {
  const certHash = hexB64(cert.certificateBase64);
  const time = signingTime.toISOString().slice(0, 19);
  const propsHash = hexB64(signedProperties(time, certHash, cert.issuer, cert.serial, true));

  const transform = (xpath: string) =>
    `<ds:Transform Algorithm="${XPATH}"><ds:XPath>${xpath}</ds:XPath></ds:Transform>`;

  const ublExtensions =
    `<ext:UBLExtensions><ext:UBLExtension>` +
    `<ext:ExtensionURI>urn:oasis:names:specification:ubl:dsig:enveloped:xades</ext:ExtensionURI>` +
    `<ext:ExtensionContent>` +
    `<sig:UBLDocumentSignatures xmlns:sac="urn:oasis:names:specification:ubl:schema:xsd:SignatureAggregateComponents-2"` +
    ` xmlns:sbc="urn:oasis:names:specification:ubl:schema:xsd:SignatureBasicComponents-2"` +
    ` xmlns:sig="urn:oasis:names:specification:ubl:schema:xsd:CommonSignatureComponents-2">` +
    `<sac:SignatureInformation>` +
    `<cbc:ID>urn:oasis:names:specification:ubl:signature:1</cbc:ID>` +
    `<sbc:ReferencedSignatureID>urn:oasis:names:specification:ubl:signature:Invoice</sbc:ReferencedSignatureID>` +
    `<ds:Signature xmlns:ds="${NS_DS}" Id="signature">` +
    `<ds:SignedInfo>` +
    `<ds:CanonicalizationMethod Algorithm="${C14N11}"></ds:CanonicalizationMethod>` +
    `<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256"></ds:SignatureMethod>` +
    `<ds:Reference Id="invoiceSignedData" URI="">` +
    `<ds:Transforms>` +
    transform('not(//ancestor-or-self::ext:UBLExtensions)') +
    transform('not(//ancestor-or-self::cac:Signature)') +
    transform("not(//ancestor-or-self::cac:AdditionalDocumentReference[cbc:ID='QR'])") +
    `<ds:Transform Algorithm="${C14N11}"></ds:Transform>` +
    `</ds:Transforms>` +
    `<ds:DigestMethod Algorithm="${SHA256}"></ds:DigestMethod>` +
    `<ds:DigestValue>${invoiceHash}</ds:DigestValue>` +
    `</ds:Reference>` +
    `<ds:Reference Type="http://www.w3.org/2000/09/xmldsig#SignatureProperties" URI="#xadesSignedProperties">` +
    `<ds:DigestMethod Algorithm="${SHA256}"></ds:DigestMethod>` +
    `<ds:DigestValue>${propsHash}</ds:DigestValue>` +
    `</ds:Reference>` +
    `</ds:SignedInfo>` +
    `<ds:SignatureValue>${signatureValue}</ds:SignatureValue>` +
    `<ds:KeyInfo><ds:X509Data><ds:X509Certificate>${cert.certificateBase64}</ds:X509Certificate></ds:X509Data></ds:KeyInfo>` +
    `<ds:Object><xades:QualifyingProperties xmlns:xades="${NS_XADES}" Target="signature">` +
    signedProperties(time, certHash, cert.issuer, cert.serial, false) +
    `</xades:QualifyingProperties></ds:Object>` +
    `</ds:Signature>` +
    `</sac:SignatureInformation></sig:UBLDocumentSignatures>` +
    `</ext:ExtensionContent></ext:UBLExtension></ext:UBLExtensions>`;

  const amt = (h: number) => (h / 100).toFixed(2);
  const iso = d.issuedAt.toISOString();
  const qr = tlv([
    [1, Buffer.from(d.seller.name, 'utf8')],
    [2, Buffer.from(d.seller.vatNumber, 'utf8')],
    [3, Buffer.from(`${iso.slice(0, 10)}T${iso.slice(11, 19)}`, 'utf8')],
    [4, Buffer.from(amt(d.total), 'utf8')],
    [5, Buffer.from(amt(d.vatAmount), 'utf8')],
    [6, Buffer.from(invoiceHash, 'utf8')],
    [7, Buffer.from(signatureValue, 'utf8')],
    [8, cert.publicKeyDer],
    [9, cert.signature],
  ]);

  return {
    xml: finalXml(buildCanonicalXml(d, { ublExtensions, qr })),
    invoiceHash,
    signatureValue,
    qr,
  };
}

/** الرقم الضريبي المسجّل في الشهادة (UID في SubjectAltName) */
export function certificateVat(certificateBase64: string): string | null {
  try {
    const san = new X509Certificate(Buffer.from(certificateBase64, 'base64')).subjectAltName ?? '';
    return /UID=(\d{15})/.exec(san)?.[1] ?? null;
  } catch {
    return null;
  }
}
