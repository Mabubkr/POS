/**
 * نسبة الهدر في الوصفة (التكلفة والخصم)، واستيراد الوصفات ومستويات الفروع من الإكسل.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';

describe('نسبة الهدر واستيراد الوصفات', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let meat: string, bun: string, bun2: string;

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    const mk = async (name: string, extra: Record<string, unknown> = {}) => {
      const r = await call('POST', '/admin/inventory/items', { name: `${name} ${f.tag}`, type: 'RAW', baseUnit: 'جم', supplyMode: 'WAREHOUSE', ...extra }, O);
      assert.equal(r.s, 201, JSON.stringify(r.j));
      return r.j.id as string;
    };
    meat = await mk('لحم');
    bun = await mk('خبز');
    bun2 = await mk('خبز كبير');
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('الهدر يُحفظ ويظهر في قائمة الوصفات', async () => {
    const put = await call('PUT', `/admin/inventory/recipes/${f.productId}`, { lines: [{ itemId: meat, quantity: '100', lossPct: '10' }] }, O);
    assert.equal(put.s, 200, JSON.stringify(put.j));
    const line = await c.prisma.recipeLine.findUnique({ where: { productId_itemId: { productId: f.productId, itemId: meat } } });
    assert.equal(Number(line!.lossPct), 10);
    const list = await call('GET', '/admin/inventory/recipes', undefined, O);
    const r = (list.j as any[]).find((x) => x.productId === f.productId);
    assert.equal(Number(r.lines[0].lossPct), 10);
  });

  it('يرفض نسبة هدر سالبة أو فوق 1000', async () => {
    for (const bad of ['-1', '1001']) {
      const r = await call('PUT', `/admin/inventory/recipes/${f.productId}`, { lines: [{ itemId: meat, quantity: '100', lossPct: bad }] }, O);
      assert.notEqual(r.s, 200, `lossPct=${bad}`);
    }
  });

  it('استيراد الوصفات: إضافة مكوّن وتحديثه وبدائله، وأخطاء الأسطر واضحة', async () => {
    const productName = (await c.prisma.product.findUnique({ where: { id: f.productId } }))!.name;
    const rows = [
      { product: productName, item: `خبز ${f.tag}`, quantity: '1', sub1: `خبز كبير ${f.tag}`, sub1Qty: '2' },
      { product: productName, item: `لحم ${f.tag}`, quantity: '150', lossPct: '20' },
      { product: 'منتج غير موجود', item: `لحم ${f.tag}`, quantity: '1' },
      { product: productName, item: `لحم ${f.tag}`, quantity: '0' },
      { product: productName, item: `لحم ${f.tag}`, quantity: '1', lossPct: '5000' },
    ];
    const r = await call('POST', '/admin/import/recipes', { rows }, O);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal(r.j.created, 1, 'الخبز جديد');
    assert.equal(r.j.updated, 1, 'اللحم موجود فتحدّث');
    assert.equal(r.j.errors.length, 3);

    const meatLine = await c.prisma.recipeLine.findUnique({ where: { productId_itemId: { productId: f.productId, itemId: meat } } });
    assert.equal(Number(meatLine!.quantity), 150);
    assert.equal(Number(meatLine!.lossPct), 20);
    const bunLine = await c.prisma.recipeLine.findUnique({
      where: { productId_itemId: { productId: f.productId, itemId: bun } }, include: { substitutes: true },
    });
    assert.equal(bunLine!.substitutes.length, 1);
    assert.equal(bunLine!.substitutes[0].itemId, bun2);
    assert.equal(Number(bunLine!.substitutes[0].quantity), 2);

    // إعادة الاستيراد بلا نسبة هدر لا تمسّ النسبة المحفوظة
    const again = await call('POST', '/admin/import/recipes', { rows: [{ product: productName, item: `لحم ${f.tag}`, quantity: '160' }] }, O);
    assert.equal(again.j.updated, 1, JSON.stringify(again.j));
    const m2 = await c.prisma.recipeLine.findUnique({ where: { productId_itemId: { productId: f.productId, itemId: meat } } });
    assert.equal(Number(m2!.lossPct), 20);
    assert.equal(Number(m2!.quantity), 160);
  });

  it('استيراد مستويات الفروع: إنشاء وتحديث وحذف، ورفض المورّد المباشر والحد الأعلى الأصغر', async () => {
    const direct = await call('POST', '/admin/inventory/items', { name: `ورق ${f.tag}`, type: 'PACKAGING', baseUnit: 'حبة', supplyMode: 'SUPPLIER' }, O);
    assert.equal(direct.s, 201, JSON.stringify(direct.j));
    const branch = (await c.prisma.branch.findUnique({ where: { id: f.branchId } }))!.name;
    const key = { branchId_itemId: { branchId: f.branchId, itemId: meat } };

    const r1 = await call('POST', '/admin/import/parLevels', {
      rows: [
        { branch, item: `لحم ${f.tag}`, minQty: '100', maxQty: '500' },
        { branch, item: `ورق ${f.tag}`, minQty: '1', maxQty: '5' },
        { branch, item: `خبز ${f.tag}`, minQty: '9', maxQty: '3' },
        { branch: 'فرع وهمي', item: `لحم ${f.tag}`, minQty: '1', maxQty: '2' },
      ],
    }, O);
    assert.equal(r1.s, 201, JSON.stringify(r1.j));
    assert.equal(r1.j.created, 1);
    assert.equal(r1.j.errors.length, 3);
    assert.equal(Number((await c.prisma.parLevel.findUnique({ where: key }))!.maxQty), 500);

    const r2 = await call('POST', '/admin/import/parLevels', { rows: [{ branch, item: `لحم ${f.tag}`, minQty: '200', maxQty: '900' }] }, O);
    assert.equal(r2.j.updated, 1, JSON.stringify(r2.j));
    assert.equal(Number((await c.prisma.parLevel.findUnique({ where: key }))!.minQty), 200);

    const r3 = await call('POST', '/admin/import/parLevels', { rows: [{ branch, item: `لحم ${f.tag}` }] }, O);
    assert.equal(r3.j.errors.length, 0, JSON.stringify(r3.j));
    assert.equal(await c.prisma.parLevel.findUnique({ where: key }), null, 'الحدّان الفارغان يحذفان المستوى');
  });

  it('استيراد الأصناف يقبل الصلاحية ومصدر التوريد ويرفض القيم الخاطئة', async () => {
    const r = await call('POST', '/admin/import/inventoryItems', {
      rows: [
        { name: `زيت ${f.tag}`, baseUnit: 'مل', shelfLifeDays: '30', supplyMode: 'المورّد' },
        { name: `ملح ${f.tag}`, baseUnit: 'جم', shelfLifeDays: 'abc' },
        { name: `فلفل ${f.tag}`, baseUnit: 'جم', supplyMode: 'غير معروف' },
      ],
    }, O);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal(r.j.created, 1);
    assert.equal(r.j.errors.length, 2);
    const it = await c.prisma.inventoryItem.findFirst({ where: { companyId: f.companyId, name: `زيت ${f.tag}` } });
    assert.equal(it!.shelfLifeDays, 30);
    assert.equal(it!.supplyMode, 'SUPPLIER');
  });
});
