/**
 * حدود شركة الامتياز: لا ترى طلبات ومستندات مالك سابق لفرع اشترته، ولا تراجع طلباتها ولا تعتمدها ولا تصدر
 * إشعارات دائنة لنفسها (تلك قرارات المنشأة البائعة).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { hashPassword, signJwt } from '../src/auth/crypto';

const ago = (days: number) => new Date(Date.now() - days * 86400_000);
const ymd = (d: Date) => d.toISOString().slice(0, 10);

describe('حدود شركة الامتياز', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let B: Record<string, string>;
  let frA: string, frB: string, shop: string, cups: string, oldReq: string, newReq: string;

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    const wh = f.branch2Id;
    await c.prisma.branch.update({ where: { id: wh }, data: { locationType: 'WAREHOUSE' } });
    frA = (await c.prisma.franchisee.create({ data: { companyId: f.companyId, code: `A${f.tag}`.slice(0, 20), name: 'امتياز أ' } })).id;
    frB = (await c.prisma.franchisee.create({ data: { companyId: f.companyId, code: `B${f.tag}`.slice(0, 20), name: 'امتياز ب' } })).id;
    shop = (await c.prisma.branch.create({
      data: { companyId: f.companyId, name: 'فرع انتقل', ownership: 'FRANCHISE', franchiseeId: frA, supplySourceId: wh, deliveryMode: 'PICKUP' },
    })).id;
    const it = await call('POST', '/admin/inventory/items', { name: `أكواب ${f.tag}`, type: 'RAW', baseUnit: 'حبة' }, O);
    cups = it.j.id;
    await call('POST', '/admin/supply/price-lists', { name: 'عامة', validFrom: ymd(ago(60)), prices: [{ itemId: cups, unitPrice: '30' }] }, O);

    // طلب المالك السابق (أ)، ثم انتقال الفرع لـ(ب) قبل 10 أيام
    const r1 = await call('POST', '/admin/supply/requests', { branchId: shop, lines: [{ itemId: cups, quantity: '10' }], submit: true }, O);
    assert.equal(r1.s, 201, JSON.stringify(r1.j));
    oldReq = r1.j.id;
    await c.prisma.branch.update({ where: { id: shop }, data: { franchiseeId: frB } });
    await c.prisma.branchOwnership.create({ data: { companyId: f.companyId, branchId: shop, ownership: 'FRANCHISE', franchiseeId: frB, fromDate: new Date(`${ymd(ago(10))}T00:00:00Z`) } });
    const r2 = await call('POST', '/admin/supply/requests', { branchId: shop, lines: [{ itemId: cups, quantity: '20' }], submit: true }, O);
    newReq = r2.j.id;

    // فاتورتا شراء للفرع: قبل الانتقال وبعده
    const sup = await c.prisma.supplier.create({ data: { companyId: f.companyId, name: `مورد ${f.tag}` } });
    for (const [n, d] of [['OLD', ago(20)], ['NEW', ago(2)]] as const) {
      await c.prisma.purchaseInvoice.create({ data: { companyId: f.companyId, branchId: shop, supplierId: sup.id, number: `PI-${n}-${f.tag}`, date: d } });
    }

    const perms = ['supply.request', 'supply.review', 'supply.approve', 'supply.receive', 'inventory.purchases', 'inventory.reports'];
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: 'مدير امتياز ب', permissions: perms } });
    const u = await c.prisma.user.create({
      data: {
        companyId: f.companyId, roleId: role.id, name: 'مدير ب', email: `b.${f.tag}@test.local`, passwordHash: hashPassword('Fr#12345'),
        dataScope: 'FRANCHISEE', scopeFranchiseeId: frB,
      },
    });
    B = bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: perms, tv: u.tokenVersion }));
  });
  after(async () => {
    await c.prisma.branchOwnership.deleteMany({ where: { branchId: shop } });
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('طلبات المالك السابق للفرع لا تظهر ولا تُفتح', async () => {
    const list = await call('GET', '/admin/supply/requests', undefined, B);
    assert.equal(list.s, 200, JSON.stringify(list.j));
    assert.deepEqual(list.j.map((r: { id: string }) => r.id), [newReq]);
    assert.equal((await call('GET', `/admin/supply/requests/${oldReq}`, undefined, B)).s, 403);
    assert.equal((await call('POST', `/admin/supply/requests/${oldReq}/cancel`, {}, B)).s, 403);
  });

  it('المراجعة والاعتماد والإشعار الدائن قرارات المنشأة لا الامتياز', async () => {
    const rv = await call('POST', `/admin/supply/requests/${newReq}/review`, {}, B);
    assert.equal(rv.s, 403, JSON.stringify(rv.j));
    assert.match(rv.j.message, /للمنشأة/);
    assert.equal((await call('POST', `/admin/supply/requests/${newReq}/reject`, { reason: 'لا' }, B)).s, 403);
    assert.equal((await call('POST', `/admin/supply/requests/${newReq}/credit-notes`, { reason: 'خصم', lines: [] }, B)).s, 403);
    // المنشأة تراجع كالمعتاد
    const ok = await call('POST', `/admin/supply/requests/${newReq}/review`, {}, O);
    assert.equal(ok.s, 201, JSON.stringify(ok.j));
  });

  it('فواتير الشراء قبل انتقال الفرع لا تظهر للامتياز الجديد', async () => {
    const list = await call('GET', '/admin/inventory/purchase-invoices', undefined, B);
    assert.equal(list.s, 200, JSON.stringify(list.j));
    assert.deepEqual(list.j.map((x: { number: string }) => x.number), [`PI-NEW-${f.tag}`]);
    const old = await c.prisma.purchaseInvoice.findFirstOrThrow({ where: { number: `PI-OLD-${f.tag}` } });
    assert.equal((await call('GET', `/admin/inventory/purchase-invoices/${old.id}`, undefined, B)).s, 403);
    const all = await call('GET', '/admin/inventory/purchase-invoices', undefined, O);
    assert.equal(all.j.filter((x: { branchId: string }) => x.branchId === shop).length, 2, 'المنشأة ترى الكل');
  });

  it('تقارير المخزون: هدر المالك السابق لا يُحسب على الامتياز الجديد', async () => {
    for (const [d, q] of [[ago(20), '-5'], [ago(2), '-2']] as const) {
      await c.prisma.stockMovement.create({ data: {
        companyId: f.companyId, branchId: shop, itemId: cups, type: 'WASTE', quantity: q, unitCost: '30', value: String(Number(q) * 30),
        qtyAfter: '0', valueAfter: '0', refType: 'WASTE', refId: shop, note: 'تالف', createdAt: d,
      } });
    }
    const q = `/admin/inventory/reports/waste?from=${ymd(ago(30))}&to=${ymd(new Date())}&branchId=${shop}`;
    const mine = await call('GET', q, undefined, B);
    assert.equal(mine.s, 200, JSON.stringify(mine.j));
    assert.deepEqual(mine.j.rows.map((r: { qty: number }) => r.qty), [2]);
    const all = await call('GET', q, undefined, O);
    assert.deepEqual(all.j.rows.map((r: { qty: number }) => r.qty), [7]);
  });
});
