/** عزل الشركات: لا تسرّب بين شركتين، والشركة والفرع من الجهاز المسجّل لا من جسم الطلب */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, paidOrder, seed, settle, shift, startApp } from './helpers';

describe('عزل الشركات', () => {
  let c: Ctx;
  let a: Fixture;
  let b: Fixture;
  let call: ReturnType<typeof client>;

  before(async () => {
    c = await startApp();
    a = await seed(c.prisma);
    b = await seed(c.prisma);
    call = client(c.base);
  });
  after(async () => {
    await cleanup(c.prisma, a);
    await cleanup(c.prisma, b);
    await c.close();
  });

  it('قائمة الفروع تعرض فروع الشركة فقط', async () => {
    const r = await call('GET', '/admin/branches', undefined, bearer(a.ownerToken));
    assert.equal(r.s, 200);
    const text = JSON.stringify(r.j);
    assert.ok(text.includes(a.branchId));
    assert.ok(!text.includes(b.branchId) && !text.includes(b.branch2Id), 'فرع شركة أخرى ظهر');
  });

  it('طلب الجهاز: الشركة والفرع من الجهاز حتى لو أرسل الجسم شركة وفرعًا آخرين', async () => {
    const s = shift(b);
    const o = paidOrder(b, s.id, { extra: { companyId: a.companyId, branchId: a.branchId } });
    const r = await call('POST', '/sync/push', { shifts: [s], orders: [o] }, b.deviceHeaders);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.equal(r.j.orders[0].result, 'accepted');
    await settle(c, b.companyId);
    const saved = await c.prisma.order.findUnique({ where: { id: o.id } });
    assert.ok(saved, 'الطلب لم يُحفظ');
    assert.equal(saved!.companyId, b.companyId);
    assert.equal(saved!.branchId, b.branchId);
    assert.equal(await c.prisma.order.count({ where: { id: o.id, companyId: a.companyId } }), 0);
  });

  it('طلبات الشركة (ب) لا تظهر في تقارير الشركة (أ)', async () => {
    const r = await call('GET', `/admin/reports/sales?branchId=${b.branchId}`, undefined, bearer(a.ownerToken));
    // إما مرفوض، أو فارغ تمامًا: المهم ألا تظهر بيانات (ب)
    if (r.s === 200) {
      const text = JSON.stringify(r.j);
      assert.ok(!text.includes(b.productId), 'صنف شركة أخرى في التقرير');
    } else {
      assert.ok([400, 403, 404].includes(r.s), `status ${r.s}`);
    }
  });

  it('لا يُحذف جهاز شركة أخرى ولا يُطلب فك ارتباطه', async () => {
    const del = await call('DELETE', `/admin/devices/${b.deviceId}`, undefined, bearer(a.ownerToken));
    assert.ok([403, 404].includes(del.s), `status ${del.s}`);
    const unlink = await call('POST', `/admin/devices/${b.deviceId}/unlink`, {}, bearer(a.ownerToken));
    assert.ok([403, 404].includes(unlink.s), `status ${unlink.s}`);
    assert.ok(await c.prisma.device.findUnique({ where: { id: b.deviceId } }), 'الجهاز اختفى');
  });

  it('ميزان المراجعة بفرع شركة أخرى لا يرجّع قيودها', async () => {
    const r = await call('GET', `/admin/inventory/reports/trial-balance?branchId=${b.branchId}`, undefined, bearer(a.ownerToken));
    if (r.s === 200) {
      assert.deepEqual(r.j.rows ?? [], []);
    } else {
      assert.ok([400, 403, 404].includes(r.s), `status ${r.s}`);
    }
  });

  it('رمز الجهاز يخص جهازه فقط: جهاز (أ) برمز (ب) مرفوض', async () => {
    const mixed = { ...a.deviceHeaders, authorization: b.deviceHeaders.authorization };
    const r = await call('POST', '/sync/push', { shifts: [], orders: [] }, mixed);
    assert.ok([401, 403].includes(r.s), `status ${r.s}`);
  });
});
