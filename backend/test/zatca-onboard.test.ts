/**
 * ربط الجهاز بالهيئة والمفتاح على جهاز الكاشير (ح1-3): الخادم يمرّر طلب الجهاز ولا يرى مفتاحه.
 * منصة «فاتورة» هنا خادم محاكاة محلي (ZATCA_BASE_URL) يُصدر شهادات حقيقية الصيغة لمفتاح الطلب.
 * «الجهاز» في الاختبار يبني الطلب ويوقّع بنفس الدوال التي نُقلت حرفيًا إلى الكاشير.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, Server } from 'http';
import { KeyObject, generateKeyPairSync, randomUUID, sign } from 'crypto';
import { cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { hashPin } from '../src/auth/crypto';
import { buildCsr, CsrInput, parseCsr } from '../src/zatca/csr';
import { bitString, ctx, int, name, oid, seq, tlv, utf8 } from '../src/zatca/der';
import { signDocument } from '../src/zatca/signer';
import { INITIAL_PIH, UblDocument, UblSeller, buildCanonicalXml, hashXml } from '../src/zatca/ubl';

// ───── منصة فاتورة (محاكاة) ─────
const ca = generateKeyPairSync('ec', { namedCurve: 'secp256k1' }).privateKey;
const ECDSA_SHA256 = '1.2.840.10045.4.3.2';
const utc = (d: Date) => tlv(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));

/** شهادة X.509 للمفتاح العام (SPKI) موقّعة من «الهيئة» */
function issue(spki: Buffer, serial: number) {
  const alg = seq(oid(ECDSA_SHA256));
  const now = new Date();
  const tbs = seq(
    ctx(0, int(2)),
    tlv(0x02, Buffer.from([0x01, serial & 0xff])),
    alg,
    name([['2.5.4.3', utf8('TSZEINVOICE-SubCA-1')]]),
    seq(utc(now), utc(new Date(now.getTime() + 365 * 86400_000))),
    name([['2.5.4.3', utf8('POS')]]),
    spki,
  );
  return seq(tbs, alg, bitString(sign('sha256', tbs, ca))).toString('base64');
}
const token = (certB64: string) => Buffer.from(certB64).toString('base64');

interface Seen { otp?: string; submitted: string[] }
const seen: Seen = { submitted: [] };
let lastSpki: Buffer | null = null;

function mockZatca(): Promise<Server> {
  const srv = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      const reply = (status: number, j: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(j));
      };
      if (req.url === '/compliance') {
        seen.otp = String(req.headers.otp);
        if (req.headers.otp !== '123456') return reply(400, { errors: [{ message: 'Invalid OTP' }] });
        lastSpki = parseCsr(body.csr).spki;
        return reply(200, { requestID: 7001, binarySecurityToken: token(issue(lastSpki, 1)), secret: 'compliance-secret' });
      }
      if (req.url === '/compliance/invoices') {
        const xml = Buffer.from(body.invoice, 'base64').toString('utf8');
        seen.submitted.push(xml);
        const ok = xml.includes(body.invoiceHash) && xml.includes('<ds:SignatureValue>');
        return reply(ok ? 200 : 400, { reportingStatus: ok ? 'REPORTED' : 'NOT_REPORTED', validationResults: { status: ok ? 'PASS' : 'ERROR', warningMessages: [], errorMessages: ok ? [] : [{ code: 'X', message: 'bad' }] } });
      }
      if (req.url === '/production/csids') {
        return reply(200, { requestID: 7002, binarySecurityToken: token(issue(lastSpki!, 2)), secret: 'production-secret' });
      }
      reply(404, { message: 'not found' });
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}

// ───── «جهاز الكاشير» ─────
interface Cert { certificateBase64: string; publicKeyDer: string; issuer: string; serial: string; certSignature: string; validTo: string }

function samples(seller: UblSeller, key: KeyObject, cert: Cert) {
  const privateKeyPem = key.export({ type: 'sec1', format: 'pem' }).toString();
  let pih = INITIAL_PIH;
  return (['INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE'] as const).map((type, i) => {
    const d: UblDocument = {
      type, number: `CMP-${i + 1}`, uuid: randomUUID(), issuedAt: new Date(), icv: i + 1, previousHash: pih, seller,
      lines: [{ name: 'Compliance item', quantity: 1, net: 1000, vat: 150, taxRateBp: 1500 }],
      discountNet: 0, subtotal: 1000, vatAmount: 150, total: 1150, paymentMeansCode: '10',
      billingReference: type === 'INVOICE' ? undefined : 'CMP-1', creditReason: type === 'INVOICE' ? undefined : 'Compliance check',
    };
    const s = signDocument(d, { privateKeyPem, certificateBase64: cert.certificateBase64 });
    pih = hashXml(buildCanonicalXml(d));
    return { type, uuid: d.uuid, invoiceHash: s.invoiceHash, xml: s.xml };
  });
}

