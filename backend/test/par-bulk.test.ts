/**
 * مستويات الفروع بالجملة: نسخ لعدة فروع، ملء الفراغ دون المساس بما ضُبط يدويًا، والاقتراح من الاستهلاك.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';

describe('مستويات الفروع بالجملة', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let a: string, b: string;
  let b2: string, b3: string;

  const par = async (branchId: string, itemId: string) => {
    const p = await c.prisma.parLevel.findUnique({ where: { branchId_itemId: { branchId, itemId } } });
    return p ? [Number(p.minQty), Number(p.maxQty)] : null;
  };

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    const mk = async (name: string) => {
      const r = await call('POST', '/admin/inventory/items', { name: `${name} ${f.tag}`, type: 'RAW', baseUnit: 'جم', supplyMode: 'WAREHOUSE' }, O);
      assert.equal(r.s, 201, JSON.stringify(r.j));
      return r.j.id as string;
    };
    a = await mk('حليب');
    b = await mk('سكر');
    b2 = f.branchId;
    b3 = f.branch2Id;
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  const rows = (min: string, max: string) => [a, b].map((itemId) => ({ itemId, minQty: min, maxQty: max }));

  it('نفس المستويات لعدة فروع: تُملأ الفراغات ولا يُمسّ ما ضُبط يدويًا ما لم يُطلب الاستبدال', async () => {
    const manual = await call('PUT', `/admin/supply/par-levels/${b2}`, { rows: [{ itemId: a, minQty: '7', maxQty: '9' }] }, O);
    assert.equal(manual.s, 200, JSON.stringify(manual.j));

    const fill = await call('POST', '/admin/supply/par-levels/bulk', { branchIds: [b2, b3], rows: rows('100', '500') }, O);
    assert.equal(fill.s, 201, JSON.stringify(fill.j));
    assert.deepEqual([fill.j.branches, fill.j.items, fill.j.written], [2, 2, 3], '4 خانات منها 1 مضبوطة يدويًا');
    assert.deepEqual(await par(b2, a), [7, 9], 'المضبوط يدويًا باقٍ');
    assert.deepEqual(await par(b2, b), [100, 500]);
    assert.deepEqual(await par(b3, a), [100, 500]);

    const over = await call('POST', '/admin/supply/par-levels/bulk', { branchIds: [b2, b3], rows: rows('200', '800'), overwrite: true }, O);
    assert.equal(over.s, 201, JSON.stringify(over.j));
    assert.equal(over.j.written, 4);
    assert.deepEqual(await par(b2, a), [200, 800]);
  });

  it('يرفض حدًا أعلى أقل من الأدنى، وفرعًا أو صنفًا من خارج الشركة', async () => {
    assert.equal((await call('POST', '/admin/supply/par-levels/bulk', { branchIds: [b2], rows: rows('500', '100') }, O)).s, 400);
    const ghost = '00000000-0000-4000-8000-000000000000';
    assert.notEqual((await call('POST', '/admin/supply/par-levels/bulk', { branchIds: [ghost], rows: rows('1', '2') }, O)).s, 201);
    assert.notEqual((await call('POST', '/admin/supply/par-levels/bulk', { branchIds: [b2], rows: [{ itemId: ghost, minQty: '1', maxQty: '2' }] }, O)).s, 201);
  });

  it('الاقتراح من الاستهلاك: الصنف الذي لا استهلاك له يُترك، ولا يُستبدل المضبوط إلا بطلب', async () => {
    await c.prisma.stockMovement.create({
      data: {
        companyId: f.companyId, branchId: b3, itemId: a, type: 'SALE', quantity: '-2800', unitCost: '0', value: '0',
        qtyAfter: '0', valueAfter: '0', refType: 'ORDER', refId: f.ownerId,
      },
    });
    const auto = await call('POST', '/admin/supply/par-levels/auto', { branchIds: [b3], minDays: 2, maxDays: 5, overwrite: true }, O);
    assert.equal(auto.s, 201, JSON.stringify(auto.j));
    assert.equal(auto.j.written, 1);
    assert.deepEqual(await par(b3, a), [200, 500], '2800/28 = 100 يوميًا');
    assert.deepEqual(await par(b3, b), [200, 800], 'لا استهلاك للسكر فيبقى كما هو');
    assert.equal((await call('POST', '/admin/supply/par-levels/auto', { branchIds: [b3], minDays: 5, maxDays: 2 }, O)).s, 400);
  });
});
