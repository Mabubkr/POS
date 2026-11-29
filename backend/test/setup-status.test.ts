/**
 * حالة خطوات دليل البدء: طلب واحد بعدّادات بدل جلب المنشأة والفروع والمنيو والموظفين كاملين.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';

describe('حالة خطوات دليل البدء', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('يعيد خمس خطوات منطقية، ويتحدث بإكمال بيانات المنشأة وعنوان الفرع', async () => {
    const O = bearer(f.ownerToken);
    const first = await call('GET', '/admin/setup-status', undefined, O);
    assert.equal(first.s, 200, JSON.stringify(first.j));
    for (const k of ['company', 'branch', 'menu', 'staff', 'device']) assert.equal(typeof first.j[k], 'boolean', k);
    assert.equal(first.j.company, false, 'بلا سجل تجاري');
    assert.equal(first.j.branch, false, 'بلا عنوان فرع');

    await c.prisma.company.update({ where: { id: f.companyId }, data: { crNumber: '1010101010' } });
    await c.prisma.branch.update({
      where: { id: f.branchId },
      data: { city: 'الرياض', district: 'العليا', street: 'الأمير محمد', buildingNumber: '1234', postalCode: '12345' },
    });
    const second = await call('GET', '/admin/setup-status', undefined, O);
    assert.equal(second.j.company, true);
    assert.equal(second.j.branch, true);
  });

  it('لا يُتاح بلا تسجيل دخول', async () => {
    const r = await call('GET', '/admin/setup-status');
    assert.ok(r.s === 401 || r.s === 403, `status ${r.s}`);
  });
});
