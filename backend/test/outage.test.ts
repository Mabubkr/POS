/**
 * م-01 إلى م-07: الانقطاع والمزامنة. الخطر الأكبر في نقاط البيع: طلب يضيع أو يتكرر بسبب الشبكة.
 * كل حالة تنتهي بالمطابقة: الطلبات على الخادم = ما باعه الجهاز، مرة واحدة، بمبالغها وأوقاتها.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { hashToken } from '../src/auth/device-auth.guard';
import { bearer, cleanup, client, Ctx, Fixture, paidOrder, sameBusinessDayAgo, seed, settle, shift, startApp } from './helpers';

type O = ReturnType<typeof paidOrder>;
type Result = { id: string; result: string; reason?: string };

describe('الانقطاع والمزامنة', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let s: ReturnType<typeof shift>;
  let ADMIN: Record<string, string>;

  const push = async (orders: O[], headers = f.deviceHeaders, shifts: unknown[] = []) => {
    const r = await call('POST', '/sync/push', { shifts, orders }, headers);
    assert.ok(r.s < 300, `${r.s} ${JSON.stringify(r.j).slice(0, 300)}`);
    return r.j.orders as Result[];
  };
  /** طلبات بيعت متتالية بلا إنترنت: أرقام متسلسلة وأوقات متتابعة ومبالغ مختلفة */
  const offline = (n: number, startNo: number, spanMs: number, sh = s) =>
    Array.from({ length: n }, (_, i) => {
      const at = sameBusinessDayAgo(spanMs - Math.floor((i * spanMs) / n));
      const o = paidOrder(f, sh.id, { gross: 500 + ((i * 37) % 4000), createdAt: at });
      return { ...o, orderNumber: startNo + i };
    });
  const count = (ids: string[]) => c.prisma.order.count({ where: { id: { in: ids } } });

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    ADMIN = bearer(f.ownerToken);
    await c.prisma.company.update({ where: { id: f.companyId }, data: { zatcaMode: 'SIMULATION' } });
    s = shift(f, sameBusinessDayAgo(3 * 3600_000));
    await call('POST', '/sync/push', { shifts: [s], orders: [] }, f.deviceHeaders);
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('م-01: ساعتان بلا إنترنت (300 طلب) ثم المزامنة على دفعات الجهاز (100): كلها مرة واحدة بأرقامها وأوقاتها', async () => {
    const orders = offline(300, 1001, 2 * 3600_000);
    for (let i = 0; i < orders.length; i += 100) {
      const r = await push(orders.slice(i, i + 100));
      assert.ok(r.every((x) => x.result === 'accepted'), JSON.stringify(r.filter((x) => x.result !== 'accepted')).slice(0, 300));
    }
    const rows = await c.prisma.order.findMany({ where: { id: { in: orders.map((o) => o.id) } }, select: { id: true, orderNumber: true, createdAt: true, total: true, businessDate: true } });
    assert.equal(rows.length, 300);
    for (const o of orders) {
      const r = rows.find((x) => x.id === o.id)!;
      assert.equal(r.orderNumber, o.orderNumber);
      assert.equal(r.createdAt.toISOString(), o.createdAt, 'وقت البيع الأصلي لا وقت المزامنة');
      assert.equal(r.total, o.total);
    }
    assert.equal(new Set(rows.map((r) => r.businessDate.toISOString())).size, 1, 'كلها في يوم الوردية');
    await settle(c, f.companyId);
    const docs = await c.prisma.zatcaDocument.count({ where: { orderId: { in: orders.map((o) => o.id) } } });
    assert.equal(docs, 300, 'فاتورة هيئة لكل طلب');
  });

  it('م-02: انقطع الرد بعد حفظ جزء من الدفعة، فأعاد الجهاز الدفعة كاملة: الجديد يُقبل والمحفوظ «تكرار»', async () => {
    const orders = offline(100, 2001, 30 * 60_000);
    await push(orders.slice(0, 40)); // وصل للخادم ولم يصل الرد للجهاز
    const r = await push(orders);
    assert.equal(r.filter((x) => x.result === 'duplicate').length, 40);
    assert.equal(r.filter((x) => x.result === 'accepted').length, 60);
    assert.equal(await count(orders.map((o) => o.id)), 100);
    await settle(c, f.companyId);
    const docs = await c.prisma.zatcaDocument.groupBy({ by: ['orderId'], where: { orderId: { in: orders.map((o) => o.id) } }, _count: true });
    assert.equal(docs.length, 100);
    assert.ok(docs.every((d) => d._count === 1), 'لا فاتورة هيئة مكررة');
  });

  it('م-03: الدفعة نفسها تصل مرتين في اللحظة نفسها (إعادة محاولة متزامنة): لا خطأ خادم ولا تكرار', async () => {
    const orders = offline(50, 3001, 10 * 60_000);
    const [a, b] = await Promise.all([push(orders), push(orders)]);
    for (let i = 0; i < orders.length; i++) {
      const pair = [a[i].result, b[i].result].sort();
      assert.equal(pair.join(), 'accepted,duplicate', `طلب ${i}: واحدة تقبل والأخرى تكرار`);
    }
    assert.equal(await count(orders.map((o) => o.id)), 50);
    await settle(c, f.companyId);
    const docs = await c.prisma.zatcaDocument.count({ where: { orderId: { in: orders.map((o) => o.id) } } });
    assert.equal(docs, 50);
  });

  it('م-05: جهازان في الفرع نفسه يزامنان معًا بأرقام طلبات متداخلة: الكل مقبول، وتسلسل فواتير كل جهاز مستقل بلا فجوات', async () => {
    const token = randomUUID();
    const d2 = await c.prisma.device.create({ data: { branchId: f.branchId, type: 'CASHIER', name: 'كاشير 2', apiTokenHash: hashToken(token) } });
    const H2 = { 'x-device-id': d2.id, authorization: `Bearer ${token}` };
    const s2 = shift(f, sameBusinessDayAgo(2 * 3600_000));
    await call('POST', '/sync/push', { shifts: [s2], orders: [] }, H2);
    const one = offline(100, 1, 3600_000);
    const two = offline(100, 1, 3600_000, s2);
    const [r1, r2] = await Promise.all([push(one), push(two, H2)]);
    assert.ok([...r1, ...r2].every((x) => x.result === 'accepted'));
    await settle(c, f.companyId);
    for (const [dev, list] of [[f.deviceId, one], [d2.id, two]] as const) {
      const icv = (await c.prisma.zatcaDocument.findMany({ where: { deviceId: dev, orderId: { in: list.map((o) => o.id) } }, select: { icv: true } })).map((x) => x.icv).sort((x, y) => x - y);
      assert.equal(icv.length, 100);
      assert.equal(new Set(icv).size, 100, 'لا عدّاد مكرر');
      assert.equal(icv[icv.length - 1] - icv[0], 99, 'بلا فجوات');
    }
  });

  it('ح-02: أكثر من أربع دفعات كبيرة معًا: الزائدة «مشغول» فورًا (503) بلا حفظ جزئي، وإعادة المحاولة تُقبل، والدفعة الصغيرة لا تنتظر', async () => {
    const batches = [0, 1, 2, 3, 4, 5].map((k) => offline(30, 7001 + k * 100, 600_000));
    const small = offline(2, 7301, 60_000);
    const send = (o: O[]) => call('POST', '/sync/push', { shifts: [], orders: o }, f.deviceHeaders);
    const rs = await Promise.all([...batches.map(send), send(small)]);
    const busy = rs.slice(0, 6).filter((r) => r.s === 503);
    assert.ok(busy.length >= 1, `حالات: ${rs.map((r) => r.s).join(',')}`);
    assert.equal(rs[6].s, 200, 'الدفعة الصغيرة (بيع عادي) لا تُرد');
    for (let i = 0; i < 6; i++) {
      if (rs[i].s === 503) {
        assert.equal(await count(batches[i].map((o) => o.id)), 0, 'المرفوضة لم يُحفظ منها شيء');
        const again = await push(batches[i]);
        assert.ok(again.every((x) => x.result === 'accepted'));
      }
    }
    assert.equal(await count(batches.flat().map((o) => o.id)), 180);
  });

  it('مرتجع وصل قبل طلبه الأصلي: يُرفض مؤقتًا، ويُقبل تلقائيًا حين يصل الأصل', async () => {
    const original = offline(1, 4001, 5 * 60_000)[0];
    const at = sameBusinessDayAgo(60_000);
    const refund = {
      ...paidOrder(f, s.id, { gross: original.total, createdAt: at }),
      orderNumber: 4002, status: 'REFUNDED', refundOfId: original.id, voidedById: f.ownerId, voidReason: 'خطأ', voidedAt: at,
      items: original.items.map((i) => ({ ...i, id: randomUUID() })),
    };
    const [first] = await push([refund as unknown as O]);
    assert.equal(first.result, 'rejected');
    assert.match(first.reason ?? '', /original order not found/);
    await push([original]);
    const rej = await c.prisma.syncRejection.findFirst({ where: { refId: refund.id } });
    assert.equal(rej?.resolution, 'ACCEPTED', 'أُعيد تلقائيًا');
    assert.equal(rej?.resolvedBy, 'تلقائي: وصل الطلب الأصلي');
    const row = await c.prisma.order.findUnique({ where: { id: refund.id } });
    assert.equal(row?.status, 'REFUNDED');
  });

  it('م-07: إعادة تشغيل الخادم بين محاولتين: ما وصل قبل التوقف «تكرار» وما بعده يُقبل', async () => {
    const orders = offline(20, 5001, 5 * 60_000);
    await push(orders.slice(0, 10));
    await c.close();
    c = await startApp();
    call = client(c.base);
    const r = await push(orders);
    assert.equal(r.filter((x) => x.result === 'duplicate').length, 10);
    assert.equal(r.filter((x) => x.result === 'accepted').length, 10);
    assert.equal(await count(orders.map((o) => o.id)), 20);
  });

  it('عنصر مخالف في الدفعة (ملاحظة نقد طويلة، 12 عرضًا) يُرفض وحده، والبقية تُقبل: الجهاز لا يتوقف عن المزامنة', async () => {
    const good = offline(5, 6001, 5 * 60_000);
    const bad = { ...offline(1, 6010, 60_000)[0], promotions: Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, name: 'عرض', amount: 1 })) };
    const longNote = { id: randomUUID(), shiftId: s.id, userId: f.ownerId, type: 'OUT', reason: 'BANK_DEPOSIT', amount: 1000, reference: 'R'.repeat(70), createdAt: new Date().toISOString() };
    const okMove = { ...longNote, id: randomUUID(), reference: 'DEP-1' };
    const r = await call('POST', '/sync/push', { shifts: [], orders: [...good, bad], cashMovements: [longNote, okMove] }, f.deviceHeaders);
    assert.equal(r.s, 200, JSON.stringify(r.j).slice(0, 300));
    const res = r.j.orders as Result[];
    assert.equal(res.filter((x) => x.result === 'accepted').length, 5);
    const rej = res.find((x) => x.id === bad.id)!;
    assert.equal(rej.result, 'rejected');
    assert.match(rej.reason ?? '', /promotions/);
    const moves = r.j.cashMovements as Result[];
    assert.equal(moves.find((x) => x.id === longNote.id)?.result, 'rejected');
    assert.equal(moves.find((x) => x.id === okMove.id)?.result, 'accepted');
    const saved = await c.prisma.syncRejection.findMany({ where: { refId: { in: [bad.id, longNote.id] } } });
    assert.equal(saved.length, 2, 'المرفوض محفوظ للإدارة بنصه');
  });
});
