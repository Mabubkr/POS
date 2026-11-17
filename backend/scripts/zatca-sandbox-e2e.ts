/**
 * تجربة حقيقية مع بوابة المطورين لدى الهيئة (SANDBOX — لا تحتاج حساب فاتورة، OTP ثابت 123345)
 * بنفس مسار الربط بمفتاح على الجهاز: CSR من مفتاح «الجهاز» ← شهادة امتثال ← 3 مستندات موقّعة
 * بمفتاح الجهاز لفحص المطابقة ← شهادة إنتاج ← إرسال فاتورة موقّعة على الجهاز (تجميع الخادم).
 * التشغيل: npx ts-node --transpile-only scripts/zatca-sandbox-e2e.ts [OTP]
 */
import { createSign, generateKeyPairSync, randomUUID } from 'crypto';
import { buildCsr, CsrInput } from '../src/zatca/csr';
import { FatooraApi, describe } from '../src/zatca/fatoora-api';
import { assembleSigned, certificateFromToken, certificateInfo } from '../src/zatca/signer';
import { buildCanonicalXml, hashXml, INITIAL_PIH, UblDocument, UblSeller } from '../src/zatca/ubl';

async function main() {
  const otp = process.argv[2] ?? '123345';
  const api = new FatooraApi('SANDBOX');
  const key = generateKeyPairSync('ec', { namedCurve: 'secp256k1' }).privateKey;
  const vat = '399999999900003';
  const input: CsrInput = {
    env: 'SANDBOX', vatNumber: vat, organizationName: 'Zimam Test', organizationUnit: 'Riyadh Branch',
    commonName: 'POS-e2e', serialNumber: `1-POS|2-1.0|3-${randomUUID()}`, invoiceTypes: '0100',
    location: 'Riyadh Olaya', industry: 'Restaurants',
  };
  // AR=1: بيانات بالعربية وبلا سجل تجاري، كما تأتي من منشأة حقيقية
  const ar = process.env.AR === '1';
  const seller: UblSeller = ar
    ? { name: 'شركة قوة كيان التجارية', vatNumber: vat, crNumber: null, street: 'Street', buildingNumber: '1234', district: 'District', city: 'Riyadh', postalCode: '12345' }
    : { name: 'Zimam Test', vatNumber: vat, crNumber: '1010010000', street: 'King Fahd Road', buildingNumber: '1234', district: 'Olaya', city: 'Riyadh', postalCode: '12345' };
  if (ar) Object.assign(input, { organizationName: seller.name, organizationUnit: 'فرع العليا', location: 'الرياض العليا' });
  const step = (ok: boolean, label: string, detail = '') => console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ' — ' + detail : ''}`);

  // «الجهاز» يوقّع التجزئة فقط؛ الخادم يجمّع الملف (assembleSigned) — نفس ما يحدث في الإنتاج
  const deviceSign = (d: UblDocument, certB64: string) => {
    const hash = hashXml(buildCanonicalXml(d));
    const sig = createSign('sha256').update(Buffer.from(hash, 'base64')).sign(key, 'base64');
    const info = certificateInfo(certB64);
    return assembleSigned(d, hash, sig, {
      certificateBase64: certB64, issuer: info.issuer, serial: info.serial,
      publicKeyDer: Buffer.from(info.publicKeyDer), signature: info.signature,
    }, new Date());
  };
  const doc = (type: UblDocument['type'], icv: number, pih: string): UblDocument => ({
    type, number: `E2E-${icv}`, uuid: randomUUID(), issuedAt: new Date(), icv, previousHash: pih, seller,
    lines: ar
      ? [{ name: 'Compliance item', quantity: 1, net: 1000, vat: 150, taxRateBp: 1500 }]
      : [{ name: 'Latte', quantity: 1, net: 1391, vat: 209, taxRateBp: 1500 }, { name: 'Cookie', quantity: 2, net: 957, vat: 143, taxRateBp: 1500 }],
    discountNet: 0, subtotal: ar ? 1000 : 2348, vatAmount: ar ? 150 : 352, total: ar ? 1150 : 2700, paymentMeansCode: ar ? '10' : '48',
    ...(type === 'INVOICE' ? {} : { billingReference: 'E2E-1', creditReason: 'Customer returned the item' }),
  });

  const csr = buildCsr(input, key);
  const { body: cc } = await api.complianceCsid(csr.csrForApi, otp).catch((e) => {
    console.log('FAIL compliance', e.status, JSON.stringify(e.body));
    throw e;
  });
  const ccert = certificateFromToken(cc.binarySecurityToken);
  step(true, 'شهادة الامتثال', `requestID ${cc.requestID}`);
  const creds = { binarySecurityToken: cc.binarySecurityToken, secret: cc.secret };

  let pih = INITIAL_PIH;
  let all = true;
  for (const [i, type] of (['INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE'] as const).entries()) {
    const d = doc(type, i + 1, pih);
    const s = deviceSign(d, ccert);
    pih = s.invoiceHash;
    const { status, body } = await api.complianceInvoice(creds, { invoiceHash: s.invoiceHash, uuid: d.uuid, xml: s.xml });
    const ok = body?.reportingStatus === 'REPORTED';
    all &&= ok;
    const w = (body?.validationResults?.warningMessages ?? []).map((m) => `${m.code}: ${m.message}`);
    step(ok, `فحص المطابقة ${type} (HTTP ${status})`, ok ? (w.length ? `تحذيرات: ${w.join(' | ')}` : '') : describe(body));
  }
  if (!all) process.exit(1);

  const { body: pc } = await api.productionCsid(creds, String(cc.requestID));
  const pcert = certificateFromToken(pc.binarySecurityToken);
  step(true, 'شهادة الإنتاج', `صالحة حتى ${certificateInfo(pcert).validTo.toISOString().slice(0, 10)}`);

  const d = doc('INVOICE', 4, pih);
  const s = deviceSign(d, pcert);
  const { status, body } = await api.report({ binarySecurityToken: pc.binarySecurityToken, secret: pc.secret }, { invoiceHash: s.invoiceHash, uuid: d.uuid, xml: s.xml });
  const ok = body?.reportingStatus === 'REPORTED';
  const w = (body?.validationResults?.warningMessages ?? []).map((m) => `${m.code}: ${m.message}`);
  step(ok, `إرسال فاتورة موقّعة على الجهاز (HTTP ${status})`, ok ? (w.length ? `تحذيرات: ${w.join(' | ')}` : '') : describe(body));
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error('FAIL', (e as Error).message, JSON.stringify((e as { body?: unknown }).body ?? null).slice(0, 1500));
  process.exit(1);
});
