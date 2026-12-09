/** سلسلة ICV و PIH لكل جهاز: كل مستند يشير لتجزئة السابق، وإشعار الإلغاء يأخذ العدّاد التالي بلا فجوة */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { hashToken } from '../src/auth/device-auth.guard';
import { client, Ctx, Fixture, paidOrder, sameBusinessDayAgo, seed, settle, shift, startApp } from './helpers';

describe('سلسلة مستندات الهيئة لكل جهاز', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    await c.prisma.company.update({ where: { id: f.companyId }, data: { zatcaMode: 'SIMULATION' } });
  });
  after(async () => {
    await cleanup();
    await c.close();
  });
  const cleanup = async () => (await import('./helpers')).cleanup(c.prisma, f);

  async function chain(deviceId: string) {
    return c.prisma.zatcaDocument.findMany({ where: { deviceId }, orderBy: { icv: 'asc' }, select: { icv: true, hash: true, previousHash: true, type: true, orderId: true } });
  }
  function assertUnbroken(docs: Awaited<ReturnType<typeof chain>>) {
    docs.forEach((d, i) => {
      assert.equal(d.icv, docs[0].icv + i, `فجوة في ICV عند ${i}`);
      if (i > 0) assert.equal(d.previousHash, docs[i - 1].hash, `PIH لا يطابق تجزئة السابق عند ICV ${d.icv}`);
    });
  }

  it('جهازان يزامنان معًا ثم يُلغى طلب مدفوع: سلسلة كل جهاز متصلة وإشعار الدائن يأخذ العدّاد التالي', async () => {
    const token = randomUUID();
    const d2 = await c.prisma.device.create({ data: { branchId: f.branchId, type: 'CASHIER', name: 'كاشير 2', apiTokenHash: hashToken(token) } });
    const H2 = { 'x-device-id': d2.id, authorization: `Bearer ${token}` };
    const s1 = shift(f, sameBusinessDayAgo(3600_000));
    const s2 = shift(f, sameBusinessDayAgo(3600_000));
    const mk = (sh: typeof s1, n: number) => Array.from({ length: n }, (_, i) => ({ ...paidOrder(f, sh.id, { gross: 700 + i * 13 }), orderNumber: 1000 + i }));
    const one = mk(s1, 25);
    const two = mk(s2, 25);
    const [a, b] = await Promise.all([
      call('POST', '/sync/push', { shifts: [s1], orders: one }, f.deviceHeaders),
      call('POST', '/sync/push', { shifts: [s2], orders: two }, H2),
    ]);
    assert.ok(a.s < 300 && b.s < 300);
    await settle(c, f.companyId);

    // إلغاء طلب مدفوع من كل جهاز
    const voidOf = (o: (typeof one)[number]) => ({ ...o, status: 'VOIDED', voidedById: f.ownerId, voidReason: 'خطأ', voidedAt: new Date().toISOString(), payments: [] });
    await call('POST', '/sync/push', { shifts: [], orders: [voidOf(one[3])] }, f.deviceHeaders);
    await call('POST', '/sync/push', { shifts: [], orders: [voidOf(two[7])] }, H2);
    await settle(c, f.companyId);

    for (const [dev, list, voided] of [[f.deviceId, one, one[3]], [d2.id, two, two[7]]] as const) {
      const docs = await chain(dev);
      assert.equal(docs.length, list.length + 1, 'فاتورة لكل طلب وإشعار دائن واحد');
      assertUnbroken(docs);
      const credit = docs.filter((d) => d.type === 'CREDIT_NOTE');
      assert.equal(credit.length, 1);
      assert.equal(credit[0].orderId, voided.id);
    }
  });

  it('إعادة إرسال طلب مُلغى أو مدفوع لا تضيف مستندًا ولا تكسر السلسلة', async () => {
    const sh = shift(f, sameBusinessDayAgo(3600_000));
    const o = paidOrder(f, sh.id);
    await call('POST', '/sync/push', { shifts: [sh], orders: [o] }, f.deviceHeaders);
    await settle(c, f.companyId);
    const before = (await chain(f.deviceId)).length;
    for (let i = 0; i < 3; i++) await call('POST', '/sync/push', { shifts: [], orders: [o] }, f.deviceHeaders);
    await settle(c, f.companyId);
    const docs = await chain(f.deviceId);
    assert.equal(docs.length, before);
    assertUnbroken(docs);
  });
});
