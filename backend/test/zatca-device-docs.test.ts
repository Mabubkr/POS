/**
 * فواتير موقّعة على جهاز الكاشير لحظة البيع (ح1-4): الخادم يتحقق ويجمّع الملف ويرسله كما وقّعه الجهاز.
 * «الجهاز» هنا يوقّع بنفس الدوال التي نُقلت حرفيًا إلى الكاشير، والهيئة خادم محاكاة محلي.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, Server } from 'http';
import { createPublicKey, createSign, generateKeyPairSync, randomUUID, sign } from 'crypto';
import { cleanup, client, Ctx, Fixture, paidOrder, seed, shift, startApp } from './helpers';
import { bitString, ctx, int, name, oid, seq, tlv, utf8 } from '../src/zatca/der';
import { seal } from '../src/zatca/secret-box';
import { signDocument } from '../src/zatca/signer';
import { INITIAL_PIH, UblDocument, UblSeller } from '../src/zatca/ubl';
import { ZatcaService } from '../src/zatca/zatca.service';
import { documentXml } from '../src/zatca/document-xml';

const ca = generateKeyPairSync('ec', { namedCurve: 'secp256k1' }).privateKey;
const utc = (d: Date) => tlv(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
function issue(spki: Buffer) {
  const alg = seq(oid('1.2.840.10045.4.3.2'));
  const now = new Date();
  const tbs = seq(ctx(0, int(2)), tlv(0x02, Buffer.from([0x01, 0x02])), alg, name([['2.5.4.3', utf8('TSZEINVOICE-SubCA-1')]]),
    seq(utc(now), utc(new Date(now.getTime() + 365 * 86400_000))), name([['2.5.4.3', utf8('POS')]]), spki);
  return seq(tbs, alg, bitString(sign('sha256', tbs, ca))).toString('base64');
}

const reported: { uuid: string; xml: string }[] = [];
function mockZatca(): Promise<Server> {
  const srv = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url === '/invoices/reporting/single') {
        reported.push({ uuid: body.uuid, xml: Buffer.from(body.invoice, 'base64').toString('utf8') });
        res.end(JSON.stringify({ reportingStatus: 'REPORTED', validationResults: { status: 'PASS', warningMessages: [], errorMessages: [] } }));
        return;
      }
      res.end('{}');
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}

describe('فواتير موقّعة على جهاز الكاشير', () => {
  let c: Ctx;
  let f: Fixture;
  let mock: Server;
  let call: ReturnType<typeof client>;
  let H: Record<string, string>;
  let zatca: ZatcaService;
  const key = generateKeyPairSync('ec', { namedCurve: 'secp256k1' }).privateKey;
  let certB64: string;
  let seller: UblSeller;
  let shiftRow: ReturnType<typeof shift>;
  let chain = { icv: 0, pih: INITIAL_PIH };

  /** ما يفعله الكاشير: يبني المستند من الطلب ويوقّعه ويطبع QR */
  function deviceSign(order: ReturnType<typeof paidOrder>, type: 'INVOICE' | 'CREDIT_NOTE', extra: Partial<UblDocument> = {}) {
    const ubl: UblDocument = {
      type, number: `T-${order.orderNumber}${type === 'CREDIT_NOTE' ? '-C' : ''}`, uuid: randomUUID(),
      issuedAt: new Date(order.paidAt), icv: chain.icv + 1, previousHash: chain.pih, seller,
      lines: order.items.map((i) => ({ name: i.nameSnapshot, quantity: i.quantity, net: i.lineTotal, vat: i.unitPrice * i.quantity - i.lineTotal, taxRateBp: i.taxRateBp })),
      discountNet: order.discount, subtotal: order.subtotal, vatAmount: order.vatAmount, total: order.total, paymentMeansCode: '10',
      ...(type === 'CREDIT_NOTE' ? { billingReference: `T-${order.orderNumber}`, creditReason: 'إلغاء' } : {}),
      ...extra,
    };
    const at = new Date(Date.now() - (Date.now() % 1000));
    const s = signDocument(ubl, { privateKeyPem: key.export({ type: 'sec1', format: 'pem' }).toString(), certificateBase64: certB64 }, at);
    chain = { icv: ubl.icv, pih: s.invoiceHash };
    return {
      signed: s,
      doc: { type, ubl: { ...ubl, issuedAt: ubl.issuedAt.toISOString() }, hash: s.invoiceHash, signature: s.signatureValue, signingTime: at.toISOString(), qr: s.qr },
    };
  }

  before(async () => {
    mock = await mockZatca();
    process.env.ZATCA_BASE_URL = `http://127.0.0.1:${(mock.address() as { port: number }).port}`;
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    H = f.deviceHeaders;
    zatca = c.app.get(ZatcaService);
    const pub = createPublicKey(key).export({ type: 'spki', format: 'der' });
    certB64 = issue(pub);
    await c.prisma.company.update({ where: { id: f.companyId }, data: { zatcaMode: 'DIRECT', zatcaEnv: 'SIMULATION' } });
    await c.prisma.branch.update({ where: { id: f.branchId }, data: { street: 'طريق الملك فهد', buildingNumber: '1234', district: 'العليا', city: 'الرياض', postalCode: '12345' } });
    // الجهاز مربوط بمفتاحه (كما بعد ح1-3)
    await c.prisma.device.update({
      where: { id: f.deviceId },
      data: {
        zatcaStatus: 'ACTIVE', zatcaEnv: 'SIMULATION', zatcaKeyOnDevice: true, zatcaDeviceKey: pub.toString('base64'),
        zatcaToken: Buffer.from(certB64).toString('base64'), zatcaSecret: seal('production-secret'), zatcaCsidExpires: new Date(Date.now() + 86400_000 * 300),
      },
    });
    shiftRow = shift(f);
    const r = await call('POST', '/sync/push', { shifts: [shiftRow], orders: [] }, H);
    assert.equal(r.s, 200, JSON.stringify(r.j));
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
    mock.close();
    delete process.env.ZATCA_BASE_URL;
  });

  it('المنيو يحمل مفتاح الجهاز المسجّل وبيانات البائع للفاتورة', async () => {
    const m = await call('GET', '/sync/menu', undefined, H);
    assert.equal(m.s, 200);
    const z = m.j.store.zatca;
    assert.ok(z, 'store.zatca');
    assert.equal(z.deviceKey, (await c.prisma.device.findUniqueOrThrow({ where: { id: f.deviceId } })).zatcaDeviceKey);
    assert.equal(z.seller.vatNumber, '300000000000003');
    assert.equal(z.seller.city, 'الرياض');
    assert.deepEqual(z.backlog, []);
    seller = z.seller;
  });

  let first: ReturnType<typeof paidOrder>;
  let firstDoc: ReturnType<typeof deviceSign>;

  it('فاتورة موقّعة على الجهاز: يتحقق منها الخادم ويحفظ الملف كما وقّعه الجهاز بايتًا ببايت', async () => {
    first = paidOrder(f, shiftRow.id, { gross: 2300 });
    firstDoc = deviceSign(first, 'INVOICE');
    const r = await call('POST', '/sync/push', { shifts: [], orders: [{ ...first, zatca: [firstDoc.doc] }] }, H);
    assert.equal(r.j.orders[0].result, 'accepted', JSON.stringify(r.j));
    const doc = await c.prisma.zatcaDocument.findUniqueOrThrow({ where: { orderId_type: { orderId: first.id, type: 'INVOICE' } } });
    assert.equal(doc.status, 'PENDING', doc.lastError ?? '');
    assert.equal(doc.signedOnDevice, true);
    // ح5: الملف لا يُخزَّن — يُعاد بناؤه من بيانات الجهاز وتوقيعه وشهادته، مطابقًا بايتًا ببايت
    assert.equal(doc.xml, null);
    assert.equal(doc.signature, firstDoc.doc.signature);
    assert.ok(doc.certificateId);
    assert.equal(await documentXml(c.prisma, doc), firstDoc.signed.xml);
    assert.equal(doc.qrCode, firstDoc.signed.qr);
    const order = await c.prisma.order.findUniqueOrThrow({ where: { id: first.id } });
    assert.ok(order.postedAt, 'عولج الطلب');
    assert.equal(order.zatcaDeviceDocs, null, 'النسخة المؤقتة على الطلب تُمسح بعد حفظ المستند');
    assert.equal(doc.icv, 1);
    const dev = await c.prisma.device.findUniqueOrThrow({ where: { id: f.deviceId } });
    assert.equal(dev.invoiceCounter, 1);
    assert.equal(dev.lastInvoiceHash, firstDoc.doc.hash);
  });

  it('الإرسال للهيئة: يُرسل الملف الموقّع على الجهاز كما هو', async () => {
    const doc = await c.prisma.zatcaDocument.findUniqueOrThrow({ where: { orderId_type: { orderId: first.id, type: 'INVOICE' } } });
    await zatca.submit(doc);
    const after = await c.prisma.zatcaDocument.findUniqueOrThrow({ where: { id: doc.id } });
    assert.equal(after.status, 'REPORTED', after.lastError ?? JSON.stringify(after.response));
    const sent = reported.find((x) => x.uuid === doc.id);
    assert.equal(sent?.xml, firstDoc.signed.xml);
    // ح5: المقبول يُحفظ معه الحالة والتحذيرات فقط، لا رد الهيئة كاملًا
    assert.equal((after.response as Record<string, unknown>).raw, undefined);
  });

  it('إلغاء الطلب: إشعار دائن موقّع على الجهاز', async () => {
    const credit = deviceSign(first, 'CREDIT_NOTE');
    const voided = { ...first, status: 'VOIDED', voidReason: 'إلغاء', voidedAt: new Date().toISOString(), voidedById: f.ownerId, zatca: [firstDoc.doc, credit.doc] };
    const r = await call('POST', '/sync/push', { shifts: [], orders: [voided] }, H);
    assert.equal(r.j.orders[0].result, 'accepted', JSON.stringify(r.j));
    const cn = await c.prisma.zatcaDocument.findUniqueOrThrow({ where: { orderId_type: { orderId: first.id, type: 'CREDIT_NOTE' } } });
    assert.equal(cn.status, 'PENDING', cn.lastError ?? '');
    assert.equal(cn.previousHash, firstDoc.doc.hash, 'السلسلة متصلة');
    assert.equal(cn.icv, 2);
  });

  it('مستند لا تطابق بياناته الطلب أو توقيعه يُحفظ «فشل» بسببه ولا يُرسل، والطلب يُقبل', async () => {
    const o = paidOrder(f, shiftRow.id, { gross: 1150 });
    const d = deviceSign(o, 'INVOICE');
    const tampered = { ...d.doc, ubl: { ...d.doc.ubl, total: 999, vatAmount: 130 } };
    const r = await call('POST', '/sync/push', { shifts: [], orders: [{ ...o, zatca: [tampered] }] }, H);
    assert.equal(r.j.orders[0].result, 'accepted');
    const doc = await c.prisma.zatcaDocument.findUniqueOrThrow({ where: { orderId_type: { orderId: o.id, type: 'INVOICE' } } });
    assert.equal(doc.status, 'FAILED');
    assert.match(doc.lastError ?? '', /تجزئة المستند/);
    assert.match(doc.lastError ?? '', /مبالغ المستند/);
  });

  it('طلب من جهاز مربوط بمفتاحه بلا مستند: الخادم لا يصدر له (العدّاد ملك الجهاز)', async () => {
    const o = paidOrder(f, shiftRow.id);
    await call('POST', '/sync/push', { shifts: [], orders: [o] }, H);
    const n = await c.prisma.zatcaDocument.count({ where: { orderId: o.id } });
    assert.equal(n, 0);
    // المراجعة: لا يمر صامتًا — تنبيه «فاتورة لم تُرسل للهيئة» في سلامة الطلبات، مرة واحدة
    let flags = 0;
    for (let i = 0; i < 40 && !flags; i++) {
      flags = await c.prisma.orderFlag.count({ where: { orderId: o.id, kind: 'ZATCA_UNSIGNED' } });
      if (!flags) await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(flags, 1);
    await zatca.processOrder(o.id);
    assert.equal(await c.prisma.orderFlag.count({ where: { orderId: o.id, kind: 'ZATCA_UNSIGNED' } }), 1);
  });

  it('حالة الربط تحمل الشهادة والسلسلة لجهاز مربوط بمفتاحه (ليكمل ربطًا ضاع رده)', async () => {
    const r = await call('GET', '/sync/zatca/status', undefined, H);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.equal(r.j.keyOnDevice, true);
    assert.equal(r.j.certificate.certificateBase64, certB64);
    assert.equal(typeof r.j.chain.icv, 'number');
    assert.ok(r.j.chain.pih);
  });

  it('مستند صدر عند الخادم قبل الربط: يصل الجهاز مع المنيو، فيوقّع تجزئته، ويُرسل', async () => {
    await c.prisma.device.update({ where: { id: f.deviceId }, data: { zatcaKeyOnDevice: false } });
    const o = paidOrder(f, shiftRow.id);
    await call('POST', '/sync/push', { shifts: [], orders: [o] }, H);
    await c.prisma.device.update({ where: { id: f.deviceId }, data: { zatcaKeyOnDevice: true } });
    const doc = await c.prisma.zatcaDocument.findUniqueOrThrow({ where: { orderId_type: { orderId: o.id, type: 'INVOICE' } } });
    assert.equal(doc.signedOnDevice, false);

    // قبل توقيع الجهاز: لا يُرسل (ينتظر دون احتساب محاولة)
    await zatca.submit(doc);
    const waiting = await c.prisma.zatcaDocument.findUniqueOrThrow({ where: { id: doc.id } });
    assert.equal(waiting.status, 'PENDING');
    assert.equal(waiting.attempts, 0);
    assert.match(waiting.lastError ?? '', /بانتظار توقيع الجهاز/);

    const m = await call('GET', '/sync/menu', undefined, H);
    assert.deepEqual(m.j.store.zatca.backlog.map((b: { id: string }) => b.id), [doc.id]);
    const signature = createSign('sha256').update(Buffer.from(doc.hash, 'base64')).sign(key, 'base64');
    // توقيع مزوّر لا يُقبل
    const forged = createSign('sha256').update(Buffer.from(doc.hash, 'base64')).sign(generateKeyPairSync('ec', { namedCurve: 'secp256k1' }).privateKey, 'base64');
    await call('POST', '/sync/push', { shifts: [], orders: [], zatcaSignatures: [{ id: doc.id, signature: forged, signingTime: new Date().toISOString() }] }, H);
    assert.equal((await c.prisma.zatcaDocument.findUniqueOrThrow({ where: { id: doc.id } })).signedOnDevice, false);

    await call('POST', '/sync/push', { shifts: [], orders: [], zatcaSignatures: [{ id: doc.id, signature, signingTime: new Date().toISOString() }] }, H);
    const signed = await c.prisma.zatcaDocument.findUniqueOrThrow({ where: { id: doc.id } });
    assert.equal(signed.signedOnDevice, true);
    assert.ok(signed.xml?.includes(`<ds:SignatureValue>${signature}</ds:SignatureValue>`));
    await zatca.submit(signed);
    assert.equal((await c.prisma.zatcaDocument.findUniqueOrThrow({ where: { id: doc.id } })).status, 'REPORTED');
    const m2 = await call('GET', '/sync/menu', undefined, H);
    assert.deepEqual(m2.j.store.zatca.backlog, []);
  });

  it('ح5: إعادة إرسال طلب وصل لا تكرر المستند، والشهادة تُخزَّن مرة واحدة', async () => {
    // السلسلة تكمل من آخر ما سجّله الخادم (صدر مستند عند الخادم في الاختبار السابق)
    const dev = await c.prisma.device.findUniqueOrThrow({ where: { id: f.deviceId } });
    chain = { icv: dev.invoiceCounter, pih: dev.lastInvoiceHash ?? INITIAL_PIH };
    const o2 = paidOrder(f, shiftRow.id, { gross: 1150 });
    const d2 = deviceSign(o2, 'INVOICE');
    const push = () => call('POST', '/sync/push', { shifts: [], orders: [{ ...o2, zatca: [d2.doc] }] }, H);
    assert.equal((await push()).j.orders[0].result, 'accepted');
    assert.equal((await push()).j.orders[0].result, 'duplicate');
    assert.equal(await c.prisma.zatcaDocument.count({ where: { orderId: o2.id } }), 1);
    const certs = await c.prisma.zatcaCertificate.findMany({ where: { deviceId: f.deviceId } });
    assert.equal(certs.length, 1);
    const doc2 = await c.prisma.zatcaDocument.findUniqueOrThrow({ where: { orderId_type: { orderId: o2.id, type: 'INVOICE' } } });
    assert.equal(doc2.certificateId, certs[0].id);
    assert.equal(await documentXml(c.prisma, doc2), d2.signed.xml);
  });

  it('ح5: بيانات معدّلة بعد الحفظ تُكشف عند إعادة البناء ولا يُرسل ملف لا يطابق تجزئته', async () => {
    const o = paidOrder(f, shiftRow.id, { gross: 2300 });
    const d = deviceSign(o, 'INVOICE');
    await call('POST', '/sync/push', { shifts: [], orders: [{ ...o, zatca: [d.doc] }] }, H);
    const doc = await c.prisma.zatcaDocument.findUniqueOrThrow({ where: { orderId_type: { orderId: o.id, type: 'INVOICE' } } });
    const ubl = doc.deviceUbl as Record<string, unknown>;
    const bad = await c.prisma.zatcaDocument.update({ where: { id: doc.id }, data: { deviceUbl: { ...ubl, total: 1 } } });
    await assert.rejects(documentXml(c.prisma, bad), /التجزئة لا تطابق/);
    const before = reported.length;
    await zatca.submit(bad);
    assert.equal(reported.length, before, 'لم يُرسل شيء للهيئة');
    const after = await c.prisma.zatcaDocument.findUniqueOrThrow({ where: { id: doc.id } });
    assert.equal(after.status, 'PENDING');
    assert.match(after.lastError ?? '', /التجزئة لا تطابق/);
    await c.prisma.zatcaDocument.update({ where: { id: doc.id }, data: { deviceUbl: ubl as never } });
  });

});
