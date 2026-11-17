/**
 * يولّد ملف المطابقة لاختبار التوقيع في الكاشير (cashier_app/test/fixtures/zatca_golden.json):
 * الشكل القانوني والتجزئة كما يُنتجها الخادم، وتوقيعًا من الخادم يتحقق منه الكاشير،
 * ومفتاحًا يوقّع به الكاشير فيتحقق الخادم من توقيعه (scripts/zatca-verify.ts).
 * التشغيل: npx ts-node scripts/zatca-fixture.ts
 */
import { createSign, generateKeyPairSync } from 'crypto';
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { UblDocument, buildCanonicalXml, hashXml, INITIAL_PIH } from '../src/zatca/ubl';
import { hexB64, signedProperties } from '../src/zatca/signer';
import { CsrInput, buildCsr } from '../src/zatca/csr';

const seller = {
  name: 'شركة كيان للقهوة & شركاه <تجريبي>', vatNumber: '300000000000003', crNumber: '10-1234567',
  street: 'طريق الملك فهد', buildingNumber: '1234', district: 'العليا', city: 'الرياض', postalCode: '12345',
};
const docs: (UblDocument & { label: string })[] = [
  {
    label: 'فاتورة بخصم وسطرين',
    type: 'INVOICE', number: 'RYD012-02-0000153', uuid: '6f3c2b1a-0d4e-4f5a-9b8c-7d6e5f4a3b2c',
    issuedAt: new Date('2026-11-17T06:05:09.000Z'), icv: 153, previousHash: INITIAL_PIH, seller,
    lines: [
      { name: 'لاتيه صغير', quantity: 2, net: 2783, vat: 417, taxRateBp: 1500 },
      { name: 'كوكيز', quantity: 1, net: 870, vat: 130, taxRateBp: 1500 },
    ],
    discountNet: 365, subtotal: 3288, vatAmount: 493, total: 3781, paymentMeansCode: '10',
  },
  {
    label: 'إشعار دائن بنسبتين',
    type: 'CREDIT_NOTE', number: 'RYD012-02-0000154', uuid: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
    issuedAt: new Date('2026-11-17T23:59:59.000Z'), icv: 154, previousHash: 'cHJldmlvdXNoYXNoZXhhbXBsZQ==', seller: { ...seller, crNumber: null, street: null },
    lines: [
      { name: 'ماء', quantity: 3, net: 300, vat: 0, taxRateBp: 0 },
      { name: 'قهوة اليوم', quantity: 1, net: 1000, vat: 150, taxRateBp: 1500 },
    ],
    discountNet: 0, subtotal: 1300, vatAmount: 150, total: 1450, paymentMeansCode: '48',
    billingReference: 'RYD012-02-0000153', creditReason: 'إرجاع',
  },
];

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'secp256k1' });
const jwk = privateKey.export({ format: 'jwk' }) as { d: string; x: string; y: string };
const b64u = (s: string) => Buffer.from(s, 'base64url').toString('hex');

// طلب الشهادة: الكاشير يبني CertificationRequestInfo نفسه بايتًا ببايت بنفس المفتاح
const csrInput: CsrInput = {
  env: 'SIMULATION', vatNumber: '300000000000003', organizationName: 'شركة كيان للقهوة', organizationUnit: 'فرع العليا 12',
  commonName: 'POS-1a2b3c4d', serialNumber: '1-POS|2-1.0|3-1a2b3c4d-0000-4000-8000-000000000001', invoiceTypes: '0100',
  location: 'الرياض العليا طريق الملك فهد', industry: 'Restaurants',
};

const out = {
  csr: { input: csrInput, infoB64: buildCsr(csrInput, privateKey).infoDer.toString('base64') },
  privateKeyHex: b64u(jwk.d),
  publicKeyHex: '04' + b64u(jwk.x) + b64u(jwk.y),
  publicKeySpkiB64: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  docs: docs.map((d) => {
    const canonical = buildCanonicalXml(d);
    const hash = hashXml(canonical);
    return {
      label: d.label,
      input: { ...d, issuedAt: d.issuedAt.toISOString() },
      canonical,
      hash,
      // توقيع الخادم على التجزئة (يتحقق منه الكاشير)
      serverSignature: createSign('sha256').update(Buffer.from(hash, 'base64')).sign(privateKey, 'base64'),
    };
  }),
  signedProps: {
    time: '2026-11-17T06:05:10', certHash: hexB64('Q0VSVElGSUNBVEU='), issuer: 'CN=TSZEINVOICE-SubCA-1, DC=extgazt, DC=gov, DC=local', serial: '379112742831380471835263969587287663520528387',
    hash: hexB64(signedProperties('2026-11-17T06:05:10', hexB64('Q0VSVElGSUNBVEU='), 'CN=TSZEINVOICE-SubCA-1, DC=extgazt, DC=gov, DC=local', '379112742831380471835263969587287663520528387', true)),
  },
};
const dir = join(__dirname, '..', '..', 'cashier_app', 'test', 'fixtures');
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'zatca_golden.json'), JSON.stringify(out, null, 2));
console.log('wrote', join(dir, 'zatca_golden.json'));
