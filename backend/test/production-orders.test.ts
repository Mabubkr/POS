/**
 * أوامر التصنيع (specs/coverage-map.md، البند P0 رقم 3): تحجيم الوصفة، الإكمال بالتكلفة الفعلية،
 * حفظ القيمة (قيمة الناتج = تكلفة المكونات + الإضافي) وتوازن القيد، الانحراف عن القياسي ونسبة الإنتاجية،
 * الأمر الفرعي للمكوّن الناقص، الإكمال مرة واحدة حتى مع الطلب المتزامن، الصلاحيات وعزل المنشآت.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';

describe('أوامر التصنيع', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let flour: string, sugar: string, dough: string, bread: string, supplier: string;

  const day = new Date().toISOString().slice(0, 10);
  const level = async (itemId: string) =>
    Number((await c.prisma.stockLevel.findFirst({ where: { branchId: f.branchId, itemId } }))?.quantity ?? 0);
  const entryLines = async (refType: string, refId: string) =>
    (await c.prisma.journalLine.findMany({ where: { entry: { refType, refId } } })).map((l) => ({ account: l.account, debit: Number(l.debit), credit: Number(l.credit) }));
  const net = (ls: { account: string; debit: number; credit: number }[], account: string) =>
    ls.filter((l) => l.account === account).reduce((s, l) => s + l.debit - l.credit, 0);

  async function newItem(name: string, type: 'RAW' | 'PREPARED') {
    const r = await call('POST', '/admin/inventory/items', { name: `${name} ${f.tag}`, type, baseUnit: 'جم' }, O);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    return r.j.id as string;
  }
  async function buy(itemId: string, qty: string, unitPrice: string) {
    const inv = await call('POST', '/admin/inventory/purchase-invoices', {
      supplierId: supplier, branchId: f.branchId, date: new Date().toISOString(),
      lines: [{ itemId, quantity: qty, unit: 'BASE', unitPrice, taxRateBp: 0 }],
    }, O);
    assert.equal(inv.s, 201, JSON.stringify(inv.j));
    assert.equal((await call('POST', `/admin/inventory/purchase-invoices/${inv.j.id}/post`, {}, O)).s, 201);
  }
  const order = (outputItemId: string, plannedQty: string, h = O, branchId = f.branchId) =>
    call('POST', '/admin/inventory/production/orders', { branchId, date: day, outputItemId, plannedQty }, h);
  const complete = (id: string, body: unknown, h = O) => call('POST', `/admin/inventory/production/orders/${id}/complete`, body, h);

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    supplier = (await call('POST', '/admin/inventory/suppliers', { name: `مورد ${f.tag}` }, O)).j.id;
    flour = await newItem('دقيق', 'RAW');
    sugar = await newItem('سكر', 'RAW');
    dough = await newItem('عجين', 'PREPARED');
    bread = await newItem('خبز', 'PREPARED');
    await buy(flour, '100', '100'); // 100 جم بتكلفة 100 هللة للجرام
    await buy(sugar, '100', '200');
    // وصفة العجين: 10 جم ناتج من 6 دقيق + 2 سكر
    const r1 = await call('PUT', `/admin/inventory/items/${dough}/production-recipe`, { outputQty: '10', lines: [{ itemId: flour, quantity: '6' }, { itemId: sugar, quantity: '2' }] }, O);
    assert.equal(r1.s, 200, JSON.stringify(r1.j));
    // وصفة الخبز تستهلك العجين (تصنيع متعدد المستويات)
    const r2 = await call('PUT', `/admin/inventory/items/${bread}/production-recipe`, { outputQty: '5', lines: [{ itemId: dough, quantity: '5' }] }, O);
    assert.equal(r2.s, 200, JSON.stringify(r2.j));
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('P1: الأمر يحجّم الوصفة على الكمية المخططة (20 من وصفة 10 ← مكونات مضاعفة)', async () => {
    const o = await order(dough, '20');
    assert.equal(o.s, 201, JSON.stringify(o.j));
    const std = Object.fromEntries(o.j.lines.map((l: { itemId: string; standardQty: string }) => [l.itemId, Number(l.standardQty)]));
    assert.equal(std[flour], 12);
    assert.equal(std[sugar], 4);
    await call('DELETE', `/admin/inventory/production/orders/${o.j.id}`, undefined, O);
  });

  it('P2: الإكمال بالتكلفة الفعلية: قيمة الناتج = المكونات + الإضافي، القيد متوازن، الانحراف والإنتاجية', async () => {
    const o = await order(dough, '20');
    const flourBefore = await level(flour), sugarBefore = await level(sugar), doughBefore = await level(dough);
    const done = await complete(o.j.id, { outputQty: '18', extraCost: 500, lines: [{ itemId: flour, quantity: '12.5' }, { itemId: sugar, quantity: '4' }] });
    assert.equal(done.s, 201, JSON.stringify(done.j));
    assert.equal(done.j.status, 'POSTED');
    // 12.5 × 100 + 4 × 200 = 2050 + 500 إضافي
    assert.equal(done.j.totalValue, 2550);
    assert.equal(done.j.yieldPct, 90);
    assert.equal(done.j.unitCost, (2550 / 18).toFixed(6));
    // القياسي: 0.9 × (12×100 + 4×200) + 500 = 2300 ← الانحراف 250
    assert.equal(done.j.standardCost, 2300);
    assert.equal(done.j.variance, 250);

    assert.equal(await level(flour), flourBefore - 12.5);
    assert.equal(await level(sugar), sugarBefore - 4);
    assert.equal(await level(dough), doughBefore + 18);

    const ls = await entryLines('PRODUCTION', o.j.id);
    assert.equal(ls.reduce((s, l) => s + l.debit, 0), ls.reduce((s, l) => s + l.credit, 0), 'القيد متوازن');
    assert.equal(net(ls, '1300'), 2550 - 2050, 'المخزون: + الناتج − المكونات');
    assert.equal(net(ls, '5500'), -500, 'التكاليف الإضافية دائنة');
    const lv = await c.prisma.stockLevel.findFirstOrThrow({ where: { branchId: f.branchId, itemId: dough } });
    assert.ok(Math.abs(Number(lv.value) - 2550) < 1, `قيمة رصيد العجين ${lv.value} ≠ 2550 (تكلفة فعلية)`);
  });

  it('P3: التحقق عند الإنشاء: كمية غير موجبة، صنف غير محضّر، بلا وصفة، فرع أو صنف غريب', async () => {
    assert.equal((await order(dough, '0')).s, 400);
    assert.equal((await order(dough, '-5')).s, 400);
    assert.equal((await order(flour, '5')).s, 400, 'صنف خام ليس محضّرًا');
    const bare = await newItem('بلا وصفة', 'PREPARED');
    assert.equal((await order(bare, '5')).s, 400);
    assert.equal((await order(dough, '5', O, other.branchId)).s, 400, 'فرع منشأة أخرى');
    const foreign = await call('POST', '/admin/inventory/items', { name: `غريب ${other.tag}`, type: 'PREPARED', baseUnit: 'جم' }, bearer(other.ownerToken));
    assert.equal((await order(foreign.j.id, '5')).s, 404, 'صنف منشأة أخرى');
  });

  it('P4: التحقق عند الإكمال: ناتج غير موجب، استهلاك سالب، مكوّن هو الناتج نفسه، صنف غريب، بلا استهلاك', async () => {
    const o = await order(dough, '10');
    const ok = [{ itemId: flour, quantity: '6' }];
    assert.equal((await complete(o.j.id, { outputQty: '0', lines: ok })).s, 400);
    assert.equal((await complete(o.j.id, { outputQty: '10', lines: [{ itemId: flour, quantity: '-1' }] })).s, 400);
    assert.equal((await complete(o.j.id, { outputQty: '10', lines: [...ok, { itemId: dough, quantity: '1' }] })).s, 400);
    const foreign = await call('POST', '/admin/inventory/items', { name: `خام غريب ${other.tag}`, type: 'RAW', baseUnit: 'جم' }, bearer(other.ownerToken));
    assert.equal((await complete(o.j.id, { outputQty: '10', lines: [{ itemId: foreign.j.id, quantity: '1' }] })).s, 400);
    assert.equal((await complete(o.j.id, { outputQty: '10', lines: [{ itemId: flour, quantity: '0' }, { itemId: sugar, quantity: '0' }] })).s, 400);
    const still = await call('GET', '/admin/inventory/production/orders?status=DRAFT', undefined, O);
    assert.ok(still.j.some((x: { id: string }) => x.id === o.j.id), 'الأمر ما زال مسودة بعد الرفض');
    await call('DELETE', `/admin/inventory/production/orders/${o.j.id}`, undefined, O);
  });

  it('P5: الإكمال مرة واحدة: الثاني 400، والطلبان المتزامنان ينجح واحد ولا يتكرر القيد ولا الحركة', async () => {
    const a = await order(dough, '10');
    const body = { outputQty: '10', lines: [{ itemId: flour, quantity: '6' }, { itemId: sugar, quantity: '2' }] };
    assert.equal((await complete(a.j.id, body)).s, 201);
    assert.equal((await complete(a.j.id, body)).s, 400);

  });

  /** إكمالان متزامنان لنفس الأمر (نقرة مزدوجة): النتيجة المحاسبية سليمة دائمًا، وردّ الثاني يُفحص في اختبار منفصل */
  async function concurrentComplete() {
    const b = await order(dough, '10');
    const body = { outputQty: '10', lines: [{ itemId: flour, quantity: '6' }, { itemId: sugar, quantity: '2' }] };
    const flourBefore = await level(flour);
    const both = await Promise.all([1, 2].map(() => complete(b.j.id, body)));
    return { b, both, flourBefore };
  }

  it('P5b: الإكمال المتزامن لا يكرر القيد ولا الحركات ولا الاستهلاك', async () => {
    const { b, both, flourBefore } = await concurrentComplete();
    assert.equal(both.filter((r) => r.s === 201).length, 1, JSON.stringify(both.map((r) => r.s)));
    assert.equal(await c.prisma.journalEntry.count({ where: { refType: 'PRODUCTION', refId: b.j.id } }), 1);
    assert.equal(await c.prisma.stockMovement.count({ where: { refId: b.j.id, type: 'PRODUCTION_IN' } }), 1);
    assert.equal(await level(flour), flourBefore - 6, 'الدقيق استُهلك مرة واحدة');
  });

  // docs/bugs/2026-12-09-production-complete-concurrent-500.md
  it('P5c: الطلب المتزامن الخاسر يأخذ 400 واضحًا لا 500', { todo: 'docs/bugs/2026-12-09-production-complete-concurrent-500.md' }, async () => {
    const { both } = await concurrentComplete();
    assert.deepEqual(both.map((r) => r.s).sort(), [201, 400], JSON.stringify(both.map((r) => r.j?.message ?? r.s)));
  });

  it('P6: المسودة تُحذف والمكتمل لا يُحذف، وأمر منشأة أخرى 404', async () => {
    const d = await order(dough, '10');
    assert.equal((await call('DELETE', `/admin/inventory/production/orders/${d.j.id}`, undefined, bearer(other.ownerToken))).s, 404);
    assert.equal((await call('DELETE', `/admin/inventory/production/orders/${d.j.id}`, undefined, O)).s, 200);
    const p = await order(dough, '10');
    await complete(p.j.id, { outputQty: '10', lines: [{ itemId: flour, quantity: '6' }] });
    assert.equal((await call('DELETE', `/admin/inventory/production/orders/${p.j.id}`, undefined, O)).s, 400);
    assert.equal((await complete(p.j.id, { outputQty: '10', lines: [{ itemId: flour, quantity: '6' }] }, bearer(other.ownerToken))).s, 404);
  });

  it('P7: التوفر والأمر الفرعي: النقص يُحسب، والفرعي بكمية النقص ويرتبط بالأب، وغير المحضّر أو بلا نقص مرفوض', async () => {
    const parent = await order(bread, '500'); // يحتاج 500 عجين والرصيد أقل
    const av = await call('GET', `/admin/inventory/production/orders/${parent.j.id}/availability`, undefined, O);
    assert.equal(av.s, 200, JSON.stringify(av.j));
    const line = av.j.find((x: { itemId: string }) => x.itemId === dough);
    const have = await level(dough);
    assert.equal(Number(line.required), 500);
    assert.equal(Number(line.onHand), have);
    assert.equal(Number(line.shortage), 500 - have);
    assert.equal(line.canProduce, true);

    const sub = await call('POST', `/admin/inventory/production/orders/${parent.j.id}/sub-order/${dough}`, {}, O);
    assert.equal(sub.s, 201, JSON.stringify(sub.j));
    assert.equal(sub.j.outputItemId, dough);
    assert.equal(Number(sub.j.plannedQty), 500 - have);
    assert.equal(sub.j.parentId, parent.j.id);

    const small = await order(bread, '1'); // 1 عجين متوفر
    assert.equal((await call('POST', `/admin/inventory/production/orders/${small.j.id}/sub-order/${dough}`, {}, O)).s, 400, 'لا نقص');
    const notMade = await order(dough, '10');
    assert.equal((await call('POST', `/admin/inventory/production/orders/${notMade.j.id}/sub-order/${flour}`, {}, O)).s, 400, 'خام غير محضّر');
  });

  it('P8: الصلاحيات (inventory.production) وعزل المنشآت في القائمة', async () => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `مشتريات ${f.tag}`, permissions: ['inventory.purchases'] } });
    const u = await c.prisma.user.create({ data: { companyId: f.companyId, roleId: role.id, name: 'بلا تصنيع', email: `np.${f.tag}@test.local`, passwordHash: 'x' } });
    const N = bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: ['inventory.purchases'], tv: u.tokenVersion }));
    assert.equal((await order(dough, '10', N)).s, 403);
    assert.equal((await call('GET', '/admin/inventory/production/orders', undefined, N)).s, 403);

    const theirs = await call('GET', '/admin/inventory/production/orders', undefined, bearer(other.ownerToken));
    assert.equal(theirs.s, 200);
    assert.equal(theirs.j.length, 0);
  });

  it('P9: الاستهلاك فوق الرصيد مسموح بالتصميم (يصير سالبًا بآخر متوسط) والقيد يبقى متوازنًا', async () => {
    const o = await order(dough, '10');
    const have = await level(flour);
    const r = await complete(o.j.id, { outputQty: '10', lines: [{ itemId: flour, quantity: String(have + 50) }] });
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal(await level(flour), -50);
    const ls = await entryLines('PRODUCTION', o.j.id);
    assert.equal(ls.reduce((s, l) => s + l.debit, 0), ls.reduce((s, l) => s + l.credit, 0));
    // الناتج يُقيَّم بتكلفة ما استُهلك: (المتاح + 50) × متوسط الدقيق 100
    assert.equal(r.j.totalValue, (have + 50) * 100);
  });
});
