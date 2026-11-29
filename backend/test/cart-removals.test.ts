/**
 * تسجيل حذف الأصناف من الطلبات قبل الدفع: استقبال آمن ومتكرر، ربط بالوردية ويوم العمل،
 * تقرير الوردية وتفصيله، والتنبيه في الحالات غير المعتادة.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { bearer, cleanup, client, Ctx, Fixture, paidOrder, seed, settle, shift, startApp } from './helpers';
import { businessDateOf } from '../src/org/business-day';

describe('حذف الأصناف قبل الدفع', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  const rem = (shiftId: string | null, extra: Record<string, unknown> = {}) => ({
    id: randomUUID(), userId: f.ownerId, shiftId, productId: f.productId, name: 'إسبريسو', unitPrice: 1150, quantity: 1, cartTotal: 2300,
    at: new Date().toISOString(), ...extra,
  });

  it('الدفعة تُقبل وتُربط بالوردية ويوم عملها، وإعادة إرسالها لا تكرّرها', async () => {
    const s = shift(f);
    assert.equal((await call('POST', '/sync/push', { shifts: [s], orders: [] }, f.deviceHeaders)).s, 200);
    const a = rem(s.id), b = rem(s.id, { unitPrice: 2400 });
    const r1 = await call('POST', '/sync/cart-removals', { removals: [a, b] }, f.deviceHeaders);
    assert.equal(r1.s, 200, JSON.stringify(r1.j));
    assert.deepEqual([r1.j.accepted, r1.j.duplicates, r1.j.rejected], [2, 0, 0]);
    const r2 = await call('POST', '/sync/cart-removals', { removals: [a, b] }, f.deviceHeaders);
    assert.deepEqual([r2.j.accepted, r2.j.duplicates], [0, 2]);
    const row = await c.prisma.cartRemoval.findUniqueOrThrow({ where: { id: a.id } });
    const sh = await c.prisma.shift.findUniqueOrThrow({ where: { id: s.id } });
    assert.equal(row.shiftId, s.id);
    assert.equal(row.userId, f.ownerId);
    assert.equal(+row.businessDate, +sh.businessDate, 'يوم عمل الوردية');
    assert.equal(row.branchId, f.branchId);
  });

  it('مستخدم أو وردية غريبان يُهملان (يبقى السجل)، والبيانات الفاسدة تُرفض، وبلا جهاز موثّق 401', async () => {
    const odd = rem(randomUUID(), { userId: randomUUID() });
    const bad = [rem(null, { unitPrice: -5 }), rem(null, { name: '  ' }), rem(null, { quantity: 0 }), rem(null, { at: new Date(Date.now() + 5 * 86400_000).toISOString() }), rem(null, { id: 'x' })];
    const r = await call('POST', '/sync/cart-removals', { removals: [odd, ...bad] }, f.deviceHeaders);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.deepEqual([r.j.accepted, r.j.rejected], [1, 5]);
    const row = await c.prisma.cartRemoval.findUniqueOrThrow({ where: { id: odd.id } });
    assert.equal(row.userId, null);
    assert.equal(row.shiftId, null);
    assert.equal((await call('POST', '/sync/cart-removals', { removals: [rem(null)] })).s, 401);
    assert.equal((await call('POST', '/sync/cart-removals', { removals: 'x' }, f.deviceHeaders)).j.accepted, 0);
  });

  it('ورديات اليوم تعرض ما حُذف في كل وردية وتفصيله للمراجعة', async () => {
    const s = shift(f);
    await call('POST', '/sync/push', { shifts: [s], orders: [] }, f.deviceHeaders);
    await call('POST', '/sync/cart-removals', { removals: [rem(s.id, { unitPrice: 1000, quantity: 2 }), rem(s.id, { unitPrice: 500 })] }, f.deviceHeaders);
    const sh = await c.prisma.shift.findUniqueOrThrow({ where: { id: s.id } });
    const day = await c.prisma.businessDay.findFirstOrThrow({ where: { branchId: f.branchId, date: sh.businessDate } });
    const list = await call('GET', `/admin/business-days/${day.id}/shifts`, undefined, O);
    assert.equal(list.s, 200, JSON.stringify(list.j));
    const mine = list.j.find((x: any) => x.id === s.id);
    assert.deepEqual(mine.removals, { units: 3, value: 2500 });
    const det = await call('GET', `/admin/business-days/shifts/${s.id}/removals`, undefined, O);
    assert.equal(det.s, 200);
    assert.equal(det.j.length, 2);
    assert.equal(det.j[0].name, 'إسبريسو');
    // وردية من شركة أخرى غير مرئية
    assert.equal((await call('GET', `/admin/business-days/shifts/${randomUUID()}/removals`, undefined, O)).s, 404);
  });

  it('كاشير يحذف أكثر من 20% من قيمة مبيعاته يظهر في الحالات غير المعتادة', async () => {
    const co = await c.prisma.company.findUniqueOrThrow({ where: { id: f.companyId }, select: { dayCutoffMinutes: true } });
    const y = new Date(+businessDateOf(new Date(), co.dayCutoffMinutes) - 86400_000).toISOString().slice(0, 10);
    const noon = `${y}T09:00:00.000Z`; // 12:00 بتوقيت الرياض
    const s = shift(f, `${y}T05:00:00.000Z`);
    const orders = Array.from({ length: 30 }, (_, i) => paidOrder(f, s.id, { createdAt: noon, extra: { orderNumber: 3000 + i } }));
    const p = await call('POST', '/sync/push', { shifts: [s], orders }, f.deviceHeaders);
    assert.equal(p.s, 200, JSON.stringify(p.j));
    await settle(c, f.companyId);
    const removals = Array.from({ length: 4 }, () => rem(s.id, { unitPrice: 2000, at: noon }));
    assert.equal((await call('POST', '/sync/cart-removals', { removals }, f.deviceHeaders)).j.accepted, 4);
    const r = await call('GET', '/admin/insights/anomalies?days=7', undefined, O);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const hit = r.j.findings.find((x: any) => x.metric === 'removal' && x.level === 'cashier' && x.id === f.ownerId);
    assert.ok(hit, JSON.stringify(r.j.findings.map((x: any) => x.metric)));
    assert.equal(hit.events, 4);
    assert.equal(hit.amount, 8000);
    assert.match(hit.text, /حذفًا/);
  });
});
