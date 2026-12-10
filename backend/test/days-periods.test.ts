/**
 * أيام العمل والورديات والإقفال الشهري والمرتجعات بعد الإقفال (specs/coverage-map.md، P2 بند 13).
 * الأوقات بتوقيت الرياض (UTC+3) وبداية يوم العمل الافتراضية 4:00 ص.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { bearer, cleanup, client, Ctx, Fixture, paidOrder, sameBusinessDayAgo, seed, settle, shift, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';

describe('أيام العمل والورديات والإقفال الشهري', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let A: Record<string, string>;

  const push = (shifts: unknown[], orders: unknown[] = []) => call('POST', '/sync/push', { shifts, orders }, f.deviceHeaders);
  const sh = (openedAt: string, closedAt?: string) => ({
    ...shift(f, openedAt), ...(closedAt ? { closedAt, closingCash: 0, expectedCash: 0 } : {}),
  });
  const day = (date: string, branchId = f.branchId) => c.prisma.businessDay.findFirst({ where: { branchId, date: new Date(`${date}T00:00:00Z`) } });
  const login = (perms: string[], name: string, scopeBranch?: string) => async () => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `${name} ${f.tag}`, permissions: perms } });
    const u = await c.prisma.user.create({
      data: { companyId: f.companyId, roleId: role.id, name, email: `${name}.${f.tag}@test.local`, passwordHash: 'x', ...(scopeBranch ? { dataScope: 'BRANCHES' as const } : {}) },
    });
    if (scopeBranch) await c.prisma.userBranch.create({ data: { userId: u.id, branchId: scopeBranch } });
    return bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: perms, tv: u.tokenVersion }));
  };

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    A = bearer(f.ownerToken);
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('D1: وردية تعبر بداية اليوم: طلباتها كلها في يوم الوردية لا اليوم التقويمي', async () => {
    // فُتحت 03:30 صباح 10 مارس (قبل 4:00) فيومها 9 مارس، وطلباتها بعد 4:00 تبقى فيه
    const s1 = sh('2026-03-10T00:30:00.000Z', '2026-03-10T05:00:00.000Z');
    const s2 = sh('2026-03-10T06:00:00.000Z', '2026-03-10T14:00:00.000Z');
    const r = await push([s1, s2], [
      paidOrder(f, s1.id, { createdAt: '2026-03-10T01:30:00.000Z' }),
      paidOrder(f, s1.id, { createdAt: '2026-03-10T02:15:00.000Z' }),
      paidOrder(f, s2.id, { createdAt: '2026-03-10T07:00:00.000Z', gross: 2300 }),
    ]);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    await settle(c, f.companyId);
    const orders = await c.prisma.order.findMany({ where: { companyId: f.companyId }, orderBy: { createdAt: 'asc' } });
    assert.deepEqual(orders.map((o) => o.businessDate.toISOString().slice(0, 10)), ['2026-03-09', '2026-03-09', '2026-03-10']);
    const list = await call('GET', '/admin/business-days?from=2026-03-09&to=2026-03-10', undefined, A);
    assert.equal(list.s, 200, JSON.stringify(list.j));
    const row = (d: string) => list.j.days.find((x: { date: string }) => x.date === d);
    assert.equal(row('2026-03-09').orders, 2);
    assert.equal(row('2026-03-10').orders, 1);
    assert.equal(row('2026-03-09').status, 'CLOSED', 'يوم مضى وأُغلقت ورديته يُقفل تلقائيًا');
  });

  it('D2: نطاق التاريخ وصيغته في قائمة الأيام', async () => {
    assert.equal((await call('GET', '/admin/business-days?from=2026-03-01&to=2026-03-02x', undefined, A)).s, 400);
    assert.equal((await call('GET', '/admin/business-days?from=2026-01-01&to=2026-12-31', undefined, A)).s, 400, 'أكثر من 92 يومًا');
    assert.equal((await call('GET', '/admin/business-days?from=2026-03-09&to=2026-03-09', undefined, A)).s, 200);
  });

  let closeId = '';
  let marchTotal = 0;
  let todayShift: ReturnType<typeof shift>;
  let s3: ReturnType<typeof sh>;

  it('D3: الشهر يُقفل بأيام العمل: وردية بعد منتصف ليل آخر يوم تتبع الشهر نفسه', async () => {
    // وردية 00:30 صباح 1 أبريل = يوم 31 مارس
    s3 = sh('2026-03-31T21:30:00.000Z', '2026-04-01T02:00:00.000Z');
    await push([s3], [paidOrder(f, s3.id, { createdAt: '2026-03-31T22:00:00.000Z' })]);
    await settle(c, f.companyId);
    const o = await c.prisma.order.findFirstOrThrow({ where: { companyId: f.companyId, createdAt: new Date('2026-03-31T22:00:00.000Z') } });
    assert.equal(o.businessDate.toISOString().slice(0, 10), '2026-03-31');
    const mar = await call('GET', `/admin/periods/check?branchId=${f.branchId}&month=2026-03`, undefined, A);
    assert.equal(mar.s, 200, JSON.stringify(mar.j));
    assert.equal(mar.j.snapshot.orders, 4, 'الطلب بعد منتصف الليل داخل مارس');
    const apr = await call('GET', `/admin/periods/check?branchId=${f.branchId}&month=2026-04`, undefined, A);
    assert.equal(apr.j.snapshot.orders, 0);
    // الإقفال: لا جهاز كان موجودًا في الشهر (الجهاز حديث)، فيلزم الإجبار
    const noForce = await call('POST', '/admin/periods/close', { branchId: f.branchId, month: '2026-03' }, A);
    assert.equal(noForce.s, 409, JSON.stringify(noForce.j));
    const done = await call('POST', '/admin/periods/close', { branchId: f.branchId, month: '2026-03', force: true }, A);
    assert.equal(done.s, 201, JSON.stringify(done.j));
    assert.equal(done.j.forced, true);
    assert.equal(done.j.snapshot.orders, 4);
    closeId = done.j.id;
    marchTotal = done.j.snapshot.total;
  });

  it('D4: تصحيح نقد وردية بعد إقفال شهرها مرفوض، حتى لو فُتحت بعد منتصف الليل', async () => {
    const early = await c.prisma.shift.findFirstOrThrow({ where: { branchId: f.branchId, openedAt: new Date('2026-03-10T00:30:00.000Z') } });
    const r1 = await call('POST', `/admin/business-days/shifts/${early.id}/recount`, { counted: 500, reason: 'تصحيح بعد الإقفال' }, A);
    assert.equal(r1.s, 400, JSON.stringify(r1.j));
    // يوم عمله 31 مارس لكنها فُتحت 1 أبريل بالتقويم
    const r2 = await call('POST', `/admin/business-days/shifts/${s3.id}/recount`, { counted: 500, reason: 'تصحيح بعد الإقفال' }, A);
    assert.equal(r2.s, 400, `يوم عملها في شهر مقفل: ${JSON.stringify(r2.j)}`);
    assert.match(JSON.stringify(r2.j), /مقفل/);
    assert.equal((await c.prisma.shift.findUniqueOrThrow({ where: { id: s3.id } })).closingCash, 0, 'لم يتغير');
  });

  it('D5: طلب يصل بعد الإقفال بتاريخ داخل الشهر يُعلَّم متأخرًا ولا يغيّر اللقطة', async () => {
    const late = paidOrder(f, s3.id, { createdAt: '2026-03-31T23:00:00.000Z', gross: 3450 });
    const r = await push([s3], [late]);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    await settle(c, f.companyId);
    const o = await c.prisma.order.findUniqueOrThrow({ where: { id: late.id } });
    assert.equal(o.lateSync, true);
    const detail = await call('GET', `/admin/periods/${closeId}/late`, undefined, A);
    assert.equal(detail.s, 200);
    assert.deepEqual(detail.j.orders.map((x: { id: string }) => x.id), [late.id]);
    const list = await call('GET', '/admin/periods?month=2026-03', undefined, A);
    assert.equal(list.j[0].lateOrders, 1);
    assert.equal(list.j[0].lateTotal, 3450);
    assert.equal(list.j[0].snapshot.orders, 4, 'اللقطة المقفلة كما هي');
    // طلب في وردية يومها بعد الشهر: ليس متأخرًا
    const s4 = sh('2026-04-01T06:00:00.000Z', '2026-04-01T14:00:00.000Z');
    const ok = paidOrder(f, s4.id, { createdAt: '2026-04-01T07:00:00.000Z' });
    await push([s4], [ok]);
    await settle(c, f.companyId);
    assert.equal((await c.prisma.order.findUniqueOrThrow({ where: { id: ok.id } })).lateSync, false);
  });

  it('D6: المرتجع بعد الإقفال يُحسب في فترته هو، ويُرفض الزائد والمجهول', async () => {
    const original = await c.prisma.order.findFirstOrThrow({ where: { companyId: f.companyId, createdAt: new Date('2026-03-31T22:00:00.000Z') }, include: { items: true } });
    const today = shift(f, sameBusinessDayAgo(3600_000));
    todayShift = today;
    const refund = (gross: number, extra: Record<string, unknown> = {}) => paidOrder(f, today.id, { gross, extra: { status: 'REFUNDED', refundOfId: original.id, ...extra } });
    const full = refund(original.total);
    const r1 = await push([today], [full]);
    assert.equal(r1.s, 200, JSON.stringify(r1.j));
    await settle(c, f.companyId);
    const saved = await c.prisma.order.findUniqueOrThrow({ where: { id: full.id } });
    assert.equal(saved.status, 'REFUNDED');
    assert.equal(saved.lateSync, false, 'مرتجع اليوم ليس تسوية متأخرة');
    assert.equal(saved.businessDate.getTime(), (await c.prisma.shift.findUniqueOrThrow({ where: { id: today.id } })).businessDate.getTime());
    // مارس المقفلة لم تتغير
    const mar = await c.prisma.periodClose.findUniqueOrThrow({ where: { id: closeId } });
    assert.equal((mar.snapshot as { total: number }).total, marchTotal, 'لقطة مارس كما أُقفلت');
    // مرتجع ثانٍ يتجاوز الأصل، ومرتجع طلب غير موجود
    const over = refund(500);
    const ghost = paidOrder(f, today.id, { extra: { status: 'REFUNDED', refundOfId: randomUUID() } });
    const r2 = await push([], [over, ghost]);
    const res = (id: string) => r2.j.orders.find((x: { id: string }) => x.id === id);
    assert.equal(res(over.id).result, 'rejected', JSON.stringify(r2.j));
    assert.equal(res(ghost.id).result, 'rejected');
    // الشهر الحالي: صافي سالب يظهر في فترته
    const month = new Date().toISOString().slice(0, 7);
    const cur = await call('GET', `/admin/periods/check?branchId=${f.branchId}&month=${month}`, undefined, A);
    assert.equal(cur.s, 200, JSON.stringify(cur.j));
    assert.equal(cur.j.snapshot.refundOrders >= 1, true);
  });

  it('P1: الإقفال: صيغة الشهر والمستقبل والتكرار والتزامن وإعادة الفتح', async () => {
    const close = (month: string, extra: Record<string, unknown> = {}, h = A, branchId = f.branchId) => call('POST', '/admin/periods/close', { branchId, month, force: true, ...extra }, h);
    assert.equal((await close('2026-13')).s, 400);
    assert.equal((await close('26-01')).s, 400);
    assert.equal((await close('2999-01')).s, 400, 'شهر لم ينتهِ');
    assert.equal((await close('2026-01', {}, A, randomUUID())).s, 404);
    assert.equal((await close('2026-03')).s, 409, 'مقفل مسبقًا');
    // طلبان متزامنان لنفس الشهر: واحد ينجح والآخر 409 (لا 500)
    const [x, y] = await Promise.all([close('2026-01'), close('2026-01')]);
    assert.deepEqual([x.s, y.s].sort(), [201, 409], `${x.s}/${y.s} ${JSON.stringify(x.j)} ${JSON.stringify(y.j)}`);
    assert.equal(await c.prisma.periodClose.count({ where: { branchId: f.branchId, month: '2026-01' } }), 1);
    // إعادة الفتح ثم الإقفال من جديد
    const id = (await c.prisma.periodClose.findFirstOrThrow({ where: { branchId: f.branchId, month: '2026-01' } })).id;
    assert.equal((await call('DELETE', `/admin/periods/${id}`, undefined, A)).s, 200);
    assert.equal((await close('2026-01')).s, 201);
    // دفعة: الفرع المقفل يُتخطى
    const batch = await call('POST', '/admin/periods/close-batch', { month: '2026-01', branchIds: [f.branchId] }, A);
    assert.equal(batch.j.closed, 0);
    assert.equal(batch.j.skipped.length, 1);
  });

  it('P2: جهاز عليه طلبات لم تُرسل يمنع الإقفال، والإجبار يمرّ ويُسجَّل', async () => {
    await c.prisma.device.create({
      data: { branchId: f.branch2Id, type: 'CASHIER', name: `قديم ${f.tag}`, apiTokenHash: 'x', createdAt: new Date('2025-01-01T00:00:00Z'), lastSyncAt: new Date('2025-12-05T00:00:00Z'), pendingCount: 3, oldestPendingAt: new Date('2025-11-20T00:00:00Z') },
    });
    const chk = await call('GET', `/admin/periods/check?branchId=${f.branch2Id}&month=2025-11`, undefined, A);
    assert.equal(chk.j.blockers.length, 1, JSON.stringify(chk.j));
    assert.equal(chk.j.ready, false);
    const no = await call('POST', '/admin/periods/close', { branchId: f.branch2Id, month: '2025-11' }, A);
    assert.equal(no.s, 409);
    assert.equal(no.j.blockers.length, 1);
    const yes = await call('POST', '/admin/periods/close', { branchId: f.branch2Id, month: '2025-11', force: true, notes: 'مراجعة' }, A);
    assert.equal(yes.s, 201);
    assert.equal(yes.j.forced, true);
    assert.equal(yes.j.notes, 'مراجعة');
  });

  it('P3: الصلاحيات ونطاق الفرع في الإقفال وأيام العمل', async () => {
    const viewer = await login(['reports.view'], 'مشاهد')();
    assert.equal((await call('GET', '/admin/periods', undefined, viewer)).s, 200);
    assert.equal((await call('POST', '/admin/periods/close', { branchId: f.branchId, month: '2025-10', force: true }, viewer)).s, 403);
    assert.equal((await call('DELETE', `/admin/periods/${closeId}`, undefined, viewer)).s, 403);
    assert.equal((await call('GET', '/admin/periods', undefined, {})).s, 401);
    // مدير فرع واحد: لا يقفل ولا يفحص فرعًا آخر
    const mgr = await login(['periods.close', 'reports.view'], 'مدير-فرع', f.branchId)();
    const chk = await call('GET', `/admin/periods/check?branchId=${f.branch2Id}&month=2025-09`, undefined, mgr);
    assert.ok([403, 404].includes(chk.s), `فحص فرع آخر: ${chk.s}`);
    const cl = await call('POST', '/admin/periods/close', { branchId: f.branch2Id, month: '2025-09', force: true }, mgr);
    assert.ok([403, 404].includes(cl.s), `إقفال فرع آخر: ${cl.s}`);
    assert.equal(await c.prisma.periodClose.count({ where: { branchId: f.branch2Id, month: '2025-09' } }), 0);
    const mine = await call('POST', '/admin/periods/close', { branchId: f.branchId, month: '2025-09', force: true }, mgr);
    assert.equal(mine.s, 201, JSON.stringify(mine.j));
    // أيام الفرع الآخر
    const other = await c.prisma.businessDay.create({ data: { companyId: f.companyId, branchId: f.branch2Id, date: new Date('2026-02-01T00:00:00Z'), status: 'OPEN' } });
    for (const [m, p] of [['GET', `/admin/business-days/${other.id}/cash-movements`], ['GET', `/admin/business-days/${other.id}/shifts`], ['POST', `/admin/business-days/${other.id}/close`]] as const) {
      const r = await call(m, p, undefined, mgr);
      assert.ok([403, 404].includes(r.s), `${m} ${p.split('/').pop()}: ${r.s}`);
    }
    // قائمة الأيام تُقيَّد بفروعه
    const list = await call('GET', '/admin/business-days?from=2026-02-01&to=2026-02-01', undefined, mgr);
    assert.equal(list.j.days.filter((d: { branchId: string }) => d.branchId === f.branch2Id).length, 0);
  });

  it('D7: إقفال اليوم يدويًا: وردية مفتوحة تمنعه، وبعد إغلاقها يُقفل', async () => {
    // وردية مرتجع D6 المفتوحة في اليوم نفسه تمنع الإقفال أيضًا
    const open = shift(f, sameBusinessDayAgo(1800_000));
    await push([open]);
    const d = await c.prisma.businessDay.findFirstOrThrow({ where: { branchId: f.branchId, status: 'OPEN' }, orderBy: { date: 'desc' } });
    const blocked = await call('POST', `/admin/business-days/${d.id}/close`, undefined, A);
    assert.equal(blocked.s, 400, JSON.stringify(blocked.j));
    assert.match(JSON.stringify(blocked.j), /وردية/);
    const done = (s: ReturnType<typeof shift>, endsDay: boolean) => ({ ...s, closedAt: new Date().toISOString(), closingCash: 0, expectedCash: 0, ...(endsDay ? { endsDay: true } : {}) });
    await push([done(todayShift, false), done(open, true)]);
    const ok = await call('POST', `/admin/business-days/${d.id}/close`, undefined, A);
    assert.ok([200, 201].includes(ok.s), JSON.stringify(ok.j));
    assert.equal((await c.prisma.businessDay.findUniqueOrThrow({ where: { id: d.id } })).status, 'CLOSED');
    // إقفاله ثانية لا يضرّ
    assert.ok([200, 201].includes((await call('POST', `/admin/business-days/${d.id}/close`, undefined, A)).s));
  });
});
