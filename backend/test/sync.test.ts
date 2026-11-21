/** المزامنة: التكرار الآمن، رفض المجاميع الخاطئة وحفظها وإعادة معالجتها، العروض، بداية اليوم لكل فرع */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, paidOrder, seed, shift, startApp } from './helpers';

const ymd = (d: Date) => d.toISOString().slice(0, 10);

describe('المزامنة', () => {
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

  it('الطلب يُقبل مرة واحدة وإعادة إرساله تكرار آمن', async () => {
    const s = shift(f);
    const o = paidOrder(f, s.id);
    const r1 = await call('POST', '/sync/push', { shifts: [s], orders: [o] }, f.deviceHeaders);
    assert.equal(r1.s, 200);
    assert.equal(r1.j.orders[0].result, 'accepted');
    const r2 = await call('POST', '/sync/push', { shifts: [], orders: [o] }, f.deviceHeaders);
    assert.equal(r2.j.orders[0].result, 'duplicate');
    assert.equal(await c.prisma.order.count({ where: { id: o.id } }), 1);
  });

  it('المجاميع غير المتسقة تُرفض وتُحفظ للإدارة، وتُعاد معالجتها بعد الإصلاح', async () => {
    const s = shift(f);
    const bad = paidOrder(f, s.id);
    bad.subtotal -= 1; bad.vatAmount += 1; // الصافي لا يطابق الأصناف
    const r = await call('POST', '/sync/push', { shifts: [s], orders: [bad] }, f.deviceHeaders);
    assert.equal(r.j.orders[0].result, 'rejected');
    const rej = await c.prisma.syncRejection.findUnique({ where: { kind_refId: { kind: 'ORDER', refId: bad.id } } });
    assert.ok(rej, 'حُفظ المرفوض');

    // إعادة الإرسال من الجهاز: تزيد المحاولات ولا تكرر السجل
    await call('POST', '/sync/push', { shifts: [], orders: [bad] }, f.deviceHeaders);
    assert.equal((await c.prisma.syncRejection.findUnique({ where: { id: rej!.id } }))!.attempts, 2);

    const O = bearer(f.ownerToken);
    const list = await call('GET', '/admin/sync-rejections', undefined, O);
    assert.ok(list.j.items.some((x: { id: string }) => x.id === rej!.id));

    const before = await call('POST', `/admin/sync-rejections/${rej!.id}/retry`, {}, O);
    assert.equal(before.j.ok, false);
    await c.prisma.syncRejection.update({ where: { id: rej!.id }, data: { payload: { ...bad, subtotal: bad.subtotal + 1, vatAmount: bad.vatAmount - 1 } } });
    const ok = await call('POST', `/admin/sync-rejections/${rej!.id}/retry`, {}, O);
    assert.equal(ok.j.ok, true);
    const order = await c.prisma.order.findUnique({ where: { id: bad.id } });
    assert.equal(order?.deviceId, f.deviceId, 'دخل باسم جهازه الأصلي');
  });

  it('التجاهل بملاحظة يخرج المرفوض من القائمة', async () => {
    const s = shift(f);
    const bad = paidOrder(f, s.id);
    bad.total += 1;
    await call('POST', '/sync/push', { shifts: [s], orders: [bad] }, f.deviceHeaders);
    const rej = await c.prisma.syncRejection.findUnique({ where: { kind_refId: { kind: 'ORDER', refId: bad.id } } });
    const O = bearer(f.ownerToken);
    assert.equal((await call('POST', `/admin/sync-rejections/${rej!.id}/dismiss`, { note: 'طلب تجريبي' }, O)).s, 201);
    const list = await call('GET', '/admin/sync-rejections', undefined, O);
    assert.ok(!list.j.items.some((x: { id: string }) => x.id === rej!.id));
  });

  it('العرض يصل للجهاز (حسب الفرع) ولقطته تُحفظ مع الطلب وتظهر في الإحصاءات', async () => {
    const O = bearer(f.ownerToken);
    const p = await call('POST', '/admin/promotions', { name: 'صغير بخصم', kind: 'PERCENT', value: 20, sizeNames: ['صغير'] }, O);
    assert.equal(p.s, 201, JSON.stringify(p.j));
    const other = await call('POST', '/admin/promotions', { name: 'للفرع الثاني', kind: 'PERCENT', value: 10, branchIds: [f.branch2Id] }, O);
    const menu = await call('GET', '/sync/menu', undefined, f.deviceHeaders);
    const ids = menu.j.promotions.map((x: { id: string }) => x.id);
    assert.ok(ids.includes(p.j.id));
    assert.ok(!ids.includes(other.j.id), 'عرض فرع آخر لا يصل');

    const s = shift(f);
    const gross = 1600 - 320;
    const o = paidOrder(f, s.id, { productId: f.smallId, gross });
    // الصنف بسعره الأصلي والخصم على مستوى الطلب (كما يرسله الكاشير)
    const fullNet = Math.round(1600 / 1.15);
    o.items[0].unitPrice = 1600; o.items[0].lineTotal = fullNet;
    o.discount = fullNet - o.subtotal;
    (o as Record<string, unknown>).promotions = [{ id: p.j.id, name: 'صغير بخصم', amount: 320 }];
    const r = await call('POST', '/sync/push', { shifts: [s], orders: [o] }, f.deviceHeaders);
    assert.equal(r.j.orders[0].result, 'accepted', JSON.stringify(r.j.orders[0]));
    const saved = await c.prisma.order.findUnique({ where: { id: o.id } });
    assert.deepEqual(saved?.promotions, [{ id: p.j.id, name: 'صغير بخصم', amount: 320 }]);
    const stats = await call('GET', '/admin/promotions/stats?days=7', undefined, O);
    const mine = stats.j.items.find((x: { id: string }) => x.id === p.j.id);
    assert.equal(mine?.amount, 320);
  });

  it('بداية يوم العمل لكل فرع تحدد يوم الطلب والوردية', async () => {
    const O = bearer(f.ownerToken);
    const today = ymd(new Date(Date.now() + 3 * 3600_000));
    const at9 = new Date(`${today}T06:00:00.000Z`).toISOString(); // 9:00 ص بتوقيت الرياض
    const yesterday = ymd(new Date(new Date(at9).getTime() - 86400_000));

    // الفرع يتبع المنشأة (4:00 ص): 9:00 ص من اليوم نفسه
    await call('PUT', `/admin/branches/${f.branchId}`, { name: 'الفرع الأول', dayCutoffMinutes: null }, O);
    let s = shift(f, at9);
    let o = paidOrder(f, s.id, { createdAt: at9 });
    await call('POST', '/sync/push', { shifts: [s], orders: [o] }, f.deviceHeaders);
    assert.equal(ymd((await c.prisma.order.findUnique({ where: { id: o.id } }))!.businessDate), today);

    // الفرع يبدأ يومه 10:00: 9:00 ص تتبع اليوم السابق
    const up = await call('PUT', `/admin/branches/${f.branchId}`, { name: 'الفرع الأول', dayCutoffMinutes: 600 }, O);
    assert.equal(up.j.dayCutoffMinutes, 600);
    const menu = await call('GET', '/sync/menu', undefined, f.deviceHeaders);
    assert.ok(JSON.stringify(menu.j).includes('"dayCutoffMinutes":600'));
    s = shift(f, at9);
    o = paidOrder(f, s.id, { createdAt: at9 });
    await call('POST', '/sync/push', { shifts: [s], orders: [o] }, f.deviceHeaders);
    assert.equal(ymd((await c.prisma.order.findUnique({ where: { id: o.id } }))!.businessDate), yesterday);
    assert.equal(ymd((await c.prisma.shift.findUnique({ where: { id: s.id } }))!.businessDate), yesterday);

    assert.equal((await call('PUT', `/admin/branches/${f.branchId}`, { name: 'الفرع الأول', dayCutoffMinutes: 900 }, O)).s, 400);
  });

  it('ح-04: تعديل المنيو في لوحة التحكم يغيّر علامة المنيو في رد الدفع (فيسحبه الجهاز فورًا)', async () => {
    const { SyncService } = await import('../src/sync/sync.service');
    const svc = c.app.get(SyncService) as unknown as { stamps: Map<string, unknown> };
    const m = await call('GET', '/sync/menu', undefined, f.deviceHeaders);
    assert.equal(typeof m.j.menuStamp, 'string');
    const p1 = await call('POST', '/sync/push', { shifts: [], orders: [] }, f.deviceHeaders);
    assert.equal(p1.j.menuStamp, m.j.menuStamp, 'بلا تعديل: نفس العلامة');
    const r = await call('POST', '/admin/menu/categories', { name: 'حلويات' }, bearer(f.ownerToken));
    assert.ok(r.s < 300, JSON.stringify(r.j));
    let changed = false;
    for (let i = 0; i < 40 && !changed; i++) {
      svc.stamps.clear(); // تجاوز ذاكرة العشر ثوانٍ في الاختبار
      const p2 = await call('POST', '/sync/push', { shifts: [], orders: [] }, f.deviceHeaders);
      changed = p2.j.menuStamp !== m.j.menuStamp;
      if (!changed) await new Promise((res) => setTimeout(res, 50));
    }
    assert.ok(changed, 'العلامة تغيّرت بعد التعديل');
  });

  it('جهاز بلا رمز صحيح لا يدفع طلبات', async () => {
    const r = await call('POST', '/sync/push', { shifts: [], orders: [] }, { 'x-device-id': f.deviceId, authorization: 'Bearer wrong' });
    assert.equal(r.s, 401);
  });
});
