/**
 * تقارير المبيعات ووقت الخدمة في اللوحة (specs/coverage-map.md، البند P0 رقم 6):
 * الإجماليات والمرتجعات، ثبات المجاميع بين الأبعاد (فرع/يوم/دفع/قناة/موظف)، حدود الفترة، فلتر الفرع ونطاق المستخدم،
 * العزل بين المنشآت، الصلاحية، ووقت الخدمة (المتوسطات والاستبعاد والفلاتر).
 * التواريخ ثابتة في الشهر الماضي وفي منتصف النهار حتى لا تتأثر بحدّ بداية يوم العمل.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { bearer, cleanup, client, Ctx, Fixture, paidOrder, seed, settle, shift } from './helpers';
import { hashToken } from '../src/auth/device-auth.guard';
import { signJwt } from '../src/auth/crypto';

const now = new Date();
const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
const MONTH = prev.toISOString().slice(0, 7);
const D1 = `${MONTH}-10`, D2 = `${MONTH}-11`, D3 = `${MONTH}-12`;
const at = (d: string) => `${d}T09:00:00.000Z`; // 12:00 بتوقيت الرياض

describe('تقارير المبيعات ووقت الخدمة', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let dev2Headers: Record<string, string>;
  let dev2Id: string;
  let A: ReturnType<typeof paidOrder>, B: ReturnType<typeof paidOrder>, C2: ReturnType<typeof paidOrder>, R: ReturnType<typeof paidOrder>, E: ReturnType<typeof paidOrder>, X: ReturnType<typeof paidOrder>;

  const sales = (q: string, h = O) => call('GET', `/admin/reports/sales?${q}`, undefined, h);
  const svc = (q: string, h = O) => call('GET', `/admin/reports/service-time?${q}`, undefined, h);
  const mk = async (perms: string[], tag: string, branchIds: string[]) => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `${tag} ${f.tag}`, permissions: perms } });
    const u = await c.prisma.user.create({ data: { companyId: f.companyId, roleId: role.id, name: tag, email: `${tag}.${f.tag}@test.local`, passwordHash: 'x', dataScope: 'BRANCHES' } });
    for (const b of branchIds) await c.prisma.userBranch.create({ data: { userId: u.id, branchId: b } });
    return bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: perms, tv: u.tokenVersion }));
  };
  const push = async (headers: Record<string, string>, shifts: unknown[], orders: unknown[]) => {
    const r = await call('POST', '/sync/push', { shifts, orders }, headers);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    for (const o of r.j.orders) assert.equal(o.result, 'accepted', JSON.stringify(o));
  };
  const sum = (rows: { total: number }[]) => rows.reduce((x, r) => x + r.total, 0);

  before(async () => {
    const { startApp } = await import('./helpers');
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    const token = randomUUID();
    dev2Id = (await c.prisma.device.create({ data: { branchId: f.branch2Id, type: 'CASHIER', name: 'كاشير 2', apiTokenHash: hashToken(token) } })).id;
    dev2Headers = { 'x-device-id': dev2Id, authorization: `Bearer ${token}` };

    // الفرع الأول: اليوم 10 (نقد 11500 و5750، مرتجع 2300، بطاقة 3450) واليوم 11 (3450)، واليوم 12 خارج الفترة (1150)
    const s1 = shift(f, at(D1));
    A = paidOrder(f, s1.id, { gross: 11500, createdAt: at(D1) });
    B = paidOrder(f, s1.id, { gross: 5750, createdAt: at(D1) });
    R = paidOrder(f, s1.id, { gross: 2300, createdAt: at(D1) });
    const card = paidOrder(f, s1.id, { gross: 3450, createdAt: at(D1), extra: {} });
    card.payments = [{ id: randomUUID(), method: 'CARD', amount: 3450, createdAt: at(D1) }];
    // يوم العمل يتبع وردية الطلب: لكل يوم وردية خاصة به
    const sD2 = shift(f, at(D2)), sD3 = shift(f, at(D3));
    C2 = paidOrder(f, sD2.id, { gross: 3450, createdAt: at(D2) });
    X = paidOrder(f, sD3.id, { gross: 1150, createdAt: at(D3) });
    await push(f.deviceHeaders, [s1, sD2, sD3], [A, B, R, card, C2, X]);
    // الفرع الثاني: طلب واحد في اليوم 10
    const s2 = shift({ ...f, ownerId: f.ownerId } as Fixture, at(D1));
    E = paidOrder(f, s2.id, { gross: 1150, createdAt: at(D1) });
    await push(dev2Headers, [s2], [E]);
    await settle(c, f.companyId);
    await c.prisma.order.update({ where: { id: R.id }, data: { status: 'REFUNDED' } });
    // أوقات الخدمة: A (60 ث أخذ + 120 تسليم)، B (120 + 240)، C2 (30 بلا تسليم)
    const t = async (o: { id: string }, take: number, hand: number | null) => {
      const paid = (await c.prisma.order.findUniqueOrThrow({ where: { id: o.id } })).paidAt!;
      await c.prisma.order.update({
        where: { id: o.id },
        data: { startedAt: new Date(paid.getTime() - take * 1000), deliveredAt: hand === null ? null : new Date(paid.getTime() + hand * 1000) },
      });
    };
    await t(A, 60, 120);
    await t(B, 120, 240);
    await t(C2, 30, null);
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('S1: الإجماليات للفترة تشمل الأيام داخلها فقط ويُطرح المرتجع', async () => {
    const r = await sales(`from=${D1}&to=${D2}`);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    // مبيعات: 11500 + 5750 + 3450 (بطاقة) + 3450 (اليوم 11) + 1150 (فرع 2) − مرتجع 2300
    assert.equal(r.j.totals.total, 25300 - 2300);
    assert.equal(r.j.totals.refundOrders, 1);
    assert.equal(r.j.totals.refundTotal, 2300);
    assert.equal(r.j.totals.averageTicket, Math.round(r.j.totals.total / r.j.totals.orders));
    assert.equal(r.j.totals.subtotal + r.j.totals.vat, r.j.totals.total);
    assert.equal(r.j.from, D1);
    assert.equal(r.j.to, D2);
  });

  it('S2: حدّا الفترة شاملان، واليوم الواحد يعزل غيره، وفترة بلا مبيعات أصفار', async () => {
    const d1 = await sales(`from=${D1}&to=${D1}`);
    const d2 = await sales(`from=${D2}&to=${D2}`);
    const d3 = await sales(`from=${D3}&to=${D3}`);
    assert.equal(d2.j.totals.total, 3450);
    assert.equal(d3.j.totals.total, 1150);
    const all = await sales(`from=${D1}&to=${D3}`);
    assert.equal(all.j.totals.total, d1.j.totals.total + d2.j.totals.total + d3.j.totals.total);
    const none = await sales(`from=${MONTH}-20&to=${MONTH}-21`);
    assert.equal(none.j.totals.total, 0);
    assert.equal(none.j.totals.orders, 0);
    assert.equal(none.j.totals.averageTicket, 0);
    assert.deepEqual(none.j.daily, []);
  });

  it('S3: مجاميع الأبعاد كلها تساوي الإجمالي', async () => {
    const r = await sales(`from=${D1}&to=${D3}`);
    const total = r.j.totals.total;
    assert.equal(sum(r.j.daily), total, 'اليومي');
    assert.equal(sum(r.j.byBranch), total, 'الفروع');
    assert.equal(sum(r.j.byUser), total, 'الموظفون');
    assert.equal(sum(r.j.byChannel), total, 'القنوات');
    assert.equal(sum(r.j.hourly), total, 'الساعات');
    assert.equal(sum(r.j.byTender), total, 'طرق الدفع');
    assert.equal(sum(r.j.byMethod), total, 'طرق الدفع (النوع)');
    assert.equal(sum(r.j.byRegion), total, 'المناطق');
    assert.equal(sum(r.j.byOwnership), total, 'الملكية');
    assert.equal(r.j.daily.length, 3);
  });

  it('S4: طرق الدفع تفصل النقد عن البطاقة', async () => {
    const r = await sales(`from=${D1}&to=${D1}`);
    const card = r.j.byMethod.find((m: { method: string }) => m.method === 'CARD');
    assert.equal(card?.total, 3450);
    const cash = r.j.byMethod.find((m: { method: string }) => m.method === 'CASH');
    assert.equal(cash.total, r.j.totals.total - 3450);
  });

  it('S5: فلتر الفرع يقصر الأرقام عليه، وفرع منشأة أخرى لا يُظهر شيئًا', async () => {
    const b2 = await sales(`from=${D1}&to=${D3}&branchId=${f.branch2Id}`);
    assert.equal(b2.j.totals.total, 1150);
    assert.deepEqual(b2.j.byBranch.map((b: { id: string }) => b.id), [f.branch2Id]);
    const b1 = await sales(`from=${D1}&to=${D3}&branchId=${f.branchId}`);
    const all = await sales(`from=${D1}&to=${D3}`);
    assert.equal(b1.j.totals.total + b2.j.totals.total, all.j.totals.total);
    const foreign = await sales(`from=${D1}&to=${D3}&branchId=${other.branchId}`);
    assert.ok(foreign.s === 404 || foreign.s === 400 || foreign.j.totals?.total === 0, JSON.stringify(foreign.j));
  });

  it('S6: المستخدم المحصور بفرع لا يرى غيره حتى لو طلب فرعًا آخر', async () => {
    const H = await mk(['reports.view'], 'مدير فرع 2', [f.branch2Id]);
    const r = await sales(`from=${D1}&to=${D3}`, H);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.equal(r.j.totals.total, 1150);
    const asks = await sales(`from=${D1}&to=${D3}&branchId=${f.branchId}`, H);
    assert.equal(asks.s, 403, `تسرّب فرع غير مسموح: ${JSON.stringify(asks.j)}`);
    const st = await svc(`from=${D1}&to=${D3}`, H);
    assert.equal(st.s, 200);
    assert.equal(st.j.byBranch.every((b: { branchId: string }) => b.branchId === f.branch2Id), true);
  });

  it('S7: التحقق من المدخلات والصلاحية', async () => {
    assert.equal((await sales('from=abc&to=2026-01-01')).s, 400);
    assert.equal((await sales(`from=${D1}&to=2026/01/01`)).s, 400);
    assert.equal((await svc('type=BOGUS')).s, 400);
    assert.equal((await svc('from=1/1/2026')).s, 400);
    const noPerm = await mk(['orders.view'], 'بلا تقارير', [f.branchId]);
    assert.equal((await sales(`from=${D1}&to=${D1}`, noPerm)).s, 403);
    assert.equal((await svc(`from=${D1}&to=${D1}`, noPerm)).s, 403);
    assert.equal((await call('GET', `/admin/reports/sales?from=${D1}&to=${D1}`)).s, 401);
  });

  it('S8: العزل: منشأة أخرى لا ترى مبيعاتنا', async () => {
    const r = await sales(`from=${D1}&to=${D3}`, bearer(other.ownerToken));
    assert.equal(r.s, 200);
    assert.equal(r.j.totals.total, 0);
    assert.deepEqual(r.j.byBranch, []);
    assert.deepEqual(r.j.topProducts, []);
    const st = await svc(`from=${D1}&to=${D3}`, bearer(other.ownerToken));
    assert.equal(st.j.totals.orders, 0);
  });

  it('S9: الأصناف والتصنيفات', async () => {
    const r = await sales(`from=${D1}&to=${D1}`);
    assert.equal(r.j.topProducts[0].id, f.productId);
    assert.equal(r.j.byCategory[0].id, f.categoryId);
    assert.equal(r.j.byCategory[0].netSales, r.j.topProducts[0].netSales);
  });

  it('S10: اكتمال البيانات: جهاز بطلبات معلّقة أو لم يتزامن يظهر في التقرير', async () => {
    await c.prisma.device.update({ where: { id: f.deviceId }, data: { pendingCount: 2, oldestPendingAt: new Date(), lastSyncAt: new Date() } });
    const r = await sales(`from=${D1}&to=${D1}`);
    const names = r.j.completeness.devices.map((d: { name: string }) => d.name);
    assert.ok(names.includes('كاشير 1'), JSON.stringify(r.j.completeness));
    const scoped = await sales(`from=${D1}&to=${D1}&branchId=${f.branch2Id}`);
    assert.equal(scoped.j.completeness.devices.some((d: { name: string }) => d.name === 'كاشير 1'), false);
    await c.prisma.device.update({ where: { id: f.deviceId }, data: { pendingCount: 0, oldestPendingAt: null } });
  });

  it('S11: وقت الخدمة: المتوسطات والمتأخر والتسليم', async () => {
    const r = await svc(`from=${D1}&to=${D2}`);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const t = r.j.totals;
    assert.equal(t.orders, 3); // A وB وC2 (لها بداية)؛ غيرها بلا startedAt
    assert.equal(t.delivered, 2);
    assert.equal(t.avgTake, 70); // (60 + 120 + 30) / 3
    assert.equal(t.avgHandover, 180); // (120 + 240) / 2
    assert.equal(t.avgTotal, 270); // (180 + 360) / 2
    assert.equal(t.over5min, 1); // B فقط (360 ث)
    assert.equal(t.p90Total, 342); // 180 + 0.9 × 180
    assert.deepEqual(r.j.byBranch.map((b: { branchId: string }) => b.branchId), [f.branchId]);
    assert.equal(r.j.byType[0].type, 'TAKEAWAY');
    assert.equal(r.j.byType[0].orders, 3);
    assert.equal(r.j.byHour.reduce((x: number, h: { orders: number }) => x + h.orders, 0), 3);
  });

  it('S12: وقت الخدمة: فلتر النوع، واستبعاد المراحل غير المنطقية، وفترة فارغة', async () => {
    const dt = await svc(`from=${D1}&to=${D2}&type=DRIVE_THRU`);
    assert.equal(dt.j.totals.orders, 0);
    assert.equal(dt.j.totals.avgTotal, 0);
    assert.deepEqual(dt.j.byBranch, []);
    const tk = await svc(`from=${D1}&to=${D2}&type=TAKEAWAY`);
    assert.equal(tk.j.totals.orders, 3);
    // طلب نُسي مفتوحًا ساعتين: يُحسب في العدد ولا يلوّث متوسط الأخذ (حد 60 دقيقة)
    const paid = (await c.prisma.order.findUniqueOrThrow({ where: { id: X.id } })).paidAt!;
    await c.prisma.order.update({ where: { id: X.id }, data: { startedAt: new Date(paid.getTime() - 7200_000) } });
    const r = await svc(`from=${D3}&to=${D3}`);
    assert.equal(r.j.totals.orders, 1);
    assert.equal(r.j.totals.avgTake, 0);
    assert.equal(r.j.totals.delivered, 0);
    const empty = await svc(`from=${MONTH}-20&to=${MONTH}-21`);
    assert.equal(empty.j.totals.orders, 0);
    assert.deepEqual(empty.j.byHour, []);
  });
});
