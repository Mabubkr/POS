/**
 * م4: الخادم يقبل طلبات الجهاز ويُنبّه على ما يخالف المنيو أو الصلاحيات (للمراجعة في التحليلات).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { bearer, cleanup, client, Ctx, Fixture, paidOrder, seed, shift, startApp } from './helpers';

describe('تنبيهات سلامة الطلبات', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let H: Record<string, string>;
  let A: Record<string, string>;
  let s: ReturnType<typeof shift>;
  let cashierId: string;

  const push = async (o: Record<string, unknown>) => {
    const r = await call('POST', '/sync/push', { shifts: [], orders: [o] }, H);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    return r.j.orders[0];
  };
  const flagsOf = (orderId: string) => c.prisma.orderFlag.findMany({ where: { orderId }, orderBy: { kind: 'asc' } });

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    H = f.deviceHeaders;
    A = bearer(f.ownerToken);
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: 'كاشير', permissions: ['orders.create', 'orders.pay'] } });
    cashierId = (await c.prisma.user.create({ data: { companyId: f.companyId, roleId: role.id, name: 'كاشير بلا صلاحيات' } })).id;
    s = shift(f);
    await call('POST', '/sync/push', { shifts: [s], orders: [] }, H);
    // سعر الفرع 12.00 بدل 11.50، وسعر التوصيل 14.00
    await c.prisma.branchPrice.create({ data: { branchId: f.branchId, productId: f.productId, price: 1200 } });
    await c.prisma.productChannelPrice.create({ data: { productId: f.productId, orderType: 'DELIVERY', price: 1400 } });
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('سعر المنيو للفرع ونوع الطلب: لا تنبيه', async () => {
    const o = paidOrder(f, s.id, { gross: 1200 });
    assert.equal((await push(o)).result, 'accepted');
    assert.equal((await flagsOf(o.id)).length, 0);
    const d = paidOrder(f, s.id, { gross: 1400, extra: { type: 'DELIVERY' } });
    assert.equal((await push(d)).result, 'accepted');
    assert.equal((await flagsOf(d.id)).length, 0);
  });

  it('سعر أقل من المنيو: الطلب يُقبل ويُنبَّه بالفرق', async () => {
    const o = paidOrder(f, s.id, { gross: 1150 }); // السعر الأساسي القديم، والفرع 12.00
    assert.equal((await push(o)).result, 'accepted');
    const [flag] = await flagsOf(o.id);
    assert.equal(flag?.kind, 'PRICE_BELOW_MENU');
    assert.equal(flag.amount, 50);
    const d = paidOrder(f, s.id, { gross: 1200, extra: { type: 'DELIVERY' } }); // التوصيل 14.00
    await push(d);
    assert.equal((await flagsOf(d.id))[0]?.amount, 200);
  });

  it('صنف غير موجود في المنيو: يُقبل ويُنبَّه', async () => {
    const o = paidOrder(f, s.id, { productId: randomUUID() });
    assert.equal((await push(o)).result, 'accepted');
    const flags = await flagsOf(o.id);
    assert.deepEqual(flags.map((x) => x.kind), ['UNKNOWN_PRODUCT']);
    assert.equal(flags[0].amount, 1150);
  });

  const discounted = (extra: Record<string, unknown>) => {
    const o = paidOrder(f, s.id, { gross: 1200 });
    o.items[0].lineTotal = 1043; // 12.00 شامل
    return { ...o, discount: 143, subtotal: 900, vatAmount: 135, total: 1035, payments: [{ ...o.payments[0], amount: 1035 }], ...extra };
  };

  it('خصم بموافقة من لا يملك الصلاحية، وخصم يدوي بلا موافق', async () => {
    const a = discounted({ discountById: cashierId });
    assert.equal((await push(a)).result, 'accepted');
    const fa = await flagsOf(a.id);
    assert.equal(fa[0]?.kind, 'DISCOUNT_UNAUTHORIZED');
    assert.match(fa[0].text, /لا يملك الصلاحية/);

    const b = discounted({});
    await push(b);
    assert.equal((await flagsOf(b.id))[0]?.kind, 'DISCOUNT_NO_APPROVER');

    // خصم بعرض تلقائي بلا موافق: سليم
    const p = discounted({ promotions: [{ id: randomUUID(), name: 'عرض', amount: 165 }] });
    await push(p);
    assert.equal((await flagsOf(p.id)).length, 0);

    // خصم بموافقة المالك: سليم
    const ok = discounted({ discountById: f.ownerId });
    await push(ok);
    assert.equal((await flagsOf(ok.id)).length, 0);
  });

  it('إلغاء بموافقة من لا يملك الصلاحية (عند وصول الإلغاء لاحقًا)', async () => {
    const o = paidOrder(f, s.id, { gross: 1200 });
    await push(o);
    const voided = { ...o, status: 'VOIDED', voidedById: cashierId, voidReason: 'خطأ', voidedAt: new Date().toISOString(), payments: [] };
    assert.equal((await push(voided)).result, 'accepted');
    assert.deepEqual((await flagsOf(o.id)).map((x) => x.kind), ['VOID_UNAUTHORIZED']);
  });

  it('لوحة التحليلات: القائمة المفتوحة، والمراجعة تخفيها', async () => {
    const r = await call('GET', '/admin/insights/flags?days=7', undefined, A);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.ok(r.j.items.length >= 6);
    const price = r.j.open.find((g: { kind: string }) => g.kind === 'PRICE_BELOW_MENU');
    assert.equal(price.count, 2);
    assert.equal(price.amount, 250);
    const one = r.j.items[0];
    assert.ok(one.order.orderNumber && one.label && one.cashier);

    const rv = await call('POST', `/admin/insights/flags/${one.id}/review`, { note: 'تم التحقق مع المشرف' }, A);
    assert.equal(rv.s, 200);
    const after = await call('GET', '/admin/insights/flags?days=7', undefined, A);
    assert.equal(after.j.items.some((x: { id: string }) => x.id === one.id), false);
    const all = await call('GET', '/admin/insights/flags?days=7&open=0', undefined, A);
    const reviewed = all.j.items.find((x: { id: string }) => x.id === one.id);
    assert.equal(reviewed.reviewNote, 'تم التحقق مع المشرف');
    assert.ok(reviewed.reviewedBy);
  });
});