describe('ربط الجهاز بالهيئة بمفتاح على الجهاز', () => {
  let c: Ctx;
  let f: Fixture;
  let mock: Server;
  let call: ReturnType<typeof client>;
  let H: Record<string, string>;
  const pin = '4321';
  let auth: { userId: string; pin: string };
  const key = generateKeyPairSync('ec', { namedCurve: 'secp256k1' }).privateKey;

  before(async () => {
    mock = await mockZatca();
    process.env.ZATCA_BASE_URL = `http://127.0.0.1:${(mock.address() as { port: number }).port}`;
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    H = f.deviceHeaders;
    auth = { userId: f.ownerId, pin };
    await c.prisma.user.update({ where: { id: f.ownerId }, data: { pinHash: hashPin(pin) } });
    await c.prisma.company.update({ where: { id: f.companyId }, data: { zatcaMode: 'DIRECT', zatcaEnv: 'SIMULATION' } });
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
    mock.close();
    delete process.env.ZATCA_BASE_URL;
  });

  let start: { env: string; csr: CsrInput; seller: UblSeller };
  let cert: Cert;

  it('البداية: رمز خاطئ يُرفض، والصحيح يعطي بيانات طلب الشهادة', async () => {
    const bad = await call('POST', '/sync/zatca/onboard/start', { ...auth, pin: '0000' }, H);
    assert.equal(bad.s, 401);
    const r = await call('POST', '/sync/zatca/onboard/start', auth, H);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    start = r.j;
    assert.equal(start.env, 'SIMULATION');
    assert.equal(start.csr.vatNumber, '300000000000003');
    assert.equal(start.csr.serialNumber, `1-POS|2-1.0|3-${f.deviceId}`);
    assert.ok(start.seller.name);
  });

  it('طلب ببيانات غير بيانات الجهاز (رقم ضريبي آخر) يُرفض قبل الوصول للهيئة', async () => {
    const forged = buildCsr({ ...start.csr, vatNumber: '311111111111113' }, key);
    seen.otp = undefined;
    const r = await call('POST', '/sync/zatca/onboard/csr', { ...auth, otp: '123456', csr: forged.csrForApi }, H);
    assert.equal(r.s, 400);
    assert.match(r.j.message, /لا تطابق بيانات الجهاز/);
    assert.equal(seen.otp, undefined, 'لم يُرسل شيء للهيئة');
  });

  it('طلب تالف أو توقيعه لا يطابق مفتاحه يُرفض', async () => {
    const good = buildCsr(start.csr, key);
    const der = Buffer.from(good.csrPem.replace(/-----[^-]+-----|\s/g, ''), 'base64');
    der[der.length - 1] ^= 0x01; // آخر بايت في التوقيع
    const pem = `-----BEGIN CERTIFICATE REQUEST-----\n${der.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE REQUEST-----\n`;
    seen.otp = undefined;
    const r = await call('POST', '/sync/zatca/onboard/csr', { ...auth, otp: '123456', csr: Buffer.from(pem).toString('base64') }, H);
    assert.equal(r.s, 400);
    assert.match(r.j.message, /توقيع طلب الشهادة غير صحيح/);
    const junk = await call('POST', '/sync/zatca/onboard/csr', { ...auth, otp: '123456', csr: Buffer.from('hello').toString('base64') }, H);
    assert.equal(junk.s, 400);
    assert.equal(seen.otp, undefined, 'لم يُرسل شيء للهيئة');
  });

  it('OTP خاطئ: يفشل الربط برسالة الهيئة', async () => {
    const r = await call('POST', '/sync/zatca/onboard/csr', { ...auth, otp: '999999', csr: buildCsr(start.csr, key).csrForApi }, H);
    assert.equal(r.s, 200);
    assert.equal(r.j.status, 'FAILED');
    assert.match(r.j.error, /Invalid OTP/);
    const dev = await c.prisma.device.findUniqueOrThrow({ where: { id: f.deviceId } });
    assert.equal(dev.zatcaStatus, 'FAILED');
    assert.equal(dev.zatcaPendingKey, null);
  });

  it('طلب الجهاز يُمرَّر للهيئة وتعود شهادة الامتثال لمفتاح الجهاز', async () => {
    const csr = buildCsr(start.csr, key);
    const r = await call('POST', '/sync/zatca/onboard/csr', { ...auth, otp: '123456', csr: csr.csrForApi }, H);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.equal(r.j.status, 'COMPLIANCE', JSON.stringify(r.j));
    cert = r.j.certificate;
    const spki = parseCsr(csr.csrForApi).spki.toString('base64');
    assert.equal(cert.publicKeyDer, spki);
    assert.ok(cert.issuer.includes('TSZEINVOICE-SubCA-1'));
    assert.ok(cert.certSignature.length > 80);
    const dev = await c.prisma.device.findUniqueOrThrow({ where: { id: f.deviceId } });
    assert.equal(dev.zatcaStatus, 'COMPLIANCE');
    assert.equal(dev.zatcaPendingKey, spki);
    assert.equal(dev.zatcaPrivateKey, null, 'الخادم لا يحمل مفتاحًا');
  });

  it('مستندات موقّعة بمفتاح غير مفتاح الطلب تُرفض', async () => {
    const other = generateKeyPairSync('ec', { namedCurve: 'secp256k1' }).privateKey;
    seen.submitted = [];
    const r = await call('POST', '/sync/zatca/onboard/finish', { ...auth, samples: samples(start.seller, other, cert) }, H);
    assert.equal(r.s, 400);
    assert.match(r.j.message, /لا يطابق مفتاح الجهاز/);
    assert.equal(seen.submitted.length, 0);
  });

  it('المستندات الموقّعة على الجهاز تجتاز المطابقة، وتصدر شهادة الإنتاج', async () => {
    const r = await call('POST', '/sync/zatca/onboard/finish', { ...auth, samples: samples(start.seller, key, cert) }, H);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.equal(r.j.status, 'ACTIVE', JSON.stringify(r.j));
    assert.equal(seen.submitted.length, 3);
    assert.equal(r.j.certificate.publicKeyDer, cert.publicKeyDer);
    const dev = await c.prisma.device.findUniqueOrThrow({ where: { id: f.deviceId } });
    assert.equal(dev.zatcaStatus, 'ACTIVE');
    assert.equal(dev.zatcaKeyOnDevice, true);
    assert.equal(dev.zatcaDeviceKey, cert.publicKeyDer);
    assert.equal(dev.zatcaPendingKey, null);
    assert.equal(dev.zatcaPrivateKey, null);
    assert.ok(dev.zatcaToken && dev.zatcaCsidExpires);

    const st = await call('GET', '/sync/zatca/status', undefined, H);
    assert.equal(st.j.status, 'ACTIVE');
    assert.equal(st.j.keyOnDevice, true);
    assert.equal(st.j.deviceKey, cert.publicKeyDer);

    const audit = await c.prisma.auditLog.findFirst({ where: { companyId: f.companyId, action: 'zatca.onboard' }, orderBy: { createdAt: 'desc' } });
    assert.ok(audit, 'سُجّل في سجل التدقيق');
  });

  it('إعادة ربط فاشلة لا تُسقط ربط الجهاز الحالي', async () => {
    const other = generateKeyPairSync('ec', { namedCurve: 'secp256k1' }).privateKey;
    const r = await call('POST', '/sync/zatca/onboard/csr', { ...auth, otp: '999999', csr: buildCsr(start.csr, other).csrForApi }, H);
    assert.equal(r.j.status, 'FAILED');
    const dev = await c.prisma.device.findUniqueOrThrow({ where: { id: f.deviceId } });
    assert.equal(dev.zatcaStatus, 'ACTIVE');
    assert.equal(dev.zatcaDeviceKey, cert.publicKeyDer);
    // وإنهاء بلا طلب جارٍ يُرفض
    const fin = await call('POST', '/sync/zatca/onboard/finish', { ...auth, samples: samples(start.seller, key, cert) }, H);
    assert.equal(fin.s, 400);
  });

  it('الربط الجماعي: كل جهاز برمزه، والفاشل لا يوقف الباقي، والمكرر والغريب يُرفضان', async () => {
    const mk = async (name: string) => (await c.prisma.device.create({ data: { branchId: f.branchId, type: 'CASHIER', name, apiTokenHash: 'x'.repeat(64) } })).id;
    const d1 = await mk('كاشير جماعي 1');
    const d2 = await mk('كاشير جماعي 2');
    const O = { authorization: `Bearer ${f.ownerToken}` };
    const dup = await call('POST', '/admin/zatca/devices/onboard-bulk', { items: [{ deviceId: d1, otp: '123456' }, { deviceId: d2, otp: '123456' }] }, O);
    assert.equal(dup.s, 400, 'رمز مكرر');
    const r = await call('POST', '/admin/zatca/devices/onboard-bulk', {
      items: [{ deviceId: d1, otp: '123456' }, { deviceId: d2, otp: '999999' }, { deviceId: randomUUID(), otp: '111111' }],
    }, O);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.deepEqual(r.j.map((x: { deviceId: string; ok: boolean }) => x.ok), [true, false, false]);
    assert.equal(r.j[0].deviceId, d1);
    assert.match(r.j[2].error, /غير موجود/);
    const dev = await c.prisma.device.findUniqueOrThrow({ where: { id: d1 } });
    assert.equal(dev.zatcaStatus, 'ACTIVE');
  });
});
