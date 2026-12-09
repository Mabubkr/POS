/**
 * أسعار القنوات وسعر الفرع (specs/coverage-map.md، P1): مزودو التوصيل، أسعار القناة للمنتج (الاستبدال والتحقق)،
 * سعر المنتج وتوفره في فرع، نطاق مدير الفرع، وأثرها على فحص «سعر أقل من المنيو» عند المزامنة
 * (ترتيب الأولوية: سعر المزود ثم سعر نوع الطلب ثم سعر الفرع/الأساسي مع نسبة زيادة المزود).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, paidOrder, seed, settle, shift, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';

const NIL = '00000000-0000-4000-8000-000000000000';

describe('أسعار القنوات وسعر الفرع', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let prov: string;

  const mk = async (perms: string[], tag: string, branchIds?: string[]) => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `${tag} ${f.tag}`, permissions: perms } });
    const u = await c.prisma.user.create({
      data: { companyId: f.companyId, roleId: role.id, name: tag, email: `${tag}.${f.tag}@test.local`, passwordHash: 'x', ...(branchIds ? { dataScope: 'BRANCHES' as const } : {}) },
    });
    for (const b of branchIds ?? []) await c.prisma.userBranch.create({ data: { userId: u.id, branchId: b } });
    return bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: perms, tv: u.tokenVersion }));
  };
  const provider = (body: Record<string, unknown>, h = O) => call('POST', '/admin/channels/providers', body, h);
  const putPrices = (productId: string, prices: unknown[], h = O) => call('PUT', `/admin/channels/prices/${productId}`, { prices }, h);
  const bp = (productId: string, body: Record<string, unknown>, h = O) => call('PUT', `/admin/menu/products/${productId}/branch-price`, body, h);

  /** يرسل طلبًا واحدًا بسعر الوحدة المعطى ويعيد تنبيه «سعر أقل من المنيو» إن وُجد */
  async function sell(unitPrice: number, extra: Record<string, unknown> = {}) {
    const s = shift(f);
    const o = paidOrder(f, s.id, { gross: unitPrice, extra });
    const r = await call('POST', '/sync/push', { shifts: [s], orders: [o] }, f.deviceHeaders);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.equal(r.j.orders[0].result, 'accepted', JSON.stringify(r.j));
    await settle(c, f.companyId);
    return c.prisma.orderFlag.findFirst({ where: { orderId: o.id, kind: 'PRICE_BELOW_MENU' } });
  }

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('C1: مزودو التوصيل: الإنشاء والتحقق والترتيب', async () => {
    const r = await provider({ name: '  هنقرستيشن  ', markupBp: 1000, commissionBp: 1800 });
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal(r.j.name, 'هنقرستيشن');
    assert.equal(r.j.markupBp, 1000);
    assert.equal(r.j.isActive, true);
    prov = r.j.id;
    await provider({ name: 'جاهز', markupBp: 0, commissionBp: 1500, sortOrder: -1 });
    for (const bad of [
      { name: '', markupBp: 0, commissionBp: 0 },
      { name: 'س', markupBp: -1, commissionBp: 0 },
      { name: 'س', markupBp: 10001, commissionBp: 0 },
      { name: 'س', markupBp: 0, commissionBp: 10001 },
      { name: 'س', markupBp: 1.5, commissionBp: 0 },
      { name: 'س', markupBp: 0 },
    ]) assert.equal((await provider(bad)).s, 400, JSON.stringify(bad));
    assert.equal((await provider({ name: 'حد أعلى', markupBp: 10000, commissionBp: 10000 })).s, 201);
    const list = await call('GET', '/admin/channels/providers', undefined, O);
    assert.equal(list.s, 200);
    assert.equal(list.j[0].name, 'جاهز', 'الترتيب بالـ sortOrder أولًا');
  });

  it('C2: مزودو التوصيل: التعديل والصلاحيات والعزل', async () => {
    const up = await call('PUT', `/admin/channels/providers/${prov}`, { name: ' هنقر ', markupBp: 500, commissionBp: 1700, isActive: false }, O);
    assert.equal(up.s, 200, JSON.stringify(up.j));
    assert.equal(up.j.name, 'هنقر');
    assert.equal(up.j.isActive, false);
    assert.equal((await call('PUT', `/admin/channels/providers/${NIL}`, { name: 'x', markupBp: 0, commissionBp: 0 }, O)).s, 404);
    assert.equal((await call('PUT', '/admin/channels/providers/x', { name: 'x', markupBp: 0, commissionBp: 0 }, O)).s, 400);
    const H = bearer(other.ownerToken);
    assert.equal((await call('PUT', `/admin/channels/providers/${prov}`, { name: 'اختراق', markupBp: 0, commissionBp: 0 }, H)).s, 404);
    assert.equal((await call('GET', '/admin/channels/providers', undefined, H)).j.length, 0);
    // القراءة تكفيها reports.view، والكتابة تتطلب menu.channels
    const reader = await mk(['reports.view'], 'قارئ');
    assert.equal((await call('GET', '/admin/channels/providers', undefined, reader)).s, 200);
    assert.equal((await provider({ name: 'x', markupBp: 0, commissionBp: 0 }, reader)).s, 403);
    assert.equal((await call('GET', '/admin/channels/prices', undefined, reader)).s, 403);
    await call('PUT', `/admin/channels/providers/${prov}`, { name: 'هنقر', markupBp: 1000, commissionBp: 1700, isActive: true }, O);
  });

  it('C3: أسعار القناة: الاستبدال الكامل والمسح وقراءة الجدول', async () => {
    const first = await putPrices(f.productId, [
      { orderType: 'DELIVERY', price: 1500 },
      { orderType: 'DELIVERY', providerId: prov, price: 1700 },
      { orderType: 'DINE_IN', price: 1100 },
    ]);
    assert.equal(first.s, 200, JSON.stringify(first.j));
    assert.equal(first.j.length, 3);
    const second = await putPrices(f.productId, [{ orderType: 'TAKEAWAY', price: 1000 }]);
    assert.deepEqual(second.j.map((p: { orderType: string; price: number }) => [p.orderType, p.price]), [['TAKEAWAY', 1000]]);
    const all = await call('GET', '/admin/channels/prices', undefined, O);
    assert.equal(all.j.filter((p: { productId: string }) => p.productId === f.productId).length, 1);
    assert.equal((await putPrices(f.productId, [])).j.length, 0);
    assert.equal((await call('GET', '/admin/channels/prices', undefined, O)).j.length, 0);
    assert.equal((await call('GET', '/admin/channels/prices', undefined, bearer(other.ownerToken))).j.length, 0);
  });

  it('C4: أسعار القناة: التحقق ومنع التكرار والعزل', async () => {
    const bad = (prices: unknown[], s = 400, p = f.productId) => putPrices(p, prices).then((r) => assert.equal(r.s, s, JSON.stringify(r.j)));
    await bad([{ orderType: 'TAKEAWAY', providerId: prov, price: 1000 }]); // سعر مزود لغير التوصيل
    await bad([{ orderType: 'DELIVERY', price: 1000 }, { orderType: 'DELIVERY', price: 1200 }]); // تكرار
    await bad([{ orderType: 'DELIVERY', providerId: prov, price: 1000 }, { orderType: 'DELIVERY', providerId: prov, price: 1200 }]);
    await bad([{ orderType: 'DELIVERY', providerId: NIL, price: 1000 }]); // مزود غير موجود
    await bad([{ orderType: 'DELIVERY', price: -1 }]);
    await bad([{ orderType: 'DELIVERY', price: 10.5 }]);
    await bad([{ orderType: 'CATERING', price: 1000 }]);
    await bad([{ orderType: 'TAKEAWAY', price: 1000 }], 404, NIL);
    // مزود منشأة أخرى ومنتجها
    const foreignProv = (await call('POST', '/admin/channels/providers', { name: 'غريب', markupBp: 0, commissionBp: 0 }, bearer(other.ownerToken))).j.id;
    await bad([{ orderType: 'DELIVERY', providerId: foreignProv, price: 1000 }]);
    await bad([{ orderType: 'TAKEAWAY', price: 1000 }], 404, other.productId);
    assert.equal((await call('GET', '/admin/channels/prices', undefined, O)).j.length, 0, 'الفاشل لا يغيّر شيئًا');
    // نفس نوع الطلب بمزودين مختلفين مسموح
    const p2 = (await call('POST', '/admin/channels/providers', { name: 'مزود 2', markupBp: 0, commissionBp: 0 }, O)).j.id;
    assert.equal((await putPrices(f.productId, [{ orderType: 'DELIVERY', providerId: prov, price: 1 }, { orderType: 'DELIVERY', providerId: p2, price: 2 }])).s, 200);
    await putPrices(f.productId, []);
  });

  it('B1: سعر الفرع: الإنشاء والتعديل والإيقاف والإزالة', async () => {
    const set = await bp(f.productId, { branchId: f.branchId, price: 1400 });
    assert.equal(set.s, 200, JSON.stringify(set.j));
    assert.equal(set.j.price, 1400);
    assert.equal(set.j.isAvailable, true);
    assert.equal((await bp(f.productId, { branchId: f.branchId, price: 1300 })).j.price, 1300);
    // إيقاف الصنف بلا سعر: يأخذ السعر الأساسي
    const off = await bp(f.productId, { branchId: f.branchId, isAvailable: false });
    assert.equal(off.j.price, 1150);
    assert.equal(off.j.isAvailable, false);
    // سعر null مع توفر = إزالة السعر الخاص
    const rm = await bp(f.productId, { branchId: f.branchId, price: null });
    assert.deepEqual(rm.j, { removed: true });
    assert.equal(await c.prisma.branchPrice.count({ where: { productId: f.productId } }), 0);
    // سعر صفر مسموح (صنف مجاني في فرع)
    assert.equal((await bp(f.productId, { branchId: f.branch2Id, price: 0 })).j.price, 0);
    assert.deepEqual((await bp(f.productId, { branchId: f.branch2Id, isAvailable: true })).j, { removed: true });
    const list = await call('GET', '/admin/menu/products', undefined, O);
    assert.equal(list.s, 200);
  });

  it('B2: سعر الفرع: التحقق والعزل والصلاحية', async () => {
    assert.equal((await bp(f.productId, { branchId: f.branchId, price: -5 })).s, 400);
    assert.equal((await bp(f.productId, { branchId: f.branchId, price: 9.5 })).s, 400);
    assert.equal((await bp(f.productId, { branchId: 'x', price: 100 })).s, 400);
    assert.equal((await bp(f.productId, { price: 100 })).s, 400);
    assert.equal((await bp(f.productId, { branchId: other.branchId, price: 100 })).s, 404, 'فرع منشأة أخرى');
    assert.equal((await bp(other.productId, { branchId: f.branchId, price: 100 })).s, 404, 'منتج منشأة أخرى');
    assert.equal((await bp(NIL, { branchId: f.branchId, price: 100 })).s, 404);
    assert.equal(await c.prisma.branchPrice.count({ where: { productId: f.productId } }), 0);
    const noPerm = await mk(['reports.view'], 'بلا منيو');
    assert.equal((await bp(f.productId, { branchId: f.branchId, price: 100 }, noPerm)).s, 403);
  });

  it('B3: مدير فرع: يعدّل سعر منتج في فرعه فقط ولا يلمس المنيو المركزي', async () => {
    const M = await mk(['menu.products'], 'مدير فرع 2', [f.branch2Id]);
    assert.equal((await bp(f.productId, { branchId: f.branch2Id, price: 1250 }, M)).s, 200);
    const outside = await bp(f.productId, { branchId: f.branchId, price: 1 }, M);
    assert.equal(outside.s, 403, JSON.stringify(outside.j));
    assert.equal(await c.prisma.branchPrice.count({ where: { productId: f.productId, branchId: f.branchId } }), 0);
    const central = await call('PUT', `/admin/menu/products/${f.productId}`, { name: 'تغيير مركزي', price: 1 }, M);
    assert.equal(central.s, 403, JSON.stringify(central.j));
    await bp(f.productId, { branchId: f.branch2Id, price: null });
  });

  it('X1: فحص السعر عند المزامنة: السعر الأساسي ثم سعر الفرع', async () => {
    assert.equal(await sell(1150), null, 'بالسعر الأساسي: لا تنبيه');
    const under = await sell(1000);
    assert.ok(under, 'أقل من الأساسي');
    assert.equal(under.amount, 150);
    assert.equal(under.branchId, f.branchId);
    await bp(f.productId, { branchId: f.branchId, price: 1400 });
    const dear = await sell(1150);
    assert.ok(dear, 'أقل من سعر الفرع');
    assert.equal(dear.amount, 250);
    assert.equal(await sell(1400), null);
    assert.equal(await sell(1600), null, 'الأعلى من المنيو لا ينبّه');
    await bp(f.productId, { branchId: f.branchId, price: null });
  });

  it('X2: سعر نوع الطلب يغلب سعر الفرع ولا يمسّ الأنواع الأخرى', async () => {
    await bp(f.productId, { branchId: f.branchId, price: 1400 });
    await putPrices(f.productId, [{ orderType: 'TAKEAWAY', price: 1300 }]);
    assert.equal(await sell(1300), null, 'سعر السفري 1300 يغلب سعر الفرع 1400');
    assert.equal((await sell(1200))?.amount, 100);
    // طلب محلي (DINE_IN) لا سعر خاصًا له: يعود لسعر الفرع
    assert.equal((await sell(1400, { type: 'DINE_IN' })), null);
    assert.equal((await sell(1300, { type: 'DINE_IN' }))?.amount, 100);
    await putPrices(f.productId, []);
    await bp(f.productId, { branchId: f.branchId, price: null });
  });

  it('X3: التوصيل: سعر المزود ثم سعر النوع ثم نسبة زيادة المزود', async () => {
    const del = (unit: number, providerId: string | null = prov) => sell(unit, { type: 'DELIVERY', deliveryProviderId: providerId });
    // زيادة المزود 10% على الأساسي 1150 = 1265
    assert.equal(await del(1265), null);
    assert.equal((await del(1264))?.amount, 1);
    // سعر نوع التوصيل العام يغلب النسبة
    await putPrices(f.productId, [{ orderType: 'DELIVERY', price: 1500 }]);
    assert.equal(await del(1500), null);
    assert.equal((await del(1265))?.amount, 235);
    // سعر المزود نفسه يغلب سعر النوع
    await putPrices(f.productId, [{ orderType: 'DELIVERY', price: 1500 }, { orderType: 'DELIVERY', providerId: prov, price: 1700 }]);
    assert.equal(await del(1700), null);
    assert.equal((await del(1500))?.amount, 200);
    // توصيل بلا مزود: سعر النوع فقط
    assert.equal(await del(1500, null), null);
    await putPrices(f.productId, []);
  });
});
