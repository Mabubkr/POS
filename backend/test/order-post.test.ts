/**
 * م6: ما بعد مزامنة الطلب بطابور مضمون — تعثّر الخادم بين حفظ الطلب وإصدار مستند الهيئة لا يُضيّع
 * المستند، مهما قدم الطلب، ولا يعالج الطلبَ اثنان معًا.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, client, Ctx, Fixture, paidOrder, seed, shift, startApp } from './helpers';
import { OrderPostService } from '../src/sync/order-post.service';
import { ZatcaService } from '../src/zatca/zatca.service';

describe('طابور ما بعد مزامنة الطلب', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let H: Record<string, string>;
  let s: ReturnType<typeof shift>;
  let post: OrderPostService;
  let zatca: ZatcaService;

  const push = async (o: Record<string, unknown>) => (await call('POST', '/sync/push', { shifts: [], orders: [o] }, H)).j.orders[0];
  const docs = (orderId: string) => c.prisma.zatcaDocument.findMany({ where: { orderId } });
  const order = (id: string) => c.prisma.order.findUniqueOrThrow({ where: { id } });

  /** يجعل إصدار مستند الهيئة يتعثّر (كأن الخادم توقف بعد حفظ الطلب) */
  async function withZatcaDown<T>(fn: () => Promise<T>) {
    const orig = zatca.processOrder.bind(zatca);
    zatca.processOrder = async () => { throw new Error('توقف مفاجئ'); };
    try { return await fn(); } finally { zatca.processOrder = orig; }
  }

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    H = f.deviceHeaders;
    post = c.app.get(OrderPostService);
    zatca = c.app.get(ZatcaService);
    await c.prisma.company.update({ where: { id: f.companyId }, data: { zatcaMode: 'SIMULATION' } });
    s = shift(f);
    await call('POST', '/sync/push', { shifts: [s], orders: [] }, H);
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('المسار المعتاد: الطلب ومستنده، ويُختم الطلب', async () => {
    const o = paidOrder(f, s.id);
    assert.equal((await push(o)).result, 'accepted');
    assert.equal((await docs(o.id)).length, 1);
    const row = await order(o.id);
    assert.ok(row.postedAt);
    assert.equal(row.postClaimAt, null);
  });

  it('تعثّر بعد حفظ الطلب: الطلب يُقبل ويبقى في الطابور، والطابور يصدر مستنده', async () => {
    const o = paidOrder(f, s.id);
    await withZatcaDown(async () => assert.equal((await push(o)).result, 'accepted'));
    assert.equal((await docs(o.id)).length, 0);
    assert.equal((await order(o.id)).postedAt, null);
    assert.ok((await post.backlog()).n >= 1);
    await post.drain(true, f.companyId);
    assert.equal((await docs(o.id)).length, 1);
    assert.ok((await order(o.id)).postedAt);
  });

  it('لا حدّ «آخر 3 أيام»: طلب بيوم بيع قديم وصل متأخرًا يُعالج', async () => {
    const old = new Date(Date.now() - 10 * 86400_000).toISOString();
    const o = paidOrder(f, s.id, { createdAt: old });
    await withZatcaDown(() => push(o));
    assert.equal((await docs(o.id)).length, 0);
    await post.drain(true, f.companyId);
    assert.equal((await docs(o.id)).length, 1);
  });

  it('الإلغاء يعيد الطلب للطابور مع تغيير حالته نفسه: إشعار دائن ولو تعثّر الإصدار', async () => {
    const o = paidOrder(f, s.id);
    await push(o);
    const voided = { ...o, status: 'VOIDED', voidedById: f.ownerId, voidReason: 'خطأ', voidedAt: new Date().toISOString(), payments: [] };
    await withZatcaDown(() => push(voided));
    assert.equal((await order(o.id)).postedAt, null);
    await post.drain(true, f.companyId);
    const types = (await docs(o.id)).map((d) => d.type).sort();
    assert.deepEqual(types, ['CREDIT_NOTE', 'INVOICE']);
  });

  it('لا يعالج الطلبَ اثنان معًا', async () => {
    const o = paidOrder(f, s.id);
    await withZatcaDown(() => push(o));
    // المحاولة الفاشلة تُبقي الطلب محجوزًا 5 دقائق (لا يدور الطابور على عطل دائم)
    assert.equal(await post.process(o.id), false);
    await c.prisma.order.update({ where: { id: o.id }, data: { postClaimAt: null } });
    const results = await Promise.all([post.process(o.id), post.process(o.id), post.process(o.id)]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal((await docs(o.id)).length, 1);
  });

  it('ع5: الإرسال للهيئة بالتوازي من نسختين معًا لا يرسل مستندًا مرتين', async () => {
    for (let i = 0; i < 12; i++) await push(paidOrder(f, s.id));
    const pending = await c.prisma.zatcaDocument.findMany({ where: { companyId: f.companyId, status: 'PENDING' }, select: { id: true } });
    assert.ok(pending.length >= 12);
    await Promise.all([zatca.submitPending(), zatca.submitPending(), zatca.submitPending()]);
    const after = await c.prisma.zatcaDocument.findMany({ where: { id: { in: pending.map((p) => p.id) } } });
    assert.ok(after.every((d) => d.status !== 'PENDING'), 'كلها أُرسلت');
    assert.ok(after.every((d) => d.attempts === 1), `محاولات: ${after.map((d) => d.attempts).join(',')}`);
  });
});
