/**
 * التوريد للفروع: الطلب المقترح من مستويات الفرع، ومراحل الاعتماد حسب الملكية،
 * والصرف من المستودع (مخزون بالطريق أو فاتورة امتياز)، والاستلام بالنقص وسببه.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { hashToken } from '../src/auth/device-auth.guard';
import { signJwt } from '../src/auth/crypto';

describe('التوريد للفروع', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let milk: string, cups: string, eggs: string;
  let warehouse: string, franchiseBranch: string, franchisee: string;
  let franchiseDevice: Record<string, string>;

  /** رصيد صنف في فرع */
  const level = async (itemId: string, branchId: string) => {
    const l = await c.prisma.stockLevel.findUnique({ where: { itemId_branchId: { itemId, branchId } } });
    return { qty: Number(l?.quantity ?? 0), value: Math.round(Number(l?.value ?? 0)) };
  };
  /** مجموع حساب في قيود طلب (مدين − دائن) */
  const account = async (refId: string, acc: string) => {
    const ls = await c.prisma.journalLine.findMany({ where: { account: acc, entry: { refId } } });
    return ls.reduce((s, l) => s + Number(l.debit) - Number(l.credit), 0);
  };

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    warehouse = f.branch2Id;
    await c.prisma.branch.update({ where: { id: warehouse }, data: { locationType: 'WAREHOUSE', name: 'المستودع الرئيسي' } });

    const mk = async (name: string, extra: Record<string, unknown> = {}) => {
      const r = await call('POST', '/admin/inventory/items', { name: `${name} ${f.tag}`, type: 'RAW', baseUnit: 'مل', storageUnit: 'كرتون', storageFactor: '1000', ...extra }, O);
      assert.equal(r.s, 201, JSON.stringify(r.j));
      return r.j.id as string;
    };
    milk = await mk('حليب', { shelfLifeDays: 7 });
    cups = await mk('أكواب', { baseUnit: 'حبة', storageFactor: '50', franchisePolicy: 'MANDATORY' });
    eggs = await mk('بيض', { baseUnit: 'حبة', storageFactor: '30', supplyMode: 'SUPPLIER' });

    // رصيد افتتاحي في المستودع: 10 لتر حليب بنصف هللة للمل، و500 كوب بـ 20 هللة
    const doc = await call('POST', '/admin/inventory/documents', {
      type: 'OPENING', branchId: warehouse, date: new Date().toISOString(),
      lines: [{ itemId: milk, quantity: '10000', unitCost: '0.5' }, { itemId: cups, quantity: '500', unitCost: '20' }],
    }, O);
    assert.equal(doc.s, 201, JSON.stringify(doc.j));
    assert.equal((await call('POST', `/admin/inventory/documents/${doc.j.id}/post`, {}, O)).s, 201);

    // فرع امتياز يستلم من المستودع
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
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('بيانات الفرع: المورّد مستودع أو فرع مملوك، لا فرع امتياز', async () => {
    const bad = await call('PUT', `/admin/branches/${f.branchId}`, { name: 'الفرع الأول', supplySourceId: franchiseBranch }, O);
    assert.equal(bad.s, 400);
    const ok = await call('PUT', `/admin/branches/${f.branchId}`, { name: 'الفرع الأول', supplySourceId: warehouse }, O);
    assert.equal(ok.s, 200, JSON.stringify(ok.j));
    assert.equal(ok.j.supplySourceId, warehouse);
  });

  it('الطلب المقترح: من مستويات الفرع، مقرّبًا للكرتون، ولا يشمل ما يورّده المورّد مباشرة', async () => {
    const par = await call('PUT', `/admin/supply/par-levels/${f.branchId}`, { rows: [{ itemId: milk, minQty: '1000', maxQty: '4200' }] }, O);
    assert.equal(par.s, 200, JSON.stringify(par.j));
    const s = await call('GET', '/sync/supply', undefined, f.deviceHeaders);
    assert.equal(s.s, 200, JSON.stringify(s.j));
    const m = s.j.suggestion.items.find((i: { itemId: string }) => i.itemId === milk);
    assert.equal(Number(m.suggested), 5000, '4200 مل تُقرّب إلى 5 كراتين');
    assert.ok(!s.j.suggestion.items.some((i: { itemId: string }) => i.itemId === eggs));
  });

  it('فرع مملوك: يُرسل من الكاشير فيصل المستودع مباشرة، والصرف إلى «بالطريق»، والاستلام بالنقص وسببه', async () => {
    const direct = await call('POST', '/sync/supply/requests', { userId: f.ownerId, lines: [{ itemId: eggs, quantity: '30' }] }, f.deviceHeaders);
    assert.equal(direct.s, 400, 'البيض يورّده المورّد مباشرة');

    const r = await call('POST', '/sync/supply/requests', { userId: f.ownerId, lines: [{ itemId: milk, quantity: '5000', suggestedQty: '5000' }] }, f.deviceHeaders);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.deepEqual([r.j.status, r.j.waitingFor, r.j.via], ['APPROVED', 'ISSUE', 'CASHIER'], 'المملوك بلا مراجعة ولا اعتماد افتراضيًا');
    const id = r.j.id, line = r.j.lines[0].id;

    // المستودع يصرف 4 كراتين فقط
    const iss = await call('POST', `/admin/supply/requests/${id}/issue`, { lines: [{ lineId: line, issuedQty: '4000' }] }, O);
    assert.equal(iss.s, 201, JSON.stringify(iss.j));
    assert.equal(iss.j.status, 'ISSUED');
    assert.deepEqual(await level(milk, warehouse), { qty: 6000, value: 3000 });
    assert.equal(await account(id, '1310'), 2000, 'بالطريق بتكلفة المصروف');
    assert.equal(iss.j.invoiceNumber, null, 'لا فاتورة لفرع مملوك');

    const noReason = await call('POST', `/sync/supply/requests/${id}/receive`, { userId: f.ownerId, lines: [{ lineId: line, receivedQty: '3500' }] }, f.deviceHeaders);
    assert.equal(noReason.s, 400);
    assert.match(noReason.j.message, /سبب النقص/);
    const got = await call('POST', `/sync/supply/requests/${id}/receive`, {
      userId: f.ownerId, lines: [{ lineId: line, receivedQty: '3500', shortReason: 'كرتون تالف' }],
    }, f.deviceHeaders);
    assert.equal(got.s, 200, JSON.stringify(got.j));
    assert.equal(got.j.status, 'RECEIVED');
    assert.ok(got.j.lines[0].expiryDate, 'الصلاحية من مدة الصنف');
    assert.deepEqual(await level(milk, f.branchId), { qty: 3500, value: 1750 });
    assert.equal(await account(id, '1310'), 0, 'أُقفل بالطريق');
    assert.equal(await account(id, '5250'), 250, 'عجز النقل');
    assert.equal((await call('POST', `/sync/supply/requests/${id}/receive`, { userId: f.ownerId, lines: [] }, f.deviceHeaders)).s, 409);
  });

  it('امتياز: مراجعة بالتسعير ثم اعتماد ثم صرف بفاتورة توريد وذمة على شركة الامتياز', async () => {
    const noPrice = await call('POST', '/sync/supply/requests', { userId: f.ownerId, lines: [{ itemId: cups, quantity: '100' }] }, franchiseDevice);
    assert.equal(noPrice.s, 201, JSON.stringify(noPrice.j));
    assert.equal(noPrice.j.status, 'SUBMITTED', 'الامتياز ينتظر المبيعات');
    const id = noPrice.j.id;
    assert.equal((await call('POST', `/admin/supply/requests/${id}/approve`, {}, O)).s, 409, 'الاعتماد بعد المراجعة');
    const unpriced = await call('POST', `/admin/supply/requests/${id}/review`, {}, O);
    assert.equal(unpriced.s, 400);
    assert.match(unpriced.j.message, /لا سعر توريد/);

    // قائمة عامة، وقائمة خاصة بشركة الامتياز تتقدم عليها
    const day = new Date().toISOString().slice(0, 10);
    assert.equal((await call('POST', '/admin/supply/price-lists', { name: 'عامة', validFrom: day, prices: [{ itemId: cups, unitPrice: '40' }] }, O)).s, 201);
    const own = await call('POST', '/admin/supply/price-lists', { name: 'خاصة', franchiseeId: franchisee, validFrom: day, prices: [{ itemId: cups, unitPrice: '30' }] }, O);
    assert.equal(own.s, 201, JSON.stringify(own.j));

    const line = noPrice.j.lines[0].id;
    const rev = await call('POST', `/admin/supply/requests/${id}/review`, { lines: [{ lineId: line, approvedQty: '80' }] }, O);
    assert.equal(rev.s, 201, JSON.stringify(rev.j));
    assert.deepEqual([rev.j.status, Number(rev.j.lines[0].unitPrice), rev.j.netAmount], ['REVIEWED', 30, 2400]);
    const ap = await call('POST', `/admin/supply/requests/${id}/approve`, {}, O);
    assert.equal(ap.j.status, 'APPROVED');

    assert.equal((await call('POST', `/admin/supply/requests/${id}/issue`, {}, O)).s, 400, 'الاستلام من المستودع يحتاج اسم السائق');
    const iss = await call('POST', `/admin/supply/requests/${id}/issue`, { handedTo: 'سائق الفرع' }, O);
    assert.equal(iss.s, 201, JSON.stringify(iss.j));
    assert.match(iss.j.invoiceNumber, /^SI-/);
    assert.deepEqual([iss.j.netAmount, iss.j.vatAmount, iss.j.totalAmount, iss.j.costValue], [2400, 360, 2760, 1600]);
    const receivable = await c.prisma.journalLine.findFirst({ where: { account: '1200', entry: { refId: id } } });
    assert.deepEqual([Number(receivable?.debit), receivable?.franchiseeId], [2760, franchisee]);
    assert.equal(await account(id, '4200'), -2400);
    assert.equal(await account(id, '5100'), 1600);

    const got = await call('POST', `/sync/supply/requests/${id}/receive`, { userId: f.ownerId, lines: [] }, franchiseDevice);
    assert.equal(got.s, 200, JSON.stringify(got.j));
    assert.deepEqual(await level(cups, franchiseBranch), { qty: 80, value: 2400 }, 'رصيد الامتياز بسعر التوريد');
  });

  it('التزام الامتياز: كاشير الفرع باع ما يستهلك 150 كوبًا ولم يستلم من المنشأة إلا 80', async () => {
    // استهلاك الوصفات من مبيعات كاشير فرع الامتياز
    await c.prisma.stockMovement.create({
      data: {
        companyId: f.companyId, branchId: franchiseBranch, itemId: cups, type: 'SALE', quantity: '-150', unitCost: '30', value: '-4500',
        qtyAfter: '-70', valueAfter: '-2100', refType: 'ORDER', refId: randomUUID(),
      },
    });
    const r = await call('GET', '/admin/supply/compliance', undefined, O);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const b = r.j.branches.find((x: { branchId: string }) => x.branchId === franchiseBranch);
    const l = b.lines.find((x: { itemId: string }) => x.itemId === cups);
    assert.deepEqual([Number(l.consumed), Number(l.supplied), Number(l.gap), l.gapValue, l.coverage], [150, 80, 70, 2100, 53]);
    assert.deepEqual([b.gapValue, b.gapItems], [2100, 1]);
    assert.ok(!r.j.branches.some((x: { branchId: string }) => x.branchId === f.branchId), 'الفروع المملوكة خارج التقرير');
  });

  it('المراحل تُضبط من الإعدادات، ونطاق الفرع لا يصرف من المستودع، والكاشير يحتاج الصلاحية', async () => {
    const flow = await call('PUT', '/admin/supply/flow', { owned: { review: false, approve: true }, franchise: { review: true, approve: true }, coverDays: { owned: 2, franchise: 30 } }, O);
    assert.equal(flow.s, 200, JSON.stringify(flow.j));
    const r = await call('POST', '/admin/supply/requests', { branchId: f.branchId, lines: [{ itemId: milk, quantity: '1000' }], submit: true }, O);
    assert.equal(r.j.status, 'REVIEWED', 'المملوك ينتظر المالية الآن');

    // مدير فرع: يرى طلب فرعه ولا يصرفه
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `مدير فرع ${f.tag}`, permissions: ['supply.request', 'supply.issue', 'supply.receive'] } });
    const u = await c.prisma.user.create({ data: { companyId: f.companyId, roleId: role.id, name: 'مدير', email: `mgr.${f.tag}@test.local`, dataScope: 'BRANCHES' } });
    await c.prisma.userBranch.create({ data: { userId: u.id, branchId: f.branchId } });
    const M = bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: role.permissions, tv: u.tokenVersion }));
    await call('POST', `/admin/supply/requests/${r.j.id}/approve`, {}, O);
    assert.equal((await call('GET', `/admin/supply/requests/${r.j.id}`, undefined, M)).s, 200);
    assert.equal((await call('POST', `/admin/supply/requests/${r.j.id}/issue`, {}, M)).s, 403);

    // كاشير بلا صلاحية التوريد
    const cashierRole = await c.prisma.role.create({ data: { companyId: f.companyId, name: `كاشير ${f.tag}`, permissions: ['orders.create'] } });
    const cashier = await c.prisma.user.create({ data: { companyId: f.companyId, roleId: cashierRole.id, name: 'كاشير' } });
    await c.prisma.userBranch.create({ data: { userId: cashier.id, branchId: f.branchId } });
    assert.equal((await call('POST', '/sync/supply/requests', { userId: cashier.id, lines: [{ itemId: milk, quantity: '1000' }] }, f.deviceHeaders)).s, 403);
  });
});
