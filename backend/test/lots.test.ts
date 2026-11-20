/**
 * الدفعات والصرف بالأقرب انتهاءً: المستودع يستلم دفعات بتواريخ مختلفة،
 * والرصيد يُنسب لأحدث الواردات، والصرف يأخذ الأقرب انتهاءً ويُورّث تاريخه للفرع،
 * وتقرير الصلاحية يعرض ما ينتهي قريبًا بقيمته.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { Fx } from '../src/inventory/fx';
import { pickFefo, sortFefo } from '../src/inventory/lots';

const inDays = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

describe('الدفعات وتاريخ الانتهاء', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let milk: string, supplier: string, warehouse: string;

  const buy = async (qty: string, expiryDate?: string) => {
    const inv = await call('POST', '/admin/inventory/purchase-invoices', {
      supplierId: supplier, branchId: warehouse, date: new Date().toISOString(),
      lines: [{ itemId: milk, quantity: qty, unit: 'BASE', unitPrice: '1', taxRateBp: 0, ...(expiryDate ? { expiryDate } : {}) }],
    }, O);
    assert.equal(inv.s, 201, JSON.stringify(inv.j));
    const p = await call('POST', `/admin/inventory/purchase-invoices/${inv.j.id}/post`, {}, O);
    assert.equal(p.s, 201, JSON.stringify(p.j));
  };

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    warehouse = f.branch2Id;
    await c.prisma.branch.update({ where: { id: warehouse }, data: { locationType: 'WAREHOUSE' } });
    await c.prisma.branch.update({ where: { id: f.branchId }, data: { supplySourceId: warehouse } });
    const m = await call('POST', '/admin/inventory/items', { name: `حليب ${f.tag}`, type: 'RAW', baseUnit: 'مل', shelfLifeDays: 30 }, O);
    assert.equal(m.s, 201, JSON.stringify(m.j));
    milk = m.j.id;
    const s = await call('POST', '/admin/inventory/suppliers', { name: `مورد ${f.tag}` }, O);
    supplier = s.j.id;
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('توزيع الصرف على الدفعات بالأقرب انتهاءً، وما لا تُعرف صلاحيته في الآخر', () => {
    const lots = sortFefo([
      { expiryDate: null, qty: Fx.of(5), receivedAt: new Date(1) },
      { expiryDate: '2026-12-10', qty: Fx.of(10), receivedAt: new Date(2) },
      { expiryDate: '2026-12-01', qty: Fx.of(4), receivedAt: new Date(3) },
    ]);
    assert.deepEqual(pickFefo(lots, Fx.of(16)), [
      { expiryDate: '2026-12-01', qty: '4.0000' },
      { expiryDate: '2026-12-10', qty: '10.0000' },
      { expiryDate: null, qty: '2.0000' },
    ]);
    assert.deepEqual(pickFefo(lots, Fx.of(21)).at(-1), { expiryDate: null, qty: '2.0000' }, 'ما فوق الرصيد بلا دفعة');
  });

  it('المستودع: دفعتان بتاريخين، والصرف للفرع من الأقرب، والفرع يرث تاريخها', async () => {
    await buy('3000', inDays(20));
    await buy('2000', inDays(4));
    await buy('1000'); // بلا تاريخ: صلاحية الصنف 30 يومًا من اليوم

    const rep = await call('GET', `/admin/supply/expiring/${warehouse}?days=25`, undefined, O);
    assert.equal(rep.s, 200, JSON.stringify(rep.j));
    assert.deepEqual(rep.j.rows.map((r: { expiryDate: string; qty: string }) => [r.expiryDate, Number(r.qty)]), [[inDays(4), 2000], [inDays(20), 3000]]);
    assert.equal(rep.j.rows[0].value, 2000, 'بمتوسط التكلفة: هللة للمل');
    assert.equal(rep.j.rows[0].daysLeft, 4);

    const req = await call('POST', '/admin/supply/requests', { branchId: f.branchId, lines: [{ itemId: milk, quantity: '2500' }], submit: true }, O);
    assert.equal(req.s, 201, JSON.stringify(req.j));
    assert.equal(req.j.status, 'APPROVED');
    // قائمة التجهيز قبل الصرف
    assert.deepEqual(req.j.lines[0].pickLots, [{ expiryDate: inDays(4), qty: '2000.0000' }, { expiryDate: inDays(20), qty: '500.0000' }]);

    const issued = await call('POST', `/admin/supply/requests/${req.j.id}/issue`, {}, O);
    assert.equal(issued.s, 201, JSON.stringify(issued.j));
    assert.deepEqual(issued.j.lines[0].issueLots, [{ expiryDate: inDays(4), qty: '2000.0000' }, { expiryDate: inDays(20), qty: '500.0000' }]);

    const got = await call('POST', `/admin/supply/requests/${req.j.id}/receive`, { lines: [] }, O);
    assert.equal(got.s, 201, JSON.stringify(got.j));
    assert.equal(got.j.lines[0].expiryDate.slice(0, 10), inDays(4), 'أقرب دفعة مصروفة');

    // المستودع بعد الصرف: الدفعة القريبة نفدت (الرصيد يُنسب لأحدث الواردات)
    const after = await call('GET', `/admin/supply/expiring/${warehouse}?days=40`, undefined, O);
    assert.deepEqual(after.j.rows.map((r: { expiryDate: string; qty: string }) => [r.expiryDate, Number(r.qty)]), [[inDays(20), 2500], [inDays(30), 1000]]);
    // الفرع: ما استلمه ينتهي خلال 4 أيام
    const branch = await call('GET', `/admin/supply/expiring/${f.branchId}?days=7`, undefined, O);
    assert.deepEqual(branch.j.rows.map((r: { expiryDate: string; qty: string }) => [r.expiryDate, Number(r.qty)]), [[inDays(4), 2500]]);
  });
});
