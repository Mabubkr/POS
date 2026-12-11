/**
 * شركة وضعها OFF: مستنداتها المعلّقة لا تُسحب في طابور الإرسال (كانت تُسحب كل دقيقتين ويُحمَّل طلبها ثم يُترك).
 * وحين يتغيّر الوضع تُرسَل من غير تدخّل.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { client, cleanup, Ctx, Fixture, paidOrder, seed, settle, shift, startApp } from './helpers';
import { ZatcaService } from '../src/zatca/zatca.service';

describe('طابور الهيئة يتجاهل شركات OFF', () => {
  let c: Ctx;
  let f: Fixture;

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    await c.prisma.company.update({ where: { id: f.companyId }, data: { zatcaMode: 'SIMULATION' } });
    const sh = shift(f, new Date(Date.now() - 3600_000).toISOString());
    const r = await client(c.base)('POST', '/sync/push', { shifts: [sh], orders: [paidOrder(f, sh.id), paidOrder(f, sh.id)] }, f.deviceHeaders);
    assert.ok(r.s < 300, JSON.stringify(r.j));
    await settle(c, f.companyId);
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('OFF: تبقى المستندات PENDING ولا يتغيّر موعد محاولتها؛ وبعد التفعيل تُرسَل', async () => {
    const zatca = c.app.get(ZatcaService);
    const past = new Date(Date.now() - 60_000);
    await c.prisma.zatcaDocument.updateMany({ where: { companyId: f.companyId }, data: { status: 'PENDING', nextAttemptAt: past } });
    const n = await c.prisma.zatcaDocument.count({ where: { companyId: f.companyId, status: 'PENDING' } });
    assert.ok(n >= 2, 'مستندان معلّقان على الأقل');

    await c.prisma.company.update({ where: { id: f.companyId }, data: { zatcaMode: 'OFF' } });
    await zatca.submitPending(); // قد تكون في القاعدة مستندات شركات أخرى؛ يهمّنا ألا تُمسّ مستندات هذه الشركة
    const off = await c.prisma.zatcaDocument.findMany({ where: { companyId: f.companyId } });
    assert.equal(off.length, n);
    for (const d of off) {
      assert.equal(d.status, 'PENDING');
      assert.equal(+d.nextAttemptAt, +past, 'موعد المحاولة لم يُدفع');
      assert.equal(d.attempts, 0);
    }

    await c.prisma.company.update({ where: { id: f.companyId }, data: { zatcaMode: 'SIMULATION' } });
    assert.ok((await zatca.submitPending()) >= n, 'بعد التفعيل تُرسَل كلها');
    assert.equal(await c.prisma.zatcaDocument.count({ where: { companyId: f.companyId, status: 'PENDING' } }), 0);
  });
});
