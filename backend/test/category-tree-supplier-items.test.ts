/**
 * مجموعات الخامات على مستويين (أب › ابن) + ربط الأصناف بالموردين.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';

describe('مجموعات الخامات الشجرية وربط المورد بالأصناف', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let parentId: string, childId: string;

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

  it('ينشئ مجموعة رئيسية ثم فرعية تحتها', async () => {
    const p = await call('POST', '/admin/inventory/categories', { name: `لحوم ${f.tag}` }, O);
    assert.equal(p.s, 201);
    parentId = p.j.id;
    const ch = await call('POST', '/admin/inventory/categories', { name: `دجاج ${f.tag}`, parentId }, O);
    assert.equal(ch.s, 201);
    childId = ch.j.id;
    assert.equal(ch.j.parentId, parentId);
  });

  it('يمنع ثلاثة مستويات وأن تكون المجموعة أبًا لنفسها', async () => {
    const deep = await call('POST', '/admin/inventory/categories', { name: `صدور ${f.tag}`, parentId: childId }, O);
    assert.equal(deep.s, 400);
    const self = await call('PUT', `/admin/inventory/categories/${parentId}`, { name: `لحوم ${f.tag}`, parentId }, O);
    assert.equal(self.s, 400);
    // مجموعة لها فروع لا تُنقل تحت غيرها
    const other = await call('POST', '/admin/inventory/categories', { name: `خضار ${f.tag}` }, O);
    const mv = await call('PUT', `/admin/inventory/categories/${parentId}`, { name: `لحوم ${f.tag}`, parentId: other.j.id }, O);
    assert.equal(mv.s, 400);
  });

  it('القائمة مرتبة كشجرة وبها level وpath', async () => {
    const r = await call('GET', '/admin/inventory/categories', undefined, O);
    assert.equal(r.s, 200);
    const rows = r.j.filter((x: any) => x.name.endsWith(f.tag));
    const iP = rows.findIndex((x: any) => x.id === parentId);
    const iC = rows.findIndex((x: any) => x.id === childId);
    assert.equal(iC, iP + 1, 'الفرع يلي أبيه مباشرة');
    assert.equal(rows[iP].level, 0);
    assert.equal(rows[iC].level, 1);
    assert.equal(rows[iC].path, `لحوم ${f.tag} › دجاج ${f.tag}`);
  });

  it('تعديل الفرع دون parentId يحفظ أبيه، وnull يجعله رئيسيًا', async () => {
    const keep = await call('PUT', `/admin/inventory/categories/${childId}`, { name: `دجاج ${f.tag}` }, O);
    assert.equal(keep.s, 200);
    assert.equal(keep.j.parentId, parentId);
    const top = await call('PUT', `/admin/inventory/categories/${childId}`, { name: `دجاج ${f.tag}`, parentId: null }, O);
    assert.equal(top.j.parentId, null);
    await call('PUT', `/admin/inventory/categories/${childId}`, { name: `دجاج ${f.tag}`, parentId }, O);
  });

  it('أب غير موجود يرفض', async () => {
    const r = await call('POST', '/admin/inventory/categories', { name: `س ${f.tag}`, parentId: '00000000-0000-4000-8000-000000000000' }, O);
    assert.equal(r.s, 400);
  });

  let supplierId: string, i1: string, i2: string;

  it('يربط أصناف بمورد ويقرأها ويستبدلها', async () => {
    const s = await c.prisma.supplier.create({ data: { companyId: f.companyId, name: `مورد ${f.tag}` } });
    supplierId = s.id;
    i1 = (await c.prisma.inventoryItem.create({ data: { companyId: f.companyId, name: `ص1 ${f.tag}`, baseUnit: 'كجم' } })).id;
    i2 = (await c.prisma.inventoryItem.create({ data: { companyId: f.companyId, name: `ص2 ${f.tag}`, baseUnit: 'كجم' } })).id;

    const put = await call('PUT', `/admin/inventory/suppliers/${supplierId}/items`, {
      items: [{ itemId: i1, supplierSku: ' A-1 ', isPreferred: true }, { itemId: i2 }, { itemId: i1 }],
    }, O);
    assert.equal(put.s, 200);
    assert.equal(put.j.count, 2, 'المكرر يُهمَل');

    const list = await call('GET', '/admin/inventory/supplier-items', undefined, O);
    const mine = list.j.filter((x: any) => x.supplierId === supplierId);
    assert.equal(mine.length, 2);
    const row1 = mine.find((x: any) => x.itemId === i1);
    assert.equal(row1.supplierSku, 'A-1');
    assert.equal(row1.isPreferred, true);

    const re = await call('PUT', `/admin/inventory/suppliers/${supplierId}/items`, { items: [{ itemId: i2 }] }, O);
    assert.equal(re.j.count, 1);
    const after2 = (await call('GET', '/admin/inventory/supplier-items', undefined, O)).j.filter((x: any) => x.supplierId === supplierId);
    assert.deepEqual(after2.map((x: any) => x.itemId), [i2]);
  });

  it('يرفض صنفًا غير موجود أو مورّدًا غريبًا', async () => {
    const bad = await call('PUT', `/admin/inventory/suppliers/${supplierId}/items`, { items: [{ itemId: '00000000-0000-4000-8000-000000000000' }] }, O);
    assert.equal(bad.s, 400);
    const nf = await call('PUT', '/admin/inventory/suppliers/00000000-0000-4000-8000-000000000000/items', { items: [] }, O);
    assert.equal(nf.s, 404);
  });
});
