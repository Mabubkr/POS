/**
 * المشتريات النقدية من الفرع (بقالة من الدرج) والإشعار الدائن على فواتير توريد الامتياز.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { bearer, cleanup, client, Ctx, Fixture, seed, shift, startApp } from './helpers';
import { hashToken } from '../src/auth/device-auth.guard';

describe('المشتريات النقدية والإشعار الدائن', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let mint: string, cups: string;
  let shiftId: string;
  let warehouse: string, franchiseBranch: string, franchisee: string;
  let franchiseDevice: Record<string, string>;

  const level = async (itemId: string, branchId: string) => {
    const l = await c.prisma.stockLevel.findUnique({ where: { itemId_branchId: { itemId, branchId } } });
    return { qty: Number(l?.quantity ?? 0), value: Math.round(Number(l?.value ?? 0)) };
  };
  const account = async (refId: string, acc: string) => {
    const ls = await c.prisma.journalLine.findMany({ where: { account: acc, entry: { refId } } });
    return ls.reduce((s, l) => s + Number(l.debit) - Number(l.credit), 0);
  };
  const flow = async (patch: Record<string, unknown>) => {
    const cur = await call('GET', '/admin/supply/flow', undefined, O);
    const r = await call('PUT', '/admin/supply/flow', { ...cur.j, ...patch }, O);
    assert.equal(r.s, 200, JSON.stringify(r.j));
  };
  /** شراء نقدي من درج الكاشير يُزامن كحركة نقد */
  const buy = async (amount: number, lines: { itemId: string; quantity: string; total: number }[], vendorName = 'بقالة الحي') => {
    const id = randomUUID();
    const r = await call('POST', '/sync/push', {
      shifts: [], orders: [],
      cashMovements: [{ id, shiftId, userId: f.ownerId, type: 'OUT', reason: 'PETTY_PURCHASE', amount, createdAt: new Date().toISOString(), purchase: { vendorName, lines } }],
    }, f.deviceHeaders);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.equal(r.j.cashMovements[0].result, 'accepted', JSON.stringify(r.j.cashMovements));
    return (await c.prisma.pettyPurchase.findUniqueOrThrow({ where: { id } }));
  };

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    const mk = async (name: string, extra: Record<string, unknown> = {}) => {
      const r = await call('POST', '/admin/inventory/items', { name: `${name} ${f.tag}`, type: 'RAW', baseUnit: 'جم', ...extra }, O);
      assert.equal(r.s, 201, JSON.stringify(r.j));
      return r.j.id as string;
    };
    mint = await mk('نعناع', { shelfLifeDays: 3 });
    cups = await mk('أكواب', { baseUnit: 'حبة', storageUnit: 'كرتون', storageFactor: '50' });
    const s = shift(f);
    shiftId = s.id;
    const p = await call('POST', '/sync/push', { shifts: [s], orders: [] }, f.deviceHeaders);
    assert.equal(p.s, 200, JSON.stringify(p.j));

    // مستودع وفرع امتياز بلا مراجعة ولا اعتماد (لتسريع الاختبار)
    warehouse = f.branch2Id;
    await c.prisma.branch.update({ where: { id: warehouse }, data: { locationType: 'WAREHOUSE' } });
    const doc = await call('POST', '/admin/inventory/documents', {
      type: 'OPENING', branchId: warehouse, date: new Date().toISOString(), lines: [{ itemId: cups, quantity: '2000', unitCost: '20' }],
    }, O);
    assert.equal((await call('POST', `/admin/inventory/documents/${doc.j.id}/post`, {}, O)).s, 201);
    const fr = await c.prisma.franchisee.create({ data: { companyId: f.companyId, code: `FR${f.tag}`.slice(0, 20), name: 'شركة امتياز' } });
    franchisee = fr.id;
    const b3 = await c.prisma.branch.create({
      data: { companyId: f.companyId, name: 'فرع امتياز', ownership: 'FRANCHISE', franchiseeId: fr.id, supplySourceId: warehouse, deliveryMode: 'PICKUP' },
    });
    franchiseBranch = b3.id;
    await c.prisma.userBranch.create({ data: { userId: f.ownerId, branchId: b3.id } });
    const token = randomUUID();
    const d = await c.prisma.device.create({ data: { branchId: b3.id, type: 'CASHIER', name: 'كاشير الامتياز', apiTokenHash: hashToken(token) } });
    franchiseDevice = { 'x-device-id': d.id, authorization: `Bearer ${token}` };
    const day = new Date().toISOString().slice(0, 10);
    assert.equal((await call('POST', '/admin/supply/price-lists', { name: 'عامة', validFrom: day, prices: [{ itemId: cups, unitPrice: '30' }] }, O)).s, 201);
    await flow({ franchise: { review: false, approve: false } });
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('تحت حد الاعتماد: تدخل المخزون فورًا بسعرها، والقيد من المخزون إلى النقدية، وتظهر في شاشة الكاشير', async () => {
    const p = await buy(1500, [{ itemId: mint, quantity: '500', total: 1500 }]);
    assert.deepEqual([p.status, p.pendingReason], ['APPROVED', null]);
    assert.match(p.number, /^PP-/);
    assert.ok(p.postedAt);
    assert.deepEqual(await level(mint, f.branchId), { qty: 500, value: 1500 });
    assert.equal(await account(p.id, '1300'), 1500);
    assert.equal(await account(p.id, '1100'), -1500);
    const mv = await c.prisma.stockMovement.findFirstOrThrow({ where: { refId: p.id } });
    assert.deepEqual([mv.type, mv.refType], ['PURCHASE', 'PETTY_PURCHASE']);
    assert.ok(mv.expiryDate, 'الصلاحية من مدة الصنف');
    const s = await call('GET', '/sync/supply', undefined, f.deviceHeaders);
    assert.equal(s.j.pettyPurchase.autoLimit, 20000);
    assert.equal(s.j.petty[0].id, p.id);
  });

  it('فوق الحد: تنتظر المحاسب، ولا تدخل المخزون حتى يعتمدها', async () => {
    const p = await buy(25000, [{ itemId: mint, quantity: '5000', total: 25000 }]);
    assert.deepEqual([p.status, p.pendingReason], ['PENDING', 'OVER_LIMIT']);
    assert.deepEqual(await level(mint, f.branchId), { qty: 500, value: 1500 });
    const list = await call('GET', '/admin/supply/petty?status=PENDING', undefined, O);
    assert.ok(list.j.some((x: { id: string }) => x.id === p.id));
    const ok = await call('POST', `/admin/supply/petty/${p.id}/decide`, { approve: true }, O);
    assert.equal(ok.s, 201, JSON.stringify(ok.j));
    assert.equal(ok.j.status, 'APPROVED');
    assert.deepEqual(await level(mint, f.branchId), { qty: 5500, value: 26500 });
    assert.equal((await call('POST', `/admin/supply/petty/${p.id}/decide`, { approve: true }, O)).s, 409);
  });

  it('أصناف لا تساوي المبلغ: تنتظر المراجعة ولا تُعتمد، والرفض يحتاج سببًا ويبقيها مصروفًا نثريًا', async () => {
    const p = await buy(1000, [{ itemId: mint, quantity: '100', total: 700 }]);
    assert.deepEqual([p.status, p.pendingReason], ['PENDING', 'INVALID']);
    assert.match(p.problem ?? '', /لا يساوي/);
    assert.equal((await call('POST', `/admin/supply/petty/${p.id}/decide`, { approve: true }, O)).s, 400);
    assert.equal((await call('POST', `/admin/supply/petty/${p.id}/decide`, { approve: false }, O)).s, 400);
    const no = await call('POST', `/admin/supply/petty/${p.id}/decide`, { approve: false, note: 'إيصال غير واضح' }, O);
    assert.equal(no.j.status, 'REJECTED');
    assert.equal(await account(p.id, '1100'), 0, 'لا قيد للمرفوض');
    assert.ok(await c.prisma.cashMovement.findUnique({ where: { id: p.id } }), 'حركة الدرج باقية');
  });

  it('الإيصال إلزامي: تنتظر الصورة، وبوصولها من الكاشير تُعتمد تلقائيًا', async () => {
    await flow({ pettyPurchase: { enabled: true, autoLimit: 20000, requireReceipt: true } });
    const p = await buy(800, [{ itemId: mint, quantity: '200', total: 800 }]);
    assert.deepEqual([p.status, p.pendingReason], ['PENDING', 'NO_RECEIPT']);
    const form = new FormData();
    form.append('file', new Blob([Buffer.from('fake-jpeg')], { type: 'image/jpeg' }), 'r.jpg');
    const up = await fetch(`${c.base}/sync/supply/petty/${p.id}/receipt`, { method: 'POST', headers: f.deviceHeaders, body: form });
    assert.equal(up.status, 200, await up.text());
    const after = await c.prisma.pettyPurchase.findUniqueOrThrow({ where: { id: p.id } });
    assert.equal(after.status, 'APPROVED');
    assert.match(after.receiptUrl ?? '', /^\/uploads\/petty\//);
    assert.equal(await account(p.id, '1300'), 800);
    await flow({ pettyPurchase: { enabled: true, autoLimit: 20000, requireReceipt: false } });
  });

  /** طلب امتياز مصروف: 100 كوب × 30 هللة = 3000 + ضريبة 15% */
  const issued = async () => {
    const r = await call('POST', '/sync/supply/requests', { userId: f.ownerId, lines: [{ itemId: cups, quantity: '100' }] }, franchiseDevice);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    const iss = await call('POST', `/admin/supply/requests/${r.j.id}/issue`, { handedTo: 'السائق' }, O);
    assert.equal(iss.s, 201, JSON.stringify(iss.j));
    assert.deepEqual([iss.j.netAmount, iss.j.vatAmount], [3000, 450]);
    return { id: r.j.id as string, line: r.j.lines[0].id as string };
  };
  const receiveShort = (id: string, line: string, qty = '80') =>
    call('POST', `/sync/supply/requests/${id}/receive`, { userId: f.ownerId, lines: [{ lineId: line, receivedQty: qty, shortReason: 'كرتون ناقص' }] }, franchiseDevice);

  it('نقص الامتياز بالاعتماد (الافتراضي): إشعار دائن بانتظار المالية، ثم يخفّض الذمة عند الاعتماد', async () => {
    const { id, line } = await issued();
    const got = await receiveShort(id, line);
    assert.equal(got.s, 200, JSON.stringify(got.j));
    const [n] = got.j.creditNotes;
    assert.deepEqual([n.source, n.status, n.netAmount, n.vatAmount, n.totalAmount], ['SHORTAGE', 'PENDING', 600, 90, 690]);
    assert.match(n.reason, /كرتون ناقص/);
    assert.equal(await account(n.id, '1200'), 0, 'لا ترحيل قبل الاعتماد');
    const ok = await call('POST', `/admin/supply/credit-notes/${n.id}/decide`, { approve: true }, O);
    assert.equal(ok.s, 201, JSON.stringify(ok.j));
    assert.equal(ok.j.status, 'APPROVED');
    assert.equal(await account(n.id, '1200'), -690);
    assert.equal(await account(n.id, '4200'), 600);
    assert.equal(await account(n.id, '2200'), 90);
    const fr = await c.prisma.journalLine.findFirstOrThrow({ where: { account: '1200', entry: { refId: n.id } } });
    assert.equal(fr.franchiseeId, franchisee);
  });

  it('تلقائي، وضمن نسبة التسامح، وبلا إشعار: كل احتمال حسب الإعداد', async () => {
    await flow({ franchiseShort: { mode: 'AUTO', tolerancePct: 0 } });
    let r = await issued();
    let got = await receiveShort(r.id, r.line);
    assert.equal(got.j.creditNotes[0].status, 'APPROVED');
    assert.equal(await account(got.j.creditNotes[0].id, '1200'), -690);

    await flow({ franchiseShort: { mode: 'APPROVAL', tolerancePct: 25 } });
    r = await issued();
    got = await receiveShort(r.id, r.line);
    assert.equal(got.j.creditNotes[0].status, 'APPROVED', 'نقص 20% ضمن 25%');
    r = await issued();
    got = await receiveShort(r.id, r.line, '50');
    assert.equal(got.j.creditNotes[0].status, 'PENDING', 'نقص 50% فوق 25%');

    await flow({ franchiseShort: { mode: 'OFF', tolerancePct: 0 } });
    r = await issued();
    got = await receiveShort(r.id, r.line);
    assert.equal(got.j.creditNotes.length, 0, 'يبقى النقص ملاحظة على الطلب');
    await flow({ franchiseShort: { mode: 'APPROVAL', tolerancePct: 0 } });
  });

  it('تخفيض سعر يدوي: لا يتجاوز قيمة السطر، ويخفّض قيمة مخزون الفرع عند الاعتماد', async () => {
    const { id, line } = await issued();
    assert.equal((await call('POST', `/sync/supply/requests/${id}/receive`, { userId: f.ownerId, lines: [] }, franchiseDevice)).s, 200);
    const before = await level(cups, franchiseBranch);
    const big = await call('POST', `/admin/supply/requests/${id}/credit-notes`, { reason: 'خصم سعر', lines: [{ lineId: line, amount: 3500 }] }, O);
    assert.equal(big.s, 400);
    const n = await call('POST', `/admin/supply/requests/${id}/credit-notes`, { reason: 'خصم اتفاق الشهر', lines: [{ lineId: line, amount: 500 }] }, O);
    assert.equal(n.s, 201, JSON.stringify(n.j));
    assert.deepEqual([n.j.source, n.j.status, n.j.totalAmount], ['MANUAL', 'PENDING', 575]);
    const ok = await call('POST', `/admin/supply/credit-notes/${n.j.id}/decide`, { approve: true }, O);
    assert.equal(ok.s, 201, JSON.stringify(ok.j));
    assert.equal(await account(n.j.id, '1200'), -575);
    const now = await level(cups, franchiseBranch);
    assert.equal(now.qty, before.qty);
    assert.equal(now.value, before.value - 500, 'متوسط تكلفة الامتياز ينخفض');
    const list = await call('GET', `/admin/supply/credit-notes?requestId=${id}`, undefined, O);
    assert.equal(list.j.length, 1);
  });

  it('إشعاران دائنان متزامنان على السطر نفسه: ينجح واحد فقط ولا يتجاوز المجموع قيمة السطر', async () => {
    const { id, line } = await issued();
    assert.equal((await call('POST', `/sync/supply/requests/${id}/receive`, { userId: f.ownerId, lines: [] }, franchiseDevice)).s, 200);
    const mk = () => call('POST', `/admin/supply/requests/${id}/credit-notes`, { reason: 'تزامن', lines: [{ lineId: line, amount: 2000 }] }, O);
    const rs = await Promise.all([mk(), mk(), mk()]);
    const ok = rs.filter((r) => r.s === 201).length;
    assert.equal(ok, 1, rs.map((r) => r.s).join(','));
    assert.ok(rs.every((r) => r.s === 201 || r.s === 400));
    const list = await call('GET', `/admin/supply/credit-notes?requestId=${id}`, undefined, O);
    assert.equal(list.j.length, 1);
  });

  const receivePriced = (id: string, line: string, extra: Record<string, unknown>) =>
    call('POST', `/sync/supply/requests/${id}/receive`, { userId: f.ownerId, lines: [{ lineId: line, receivedQty: '100', ...extra }] }, franchiseDevice);

  it('سعر الاستلام (امتياز) فوري: خصم الفاتورة يصير إشعارًا دائنًا ويخفّض تكلفة المخزون، ولا يتجاوز سعر الفاتورة ولا بلا سبب', async () => {
    await flow({ receivePrice: { mode: 'DIRECT', tolerancePct: 0 } });
    const r = await issued();
    const v0 = await level(cups, franchiseBranch);
    assert.equal((await receivePriced(r.id, r.line, { unitPrice: '35', priceReason: 'خطأ' })).s, 400, 'أعلى من الفاتورة');
    assert.equal((await receivePriced(r.id, r.line, { unitPrice: '27' })).s, 400, 'بلا سبب');
    const ok = await receivePriced(r.id, r.line, { unitPrice: '27', priceReason: 'خصم على الفاتورة' });
    assert.equal(ok.s, 200, JSON.stringify(ok.j));
    const [n] = ok.j.creditNotes;
    assert.deepEqual([n.source, n.status, n.netAmount, n.totalAmount], ['PRICE', 'APPROVED', 300, 345]);
    assert.match(n.reason, /خصم على الفاتورة/);
    assert.equal(await account(n.id, '1200'), -345);
    const v1 = await level(cups, franchiseBranch);
    assert.deepEqual([v1.qty - v0.qty, v1.value - v0.value], [100, 3000 - 300], 'يدخل بالفاتورة ثم يُخفَّض بالخصم');
    assert.equal(Number(ok.j.lines[0].receivedUnitPrice), 27);
    assert.equal(ok.j.lines[0].priceReason, 'خصم على الفاتورة');
  });

  it('سعر الاستلام بالاعتماد وبالتسامح وبالإيقاف', async () => {
    await flow({ receivePrice: { mode: 'APPROVAL', tolerancePct: 0 } });
    let r = await issued();
    const v0 = await level(cups, franchiseBranch);
    const pend = await receivePriced(r.id, r.line, { unitPrice: '27', priceReason: 'خصم الكمية' });
    assert.equal(pend.s, 200, JSON.stringify(pend.j));
    const [pn] = pend.j.creditNotes;
    assert.deepEqual([pn.source, pn.status], ['PRICE', 'PENDING']);
    assert.equal((await level(cups, franchiseBranch)).value - v0.value, 3000, 'يدخل بسعر الفاتورة حتى يُعتمد');
    assert.equal(await account(pn.id, '1200'), 0);
    const ok = await call('POST', `/admin/supply/credit-notes/${pn.id}/decide`, { approve: true }, O);
    assert.equal(ok.s, 201, JSON.stringify(ok.j));
    assert.equal((await level(cups, franchiseBranch)).value - v0.value, 2700, 'يُخفَّض عند الاعتماد');

    await flow({ receivePrice: { mode: 'APPROVAL', tolerancePct: 10 } });
    r = await issued();
    assert.equal((await receivePriced(r.id, r.line, { unitPrice: '27', priceReason: 'خصم' })).j.creditNotes[0].status, 'APPROVED', '10% ضمن التسامح');
    r = await issued();
    assert.equal((await receivePriced(r.id, r.line, { unitPrice: '20', priceReason: 'خصم كبير' })).j.creditNotes[0].status, 'PENDING', '33% فوق التسامح');

    await flow({ receivePrice: { mode: 'OFF', tolerancePct: 0 } });
    r = await issued();
    assert.equal((await receivePriced(r.id, r.line, { unitPrice: '27', priceReason: 'خصم' })).s, 400, 'التعديل مقفول');
    const plain = await receivePriced(r.id, r.line, {});
    assert.equal(plain.s, 200);
    assert.equal(plain.j.creditNotes.length, 0);
    await flow({ receivePrice: { mode: 'APPROVAL', tolerancePct: 0 } });
  });
});
