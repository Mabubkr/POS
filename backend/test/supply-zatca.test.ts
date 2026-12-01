/**
 * فواتير التوريد لشركات الامتياز ضريبية قياسية تُصدَّق من هيئة الزكاة قبل خروج البضاعة.
 * منصة «فاتورة» هنا خادم محاكاة محلي (ZATCA_BASE_URL) يتحكم الاختبار في ردّه: ينجح أو يرفض أو ينقطع.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, Server } from 'http';
import { generateKeyPairSync, randomUUID, sign } from 'crypto';
import { cleanup, client, bearer, Ctx, Fixture, seed, startApp } from './helpers';
import { hashToken } from '../src/auth/device-auth.guard';
import { parseCsr } from '../src/zatca/csr';
import { bitString, ctx, int, name, oid, seq, tlv, utf8 } from '../src/zatca/der';

// ───── منصة فاتورة (محاكاة) ─────
const ca = generateKeyPairSync('ec', { namedCurve: 'secp256k1' }).privateKey;
const utc = (d: Date) => tlv(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
function issue(spki: Buffer, serial: number) {
  const alg = seq(oid('1.2.840.10045.4.3.2'));
  const now = new Date();
  const tbs = seq(
    ctx(0, int(2)), tlv(0x02, Buffer.from([0x01, serial & 0xff])), alg,
    name([['2.5.4.3', utf8('TSZEINVOICE-SubCA-1')]]),
    seq(utc(now), utc(new Date(now.getTime() + 365 * 86400_000))),
    name([['2.5.4.3', utf8('POS')]]), spki,
  );
  return seq(tbs, alg, bitString(sign('sha256', tbs, ca))).toString('base64');
}
const token = (certB64: string) => Buffer.from(certB64).toString('base64');

type Mode = 'ok' | 'reject' | 'down';
let mode: Mode = 'ok';
const cleared: { header?: string; xml: string }[] = [];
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
        if (req.headers.otp !== '123456') return reply(400, { errors: [{ message: 'Invalid OTP' }] });
        lastSpki = parseCsr(body.csr).spki;
        return reply(200, { requestID: 8001, binarySecurityToken: token(issue(lastSpki, 1)), secret: 'compliance-secret' });
      }
      if (req.url === '/compliance/invoices') {
        const xml = Buffer.from(body.invoice, 'base64').toString('utf8');
        const ok = xml.includes('name="0100000"') && xml.includes('<cac:Delivery>');
        return reply(ok ? 200 : 400, { reportingStatus: ok ? 'REPORTED' : 'NOT_REPORTED', validationResults: { status: ok ? 'PASS' : 'ERROR', warningMessages: [], errorMessages: ok ? [] : [{ code: 'X', message: 'not standard' }] } });
      }
      if (req.url === '/production/csids') return reply(200, { requestID: 8002, binarySecurityToken: token(issue(lastSpki!, 2)), secret: 'production-secret' });
      if (req.url === '/invoices/clearance/single') {
        const xml = Buffer.from(body.invoice, 'base64').toString('utf8');
        cleared.push({ header: String(req.headers['clearance-status']), xml });
        if (mode === 'down') return reply(503, { message: 'service unavailable' });
        if (mode === 'reject') return reply(400, { clearanceStatus: 'NOT_CLEARED', validationResults: { status: 'ERROR', errorMessages: [{ code: 'BR-KSA-99', message: 'مرفوض من المحاكاة' }] } });
        const stamped = xml.replace('</Invoice>', '<!--ZATCA-STAMP--></Invoice>');
        return reply(200, { clearanceStatus: 'CLEARED', clearedInvoice: Buffer.from(stamped).toString('base64'), validationResults: { status: 'PASS', warningMessages: [], errorMessages: [] } });
      }
      reply(404, { message: 'not found' });
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}

describe('تصديق فواتير التوريد (امتياز) من الهيئة', () => {
  let c: Ctx;
  let f: Fixture;
  let mock: Server;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let cups: string, warehouse: string, franchiseBranch: string, franchisee: string;
  let franchiseDevice: Record<string, string>;

  /** طلب امتياز معتمد جاهز للصرف */
  const approved = async (qty = '10') => {
    const r = await call('POST', '/sync/supply/requests', { userId: f.ownerId, lines: [{ itemId: cups, quantity: qty }] }, franchiseDevice);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal((await call('POST', `/admin/supply/requests/${r.j.id}/review`, {}, O)).s, 201);
    assert.equal((await call('POST', `/admin/supply/requests/${r.j.id}/approve`, {}, O)).s, 201);
    return r.j.id as string;
  };
  const issueReq = (id: string) => call('POST', `/admin/supply/requests/${id}/issue`, { handedTo: 'سائق' }, O);
  const stock = async () => Number((await c.prisma.stockLevel.findUnique({ where: { itemId_branchId: { itemId: cups, branchId: warehouse } } }))?.quantity ?? 0);

  before(async () => {
    mock = await mockZatca();
    process.env.ZATCA_BASE_URL = `http://127.0.0.1:${(mock.address() as { port: number }).port}`;
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    warehouse = f.branch2Id;
    await c.prisma.branch.update({ where: { id: warehouse }, data: { locationType: 'WAREHOUSE', name: 'المستودع الرئيسي' } });
    await c.prisma.company.update({ where: { id: f.companyId }, data: { zatcaMode: 'DIRECT', zatcaEnv: 'SIMULATION', vatNumber: '300000000000003', crNumber: '1010123456' } });
    const it = await call('POST', '/admin/inventory/items', { name: `أكواب ${f.tag}`, type: 'RAW', baseUnit: 'حبة', storageUnit: 'كرتون', storageFactor: '50', franchisePolicy: 'MANDATORY' }, O);
    assert.equal(it.s, 201, JSON.stringify(it.j));
    cups = it.j.id;
    const doc = await call('POST', '/admin/inventory/documents', { type: 'OPENING', branchId: warehouse, date: new Date().toISOString(), lines: [{ itemId: cups, quantity: '500', unitCost: '20' }] }, O);
    assert.equal((await call('POST', `/admin/inventory/documents/${doc.j.id}/post`, {}, O)).s, 201);
    const fr = await c.prisma.franchisee.create({ data: { companyId: f.companyId, code: `FR${f.tag}`.slice(0, 20), name: 'شركة امتياز', vatNumber: '311111111100003' } });
    franchisee = fr.id;
    const b3 = await c.prisma.branch.create({ data: { companyId: f.companyId, name: 'فرع امتياز', ownership: 'FRANCHISE', franchiseeId: fr.id, supplySourceId: warehouse, deliveryMode: 'PICKUP' } });
    franchiseBranch = b3.id;
    await c.prisma.userBranch.create({ data: { userId: f.ownerId, branchId: b3.id } });
    const tk = randomUUID();
    const d = await c.prisma.device.create({ data: { branchId: b3.id, type: 'CASHIER', name: 'كاشير الامتياز', apiTokenHash: hashToken(tk) } });
    franchiseDevice = { 'x-device-id': d.id, authorization: `Bearer ${tk}` };
    const day = new Date().toISOString().slice(0, 10);
    assert.equal((await call('POST', '/admin/supply/price-lists', { name: 'عامة', validFrom: day, prices: [{ itemId: cups, unitPrice: '30' }] }, O)).s, 201);
  });
  after(async () => {
    await c.prisma.supplyZatcaDoc.deleteMany({ where: { companyId: f.companyId } });
    await c.prisma.supplyEgs.deleteMany({ where: { companyId: f.companyId } });
    await cleanup(c.prisma, f);
    await c.close();
    mock.close();
    delete process.env.ZATCA_BASE_URL;
  });

  it('وحدة التوريد غير مفعّلة: يُمنع الصرف ولا تتحرك البضاعة', async () => {
    const id = await approved();
    const before = await stock();
    const r = await issueReq(id);
    assert.equal(r.s, 400, JSON.stringify(r.j));
    assert.match(r.j.message, /غير مفعّلة/);
    const req = await c.prisma.supplyRequest.findUniqueOrThrow({ where: { id } });
    assert.deepEqual([req.status, req.invoiceNumber], ['APPROVED', null]);
    assert.equal(await stock(), before);
  });

  it('ربط الوحدة بالهيئة (مفتاح + شهادة امتثال + مطابقة قياسية + إنتاج)', async () => {
    assert.equal((await call('POST', '/admin/zatca/supply-unit/onboard', { otp: '12' }, O)).s, 400);
    const noWh = await call('POST', '/admin/zatca/supply-unit/onboard', { otp: '123456' }, O);
    assert.equal(noWh.s, 201, JSON.stringify(noWh.j));
    assert.equal(noWh.j.status, 'ACTIVE', JSON.stringify(noWh.j));
    const st = await call('GET', '/admin/zatca/supply-unit', undefined, O);
    assert.deepEqual([st.j.status, st.j.enforced, st.j.icv], ['ACTIVE', true, 0]);
    assert.equal(JSON.stringify(st.j).includes('secret'), false, 'لا أسرار في الرد');
  });

  it('عنوان الامتياز أو المستودع ناقص: يُمنع الصرف برسالة واضحة', async () => {
    const id = await approved();
    const r = await issueReq(id);
    assert.equal(r.s, 400, JSON.stringify(r.j));
    assert.match(r.j.message, /العنوان الوطني/);
    assert.equal(cleared.length, 0, 'لم يُرسل شيء للهيئة');
    assert.equal((await c.prisma.supplyRequest.findUniqueOrThrow({ where: { id } })).status, 'APPROVED');

    await c.prisma.branch.update({ where: { id: warehouse }, data: { street: 'طريق الملك فهد', buildingNumber: '1234', district: 'العليا', city: 'الرياض', postalCode: '12211' } });
    await c.prisma.franchisee.update({ where: { id: franchisee }, data: { street: 'شارع التحلية', buildingNumber: '4321', district: 'السليمانية', city: 'جدة', postalCode: '21412' } });
  });

  let first: string;
  it('الصرف الناجح يصدّق الفاتورة القياسية ويحفظ النسخة المختومة', async () => {
    first = await approved('10');
    const r = await issueReq(first);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.match(r.j.invoiceNumber, /^SI-/);
    assert.equal(cleared.length, 1);
    assert.equal(cleared[0].header, '1', 'تصديق لا إبلاغ');
    const xml = cleared[0].xml;
    assert.match(xml, /<cbc:InvoiceTypeCode name="0100000">388</);
    assert.match(xml, /<cbc:ActualDeliveryDate>\d{4}-\d{2}-\d{2}</);
    assert.match(xml, /<cbc:CompanyID>311111111100003</, 'الرقم الضريبي للمشتري');
    assert.match(xml, /<cbc:StreetName>شارع التحلية</);
    assert.match(xml, /<cbc:ID>SI-/);

    const doc = await c.prisma.supplyZatcaDoc.findFirstOrThrow({ where: { requestId: first, creditNoteId: null } });
    assert.deepEqual([doc.type, doc.status, doc.icv, doc.number], ['INVOICE', 'CLEARED', 1, r.j.invoiceNumber]);
    assert.ok(doc.xml.includes('<!--ZATCA-STAMP-->'), 'يُحفظ ما ختمته الهيئة');
    assert.equal((await c.prisma.supplyEgs.findUniqueOrThrow({ where: { companyId: f.companyId } })).icv, 1);

    const list = await call('GET', `/admin/zatca/supply-documents?requestId=${first}`, undefined, O);
    assert.deepEqual(list.j.map((d: { type: string }) => d.type), ['INVOICE']);
    const dl = await fetch(`${c.base}/admin/zatca/supply-documents/${doc.id}/xml`, { headers: O });
    assert.equal(dl.status, 200);
    assert.ok((await dl.text()).includes('<!--ZATCA-STAMP-->'));
  });

  it('انقطاع الهيئة: يُمنع الصرف كله، ولا يُستهلك رقم فاتورة ولا ICV، ثم ينجح عند العودة', async () => {
    const id = await approved('10');
    const before = await stock();
    mode = 'down';
    const r = await issueReq(id);
    assert.equal(r.s, 503, JSON.stringify(r.j));
    assert.match(r.j.message, /لم يُنفَّذ الإصدار/);
    const req = await c.prisma.supplyRequest.findUniqueOrThrow({ where: { id } });
    assert.deepEqual([req.status, req.invoiceNumber], ['APPROVED', null]);
    assert.equal(await stock(), before, 'البضاعة لم تخرج');
    assert.equal((await c.prisma.supplyEgs.findUniqueOrThrow({ where: { companyId: f.companyId } })).icv, 1, 'ICV لم يتقدم');
    assert.equal(await c.prisma.supplyZatcaDoc.count({ where: { requestId: id } }), 0);

    mode = 'ok';
    const ok = await issueReq(id);
    assert.equal(ok.s, 201, JSON.stringify(ok.j));
    const a = Number(ok.j.invoiceNumber.split('-').pop());
    const prev = await c.prisma.supplyRequest.findUniqueOrThrow({ where: { id: first } });
    assert.equal(a, Number(prev.invoiceNumber!.split('-').pop()) + 1, 'ترقيم متصل بلا فجوة');
    const d1 = await c.prisma.supplyZatcaDoc.findFirstOrThrow({ where: { requestId: first, creditNoteId: null } });
    const d2 = await c.prisma.supplyZatcaDoc.findFirstOrThrow({ where: { requestId: id, creditNoteId: null } });
    assert.equal(d2.icv, 2);
    assert.ok(cleared.at(-1)!.xml.includes(d1.hash), 'PIH = تجزئة المستند السابق');
  });

  it('رفض الهيئة للمستند: يُمنع الصرف برسالة الرفض', async () => {
    const id = await approved('10');
    mode = 'reject';
    const r = await issueReq(id);
    mode = 'ok';
    assert.equal(r.s, 400, JSON.stringify(r.j));
    assert.match(r.j.message, /BR-KSA-99/);
    assert.equal((await c.prisma.supplyRequest.findUniqueOrThrow({ where: { id } })).status, 'APPROVED');
  });

  it('الإشعار الدائن يُصدَّق ويشير للفاتورة الأصلية، وانقطاع الهيئة يمنع ترحيله', async () => {
    const req = await call('GET', `/admin/supply/requests/${first}`, undefined, O);
    const line = req.j.lines[0].id;
    const n = await call('POST', `/admin/supply/requests/${first}/credit-notes`, { reason: 'خصم اتفاق', lines: [{ lineId: line, amount: 50 }] }, O);
    assert.equal(n.s, 201, JSON.stringify(n.j));
    assert.equal(n.j.status, 'PENDING');

    mode = 'down';
    const bad = await call('POST', `/admin/supply/credit-notes/${n.j.id}/decide`, { approve: true }, O);
    mode = 'ok';
    assert.equal(bad.s, 503, JSON.stringify(bad.j));
    assert.equal((await c.prisma.supplyCreditNote.findUniqueOrThrow({ where: { id: n.j.id } })).status, 'PENDING', 'لم يُرحَّل');
    assert.equal(await c.prisma.supplyZatcaDoc.count({ where: { creditNoteId: n.j.id } }), 0);

    const ok = await call('POST', `/admin/supply/credit-notes/${n.j.id}/decide`, { approve: true }, O);
    assert.equal(ok.s, 201, JSON.stringify(ok.j));
    const inv = (await c.prisma.supplyRequest.findUniqueOrThrow({ where: { id: first } })).invoiceNumber!;
    const xml = cleared.at(-1)!.xml;
    assert.match(xml, /<cbc:InvoiceTypeCode name="0100000">381</);
    assert.ok(xml.includes(`<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>${inv}</cbc:ID>`), 'مرجع الفاتورة الأصلية');
    const doc = await c.prisma.supplyZatcaDoc.findFirstOrThrow({ where: { creditNoteId: n.j.id } });
    assert.deepEqual([doc.type, doc.status], ['CREDIT_NOTE', 'CLEARED']);
  });

  it('خارج الربط المباشر (محاكاة): الصرف يعمل بدون تصديق كما كان', async () => {
    await c.prisma.company.update({ where: { id: f.companyId }, data: { zatcaMode: 'SIMULATION' } });
    const id = await approved('10');
    const n = cleared.length;
    const r = await issueReq(id);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal(cleared.length, n);
    assert.equal(await c.prisma.supplyZatcaDoc.count({ where: { requestId: id } }), 0);
    void franchiseBranch;
  });
});
