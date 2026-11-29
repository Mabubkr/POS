/**
 * تكلفة القناة (استيكر المزوّد لكل صنف، كيس التوصيل لكل طلب) وبدائل الوصفة بالأولوية:
 * ما يُخصم من المخزون عند البيع، وأثره على تكلفة التقارير.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { cleanup, client, Ctx, Fixture, paidOrder, seed, shift, startApp } from './helpers';
import { StockService } from '../src/inventory/stock.service';
import { aggregateSql } from '../src/reports/engine';

describe('تكلفة القناة وبدائل الوصفة', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let s: ReturnType<typeof shift>;
  let stock: StockService;
  const it_ = {} as Record<'cupA' | 'cupB' | 'sticker' | 'bag', string>;
  let providerId = '';

  const push = async (o: Record<string, unknown>) => {
    const r = (await call('POST', '/sync/push', { shifts: [], orders: [o] }, f.deviceHeaders)).j.orders[0];
    assert.equal(r.result, 'accepted', JSON.stringify(r));
    await stock.processOrder(o.id as string);
  };
  /** ما خُصم في الطلب لكل صنف مخزون (كمية موجبة) */
  const used = async (orderId: string) => {
    const ms = await c.prisma.stockMovement.findMany({ where: { refType: 'ORDER', refId: orderId, type: 'SALE' } });
    return Object.fromEntries(ms.map((m) => [Object.entries(it_).find(([, id]) => id === m.itemId)?.[0] ?? m.itemId, -Number(m.quantity)]));
  };
  const setLevel = (itemId: string, qty: number) => c.prisma.stockLevel.upsert({
    where: { itemId_branchId: { itemId, branchId: f.branchId } },
    create: { itemId, branchId: f.branchId, quantity: qty, value: qty * 100, lastCost: 100 },
    update: { quantity: qty, value: qty * 100 },
  });
  const order = (extra: Record<string, unknown> = {}, qty = 1) => {
    const o = paidOrder(f, s.id, { extra });
    o.items[0].quantity = qty;
    return { ...o, orderNumber: Math.floor(Math.random() * 90000) + 10000 };
  };

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    stock = c.app.get(StockService);
    s = shift(f);
    await call('POST', '/sync/push', { shifts: [s], orders: [] }, f.deviceHeaders);
    for (const [k, name] of [['cupA', 'كوب أبيض'], ['cupB', 'كوب بني'], ['sticker', 'استيكر المزوّد'], ['bag', 'كيس توصيل']] as const) {
      const it = await c.prisma.inventoryItem.create({ data: { companyId: f.companyId, name: `${name} ${f.tag}`, baseUnit: 'حبة' } });
      it_[k] = it.id;
    }
    providerId = (await c.prisma.deliveryProvider.create({ data: { companyId: f.companyId, name: `مزوّد ${f.tag}` } })).id;
    // الوصفة: كوب أبيض، وبديله الكوب البني
    await stock.setRecipe(f.companyId, f.productId, [{ itemId: it_.cupA, quantity: '1', substitutes: [{ itemId: it_.cupB, quantity: '1' }] }]);
    const H = { Authorization: `Bearer ${f.ownerToken}` };
    const add = (b: Record<string, unknown>) => call('POST', '/admin/channels/costs', b, H);
    assert.equal((await add({ orderType: 'DELIVERY', providerId, productId: f.productId, itemId: it_.sticker, quantity: '1', per: 'ITEM' })).s, 201);
    assert.equal((await add({ orderType: 'DELIVERY', itemId: it_.bag, quantity: '1', per: 'ORDER', note: 'كيس لكل طلب' })).s, 201);
  });
  after(async () => {
    await c.prisma.channelCost.deleteMany({ where: { companyId: f.companyId } });
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('الوصفة تُحفظ ببدائلها وتعود مرتبة', async () => {
    const r = await stock.recipeWithCost(f.companyId, f.productId);
    assert.equal(r.lines.length, 1);
    assert.deepEqual(r.lines[0].substitutes.map((x) => [x.itemId, x.priority]), [[it_.cupB, 1]]);
  });

  it('الأساسي متوفر: يُخصم الأساسي، ولا تكلفة قناة لطلب السفري', async () => {
    await setLevel(it_.cupA, 5);
    await setLevel(it_.cupB, 5);
    // رصيد بتكلفة 1.00 ر.س للوحدة حتى يكون للاستيكر والكيس تكلفة في التقارير
    await setLevel(it_.sticker, 50);
    await setLevel(it_.bag, 50);
    const o = order();
    await push(o);
    assert.deepEqual(await used(o.id), { cupA: 1 });
  });

  it('الأساسي لا يكفي: يُخصم البديل', async () => {
    await setLevel(it_.cupA, 1);
    const o = order({}, 2);
    await push(o);
    assert.deepEqual(await used(o.id), { cupB: 2 });
  });

  it('لا يكفي الأساسي ولا البديل: يُخصم الأساسي (رصيد سالب)', async () => {
    await setLevel(it_.cupA, 0);
    await setLevel(it_.cupB, 0);
    const o = order();
    await push(o);
    assert.deepEqual(await used(o.id), { cupA: 1 });
  });

  it('توصيل عبر المزوّد: استيكر لكل وحدة، وكيس واحد للطلب', async () => {
    await setLevel(it_.cupA, 10);
    const o = order({ type: 'DELIVERY', deliveryProviderId: providerId }, 3);
    await push(o);
    assert.deepEqual(await used(o.id), { cupA: 3, sticker: 3, bag: 1 });
  });

  it('توصيل بلا مزوّد: الكيس فقط (الاستيكر قاعدة المزوّد)', async () => {
    const o = order({ type: 'DELIVERY' }, 2);
    await push(o);
    assert.deepEqual(await used(o.id), { cupA: 2, bag: 1 });
  });

  it('التقارير: تكلفة الوحدة عبر المزوّد = الوصفة + الاستيكر', async () => {
    const today = new Date(); const from = new Date(today.getTime() - 3 * 86400_000); const to = new Date(today.getTime() + 86400_000);
    const q = aggregateSql({ fact: 'line', dims: ['typeKey', 'providerId'], measures: ['qty', 'cost'], raw: true }, { companyId: f.companyId, from, to, branchIds: null, includeRefunds: false } as never);
    const rows = await c.prisma.$queryRaw<Record<string, unknown>[]>(q.sql);
    const unit = (type: string, pid: string | null) => {
      const r = rows.find((x) => x.typeKey === type && (x.providerId ?? null) === pid)!;
      return Number(r.cost) / Number(r.qty);
    };
    const take = unit('TAKEAWAY', null), viaProvider = unit('DELIVERY', providerId), plain = unit('DELIVERY', null);
    // متوسط تكلفة كل مكوّن 1.00 ر.س (100 هللة) في الاختبار
    assert.ok(Math.abs(viaProvider - take - 100) < 1, `provider ${viaProvider} vs takeaway ${take}`);
    assert.ok(Math.abs(plain - take) < 1, 'الكيس لكل طلب لا يُوزّع على الأصناف');
  });

  it('رفض الإدخال الخاطئ: مزوّد لغير التوصيل، وتكرار نفس القاعدة', async () => {
    const H = { Authorization: `Bearer ${f.ownerToken}` };
    const bad = await call('POST', '/admin/channels/costs', { orderType: 'TAKEAWAY', providerId, itemId: it_.bag, quantity: '1', per: 'ITEM' }, H);
    assert.equal(bad.s, 400);
    const dup = await call('POST', '/admin/channels/costs', { orderType: 'DELIVERY', itemId: it_.bag, quantity: '2', per: 'ORDER' }, H);
    assert.equal(dup.s, 400);
    const list = await call('GET', '/admin/channels/costs', undefined, H);
    assert.equal(list.j.length, 2);
    assert.ok(list.j.every((r: { itemName: string }) => r.itemName));
  });
});

void randomUUID;
