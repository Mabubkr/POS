/**
 * التحليلات الذكية (specs/coverage-map.md، البند P0 رقم 6): الحالات غير المعتادة، تنبيهات سلامة الطلبات ومراجعتها،
 * هندسة المنيو، الملخص اليومي، تنبيهات المزامنة، والصلاحية ونطاق الفروع والعزل بين المنشآت.
 * البيانات في اليوم الثالث قبل اليوم (داخل نافذة 7 أيام دائمًا مهما كان وقت التشغيل).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, paidOrder, seed, settle, shift, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';

const DAY = 86400_000;
const threeDaysAgo = (() => {
  const d = new Date(Date.now() - 3 * DAY);
  d.setUTCHours(9, 0, 0, 0);
  return d.toISOString();
})();

describe('التحليلات الذكية', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let H2: Record<string, string>;
  let orders: ReturnType<typeof paidOrder>[];
  const flag: Record<'price' | 'unknown' | 'disc' | 'old', string> = { price: '', unknown: '', disc: '', old: '' };

  const get = (path: string, h = O) => call('GET', `/admin/insights/${path}`, undefined, h);
  const mk = async (perms: string[], tag: string, branchIds: string[]) => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `${tag} ${f.tag}`, permissions: perms } });
    const u = await c.prisma.user.create({ data: { companyId: f.companyId, roleId: role.id, name: tag, email: `${tag}.${f.tag}@test.local`, passwordHash: 'x', dataScope: 'BRANCHES' } });
    for (const b of branchIds) await c.prisma.userBranch.create({ data: { userId: u.id, branchId: b } });
    return bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: perms, tv: u.tokenVersion }));
  };

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    H2 = await mk(['insights.view'], 'مدير فرع 2', [f.branch2Id]);

    // 44 طلبًا مدفوعًا لكاشير واحد في يوم ضمن النافذة، ثم نُلغي 4 منها: نسبة إلغاء 9.1% (أعلى من حد 5%)
    const s = shift(f, threeDaysAgo);
    orders = Array.from({ length: 44 }, () => paidOrder(f, s.id, { createdAt: threeDaysAgo }));
    const r = await call('POST', '/sync/push', { shifts: [s], orders }, f.deviceHeaders);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    await settle(c, f.companyId);
    for (const o of orders.slice(10, 14)) await c.prisma.order.update({ where: { id: o.id }, data: { status: 'VOIDED' } });

    // تنبيهات سلامة الطلبات: اثنان بالفرع الأول وواحد بالفرع الثاني وقديم (40 يومًا)
    // جهاز بطلبات عالقة منذ 30 ساعة (قبل أي استدعاء: نتيجة المزامنة تُخزَّن 5 دقائق لكل منشأة ونطاق)
    await c.prisma.device.update({ where: { id: f.deviceId }, data: { pendingCount: 3, oldestPendingAt: new Date(Date.now() - 30 * 3600_000), lastSeenAt: new Date() } });
    const mkFlag = async (orderId: string, branchId: string, kind: string, amount: number, createdAt = new Date()) =>
      (await c.prisma.orderFlag.create({ data: { companyId: f.companyId, branchId, orderId, userId: f.ownerId, kind, amount, text: `تنبيه ${kind}`, createdAt } })).id;
    flag.price = await mkFlag(orders[0].id, f.branchId, 'PRICE_BELOW_MENU', 500);
    flag.unknown = await mkFlag(orders[1].id, f.branchId, 'UNKNOWN_PRODUCT', 300);
    flag.disc = await mkFlag(orders[2].id, f.branch2Id, 'DISCOUNT_UNAUTHORIZED', 200);
    flag.old = await mkFlag(orders[3].id, f.branchId, 'VOID_UNAUTHORIZED', 900, new Date(Date.now() - 40 * DAY));
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('I1: الصلاحية: بلا insights.view ممنوع، وبلا توكن 401، والمالك يصل لكل التقارير', async () => {
    const noPerm = await mk(['reports.view'], 'بلا تحليلات', [f.branchId]);
    for (const p of ['anomalies', 'flags', 'menu', 'digest', 'sync', 'franchise', 'margin', 'benchmark', 'channels']) {
      assert.equal((await get(p, noPerm)).s, 403, `${p} بلا صلاحية`);
      assert.equal((await call('GET', `/admin/insights/${p}`)).s, 401, `${p} بلا توكن`);
      const ok = await get(p);
      assert.equal(ok.s, 200, `${p}: ${JSON.stringify(ok.j)}`);
    }
    const rv = await call('POST', `/admin/insights/flags/${flag.price}/review`, {}, noPerm);
    assert.equal(rv.s, 403);
  });

  it('I2: الحالات غير المعتادة: نسبة إلغاء أعلى من الحد تُرصد للكاشير وللفرع', async () => {
    const r = await get('anomalies');
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.equal(r.j.days, 7);
    const voids = r.j.findings.filter((x: { metric: string }) => x.metric === 'void');
    const cashier = voids.find((x: { level: string }) => x.level === 'cashier');
    const branch = voids.find((x: { level: string }) => x.level === 'branch');
    assert.ok(cashier, JSON.stringify(r.j.findings));
    assert.ok(branch);
    assert.equal(cashier.id, f.ownerId);
    assert.equal(cashier.events, 4);
    assert.equal(cashier.amount, 4 * 1150);
    assert.equal(cashier.severity, 'medium'); // 9.1% أقل من ضعف الحد
    assert.ok(Math.abs(cashier.value - 4 / 44) < 1e-9);
    assert.equal(branch.id, f.branchId);
    // لا خصومات ولا مرتجعات في البيانات فلا تُرصد
    assert.equal(r.j.findings.some((x: { metric: string }) => x.metric === 'discount' || x.metric === 'refund'), false);
    assert.equal(r.j.checked.cashiers, 1);
  });

  it('I3: الحالات غير المعتادة: قيمة days غير المسموحة تعود للافتراضي، والنطاق والعزل', async () => {
    assert.equal((await get('anomalies?days=5')).j.days, 7);
    assert.equal((await get('anomalies?days=abc')).j.days, 7);
    assert.equal((await get('anomalies?days=30')).j.days, 30);
    const scoped = await get('anomalies', H2);
    assert.equal(scoped.s, 200);
    assert.deepEqual(scoped.j.findings, []);
    const foreign = await get('anomalies', bearer(other.ownerToken));
    assert.deepEqual(foreign.j.findings, []);
  });

  it('I4: تنبيهات السلامة: القائمة والملخص المفتوح ونافذة الأيام', async () => {
    const r = await get('flags');
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.equal(r.j.days, 7);
    assert.deepEqual(r.j.items.map((i: { id: string }) => i.id).sort(), [flag.price, flag.unknown, flag.disc].sort());
    const sumOf = (k: string) => r.j.open.find((o: { kind: string }) => o.kind === k);
    assert.equal(sumOf('PRICE_BELOW_MENU').count, 1);
    assert.equal(sumOf('PRICE_BELOW_MENU').amount, 500);
    assert.equal(sumOf('DISCOUNT_UNAUTHORIZED').amount, 200);
    assert.equal(r.j.open.some((o: { kind: string }) => o.kind === 'VOID_UNAUTHORIZED'), false, 'القديم خارج النافذة');
    const item = r.j.items.find((i: { id: string }) => i.id === flag.price);
    assert.equal(item.cashier, `مالك ${f.tag}`);
    assert.equal(item.branch, 'الفرع الأول');
    assert.equal(item.order.id, orders[0].id);
    const wide = await get('flags?days=90');
    assert.equal(wide.j.items.length, 4);
    assert.equal((await get('flags?days=5')).j.days, 7, 'قيمة غير مسموحة');
  });

  it('I5: مراجعة التنبيه: تُسجَّل وتخرج من المفتوح وتبقى في الكل، والملاحظة تُقصّ', async () => {
    const r = await call('POST', `/admin/insights/flags/${flag.price}/review`, { note: '  تمت المراجعة  ' }, O);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.deepEqual(r.j, { ok: true });
    const row = await c.prisma.orderFlag.findUniqueOrThrow({ where: { id: flag.price } });
    assert.ok(row.reviewedAt);
    assert.equal(row.reviewedById, f.ownerId);
    assert.equal(row.reviewNote, 'تمت المراجعة');
    const open = await get('flags');
    assert.equal(open.j.items.some((i: { id: string }) => i.id === flag.price), false);
    assert.equal(open.j.open.some((o: { kind: string }) => o.kind === 'PRICE_BELOW_MENU'), false);
    const all = await get('flags?open=0');
    const rev = all.j.items.find((i: { id: string }) => i.id === flag.price);
    assert.equal(rev.reviewNote, 'تمت المراجعة');
    assert.equal(rev.reviewedBy, `مالك ${f.tag}`);
    // ملاحظة فارغة تصير null
    assert.equal((await call('POST', `/admin/insights/flags/${flag.unknown}/review`, { note: '   ' }, O)).s, 200);
    assert.equal((await c.prisma.orderFlag.findUniqueOrThrow({ where: { id: flag.unknown } })).reviewNote, null);
  });

  it('I6: مراجعة التنبيه: تحقق المدخلات وعزل المنشآت ونطاق الفروع', async () => {
    const bad = await call('POST', '/admin/insights/flags/not-a-uuid/review', {}, O);
    assert.equal(bad.s, 400);
    const long = await call('POST', `/admin/insights/flags/${flag.old}/review`, { note: 'x'.repeat(501) }, O);
    assert.equal(long.s, 400);
    assert.equal((await call('POST', `/admin/insights/flags/${flag.old}/review`, { note: 'x'.repeat(500) }, O)).s, 200);
    const missing = await call('POST', '/admin/insights/flags/00000000-0000-4000-8000-000000000000/review', {}, O);
    assert.equal(missing.s, 404);
    // منشأة أخرى
    assert.equal((await call('POST', `/admin/insights/flags/${flag.disc}/review`, {}, bearer(other.ownerToken))).s, 404);
    assert.equal((await get('flags', bearer(other.ownerToken))).j.items.length, 0);
    // مدير الفرع الثاني يرى تنبيه فرعه فقط ولا يراجع تنبيه فرع آخر
    const mine = await get('flags?open=0&days=90', H2);
    assert.deepEqual(mine.j.items.map((i: { id: string }) => i.id), [flag.disc]);
    assert.equal((await call('POST', `/admin/insights/flags/${flag.unknown}/review`, {}, H2)).s, 404);
    assert.equal((await call('POST', `/admin/insights/flags/${flag.disc}/review`, { note: 'ok' }, H2)).s, 200);
    assert.ok((await c.prisma.orderFlag.findUniqueOrThrow({ where: { id: flag.disc } })).reviewedAt);
  });

  it('I7: هندسة المنيو: صنف بلا وصفة مصنّف «غير معروف» ولا يُحسب ربحه', async () => {
    const r = await get('menu');
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.equal(r.j.days, 30);
    const it = r.j.items.find((i: { productId: string }) => i.productId === f.productId);
    assert.ok(it, JSON.stringify(r.j.items));
    assert.equal(it.class, 'UNKNOWN');
    assert.equal(it.marginPct, null);
    assert.ok(it.qty >= 40 && it.qty <= 44, `الكمية ${it.qty}`);
    assert.ok(r.j.summary.UNKNOWN >= 1);
    assert.equal(r.j.summary.STAR + r.j.summary.PLOWHORSE + r.j.summary.PUZZLE + r.j.summary.DOG + r.j.summary.UNKNOWN, r.j.items.length);
    assert.equal((await get('menu?days=45')).j.days, 30);
    assert.equal((await get('menu?days=60')).j.days, 60);
    assert.deepEqual((await get('menu', bearer(other.ownerToken))).j.items, []);
  });

  it('I8: الملخص اليومي يذكر الحالات غير المعتادة ويعزل المنشآت', async () => {
    const r = await get('digest');
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.ok(Array.isArray(r.j.lines) && r.j.lines.length > 0);
    assert.ok(r.j.lines.some((l: { text: string }) => l.text.includes('حالة غير معتادة')), JSON.stringify(r.j.lines));
    for (const l of r.j.lines) assert.ok(['good', 'bad', 'info'].includes(l.tone));
    const foreign = await get('digest', bearer(other.ownerToken));
    assert.equal(foreign.j.lines.some((l: { text: string }) => l.text.includes('حالة غير معتادة')), false);
    assert.ok(foreign.j.lines.some((l: { text: string }) => l.text.includes('لا حالات غير معتادة')));
  });

  it('I9: المزامنة: جهاز بطلبات عالقة أكثر من يوم ينبّه بخطورة عالية ضمن نطاق فرعه', async () => {
    const r = await get('sync');
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const a = r.j.alerts.find((x: { kind: string; device?: string }) => x.kind === 'pending' && x.device === 'كاشير 1');
    assert.ok(a, JSON.stringify(r.j.alerts));
    assert.equal(a.severity, 'high');
    assert.equal(a.branch, 'الفرع الأول');
    assert.ok(r.j.devices.pending >= 1);
    // مدير الفرع الثاني لا يرى جهاز الفرع الأول، ومنشأة أخرى لا ترى شيئًا
    assert.equal((await get('sync', H2)).j.alerts.some((x: { device?: string }) => x.device === 'كاشير 1'), false);
    assert.equal((await get('sync', bearer(other.ownerToken))).j.alerts.some((x: { device?: string }) => x.device === 'كاشير 1'), false);
    // أقل من ساعتين: لا تنبيه
    await c.prisma.device.update({ where: { id: f.deviceId }, data: { oldestPendingAt: new Date(Date.now() - 30 * 60_000) } });
    const b1 = await mk(['insights.view'], 'مدير فرع 1', [f.branchId]); // نطاق جديد = حساب جديد بلا كاش
    assert.equal((await get('sync', b1)).j.alerts.some((x: { kind: string; device?: string }) => x.kind === 'pending' && x.device === 'كاشير 1'), false);
    await c.prisma.device.update({ where: { id: f.deviceId }, data: { pendingCount: 0, oldestPendingAt: null } });
  });

  it('I10: بقية التقارير: قيم days المسموحة وغير المسموحة', async () => {
    assert.equal((await get('channels')).j.days, 30);
    assert.equal((await get('channels?days=7')).j.days, 30);
    assert.equal((await get('channels?days=90')).j.days, 90);
    assert.equal((await get('franchise')).j.days, 28);
    assert.equal((await get('franchise?days=56')).j.days, 56);
    assert.equal((await get('benchmark?days=10')).j.days, 28);
    const m = await get('margin');
    assert.ok(Array.isArray(m.j.products));
  });
});
