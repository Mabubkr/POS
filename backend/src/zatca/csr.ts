import { KeyObject, createPublicKey, generateKeyPairSync, sign } from 'crypto';
import { bitString, ctx, int, name, octet, oid, printable, seq, set, utf8 } from './der';

/**
 * طلب شهادة (CSR) بمواصفات ZATCA لجهاز واحد (EGS Unit):
 * مفتاح secp256k1، توقيع ecdsa-with-SHA256، وامتدادا certificateTemplateName و subjectAltName.
 */

export type ZatcaEnv = 'SANDBOX' | 'SIMULATION' | 'PRODUCTION';

/** اسم القالب يختلف حسب البيئة */
const TEMPLATE: Record<ZatcaEnv, string> = {
  SANDBOX: 'TSTZATCA-Code-Signing',
  SIMULATION: 'PREZATCA-Code-Signing',
  PRODUCTION: 'ZATCA-Code-Signing',
};

export interface CsrInput {
  env: ZatcaEnv;
  vatNumber: string; // 15 رقمًا
  organizationName: string; // O
  organizationUnit: string; // OU: اسم الفرع
  commonName: string; // CN: اسم فريد للجهاز
  serialNumber: string; // 1-<المنتج>|2-<الإصدار>|3-<معرّف الجهاز>
  invoiceTypes: string; // 4 أرقام: 0100 = مبسّطة فقط، 1100 = ضريبية ومبسّطة
  location: string; // registeredAddress
  industry: string; // businessCategory
}

const OID = {
  country: '2.5.4.6',
  org: '2.5.4.10',
  orgUnit: '2.5.4.11',
  commonName: '2.5.4.3',
  surname: '2.5.4.4', // SN في الاسم البديل
  uid: '0.9.2342.19200300.100.1.1',
  title: '2.5.4.12',
  registeredAddress: '2.5.4.26',
  businessCategory: '2.5.4.15',
  ecPublicKey: '1.2.840.10045.2.1',
  ecdsaSha256: '1.2.840.10045.4.3.2',
  extensionRequest: '1.2.840.113549.1.9.14',
  subjectAltName: '2.5.29.17',
  certificateTemplateName: '1.3.6.1.4.1.311.20.2',
};

export function generateCsr(input: CsrInput) {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'secp256k1' });
  return {
    ...buildCsr(input, privateKey),
    privateKeyPem: privateKey.export({ type: 'sec1', format: 'pem' }).toString(),
  };
}

/** يبني الطلب بمفتاح موجود (الكاشير يبني الطلب نفسه بمفتاحه — csr.dart — ويُطابَق به في الاختبار) */
export function buildCsr(input: CsrInput, privateKey: KeyObject) {
  const spki = createPublicKey(privateKey).export({ type: 'spki', format: 'der' });

  const subject = name([
    [OID.country, printable('SA')],
    [OID.orgUnit, utf8(input.organizationUnit)],
    [OID.org, utf8(input.organizationName)],
    [OID.commonName, utf8(input.commonName)],
  ]);

  const altName = seq(
    // directoryName [4] — وسم صريح لأن Name من نوع CHOICE
    ctx(4, name([
      [OID.surname, utf8(input.serialNumber)],
      [OID.uid, utf8(input.vatNumber)],
      [OID.title, utf8(input.invoiceTypes)],
      [OID.registeredAddress, utf8(input.location)],
      [OID.businessCategory, utf8(input.industry)],
    ])),
  );

  const extensions = seq(
    seq(oid(OID.certificateTemplateName), octet(printable(TEMPLATE[input.env]))),
    seq(oid(OID.subjectAltName), octet(altName)),
  );

  const info = seq(
    int(0),
    subject,
    spki,
    ctx(0, seq(oid(OID.extensionRequest), set(extensions))),
  );

  const signature = sign('sha256', info, privateKey); // DER ECDSA
  const csrDer = seq(info, seq(oid(OID.ecdsaSha256)), bitString(signature));

  const csrPem =
    '-----BEGIN CERTIFICATE REQUEST-----\n' +
    csrDer.toString('base64').match(/.{1,64}/g)!.join('\n') +
    '\n-----END CERTIFICATE REQUEST-----\n';

  return {
    csrPem,
    /** الصيغة التي تطلبها واجهة ZATCA: Base64 لنص PEM كاملًا */
    csrForApi: Buffer.from(csrPem).toString('base64'),
    /** CertificationRequestInfo (الجزء الموقَّع) */
    infoDer: info,
  };
}
