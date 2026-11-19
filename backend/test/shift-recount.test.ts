/**
 * تصحيح النقد المعدود لوردية مغلقة من لوحة التحكم، والعدّ الأعمى في الكاشير.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, paidOrder, sameBusinessDayAgo, seed, shift, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';

describe('تصحيح النقد المعدود والعدّ الأعمى', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let A: Record<string, string>;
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

  // وردية: بيع نقدي 168 ريالًا، وأُغلقت والحقل فارغ (صفر) فظهر عجز وهمي
  const s = () => shift(f, sameBusinessDayAgo(3600_000));
  let sh: ReturnType<typeof shift>;
  let closed: Record<string, unknown>;
  let dayId: string;

  it('الوردية المغلقة تظهر في ورديات اليوم بالمتوقع والمعدود والفرق', async () => {
    sh = s();
    const o = paidOrder(f, sh.id, { gross: 16800 });
    await call('POST', '/sync/push', { shifts: [sh], orders: [o] }, f.deviceHeaders);
    closed = { ...sh, closedAt: new Date().toISOString(), closingCash: 0, expectedCash: 16800 };
    const r = await call('POST', '/sync/push', { shifts: [closed], orders: [] }, f.deviceHeaders);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const day = await c.prisma.businessDay.findFirstOrThrow({ where: { companyId: f.companyId } });
    dayId = day.id;
    const list = await call('GET', `/admin/business-days/${dayId}/shifts`, undefined, A);
    assert.equal(list.s, 200, JSON.stringify(list.j));
    const row = list.j.find((x: { id: string }) => x.id === sh.id);
    assert.deepEqual([row.expectedCash, row.closingCash, row.difference, row.correction], [16800, 0, -16800, null]);
  });

  it('بلا صلاحية التصحيح: مرفوض', async () => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: 'محاسب', permissions: ['reports.view'] } });
    const u = await c.prisma.user.create({ data: { companyId: f.companyId, roleId: role.id, name: 'محاسب', email: `acc.${f.tag}@test.local` } });
    const token = signJwt({ sub: u.id, companyId: f.companyId, permissions: ['reports.view'], tv: u.tokenVersion });
    const r = await call('POST', `/admin/business-days/shifts/${sh.id}/recount`, { counted: 16800, reason: 'نقد لم يُعدّ' }, bearer(token));
    assert.equal(r.s, 403);
  });

  it('السبب مطلوب، ثم التصحيح يحفظ الرقم الأصلي ومن صحّح ولماذا، ويُسجَّل في التدقيق', async () => {
    const noReason = await call('POST', `/admin/business-days/shifts/${sh.id}/recount`, { counted: 16800, reason: '' }, A);
    assert.equal(noReason.s, 400);
    const r = await call('POST', `/admin/business-days/shifts/${sh.id}/recount`, { counted: 16800, reason: 'نقد في الدرج الثاني لم يُعدّ' }, A);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.deepEqual([r.j.closingCash, r.j.difference, r.j.previous], [16800, 0, 0]);

    const row = (await call('GET', `/admin/business-days/${dayId}/shifts`, undefined, A)).j.find((x: { id: string }) => x.id === sh.id);
    assert.equal(row.difference, 0);
    assert.equal(row.correction.original, 0);
    assert.equal(row.correction.reason, 'نقد في الدرج الثاني لم يُعدّ');
    assert.match(row.correction.by, /مالك/);

    // تصحيح ثانٍ: الأصل يبقى رقم الكاشير
    await call('POST', `/admin/business-days/shifts/${sh.id}/recount`, { counted: 16700, reason: 'إعادة عدّ' }, A);
    const db = await c.prisma.shift.findUniqueOrThrow({ where: { id: sh.id } });
    assert.deepEqual([db.closingCash, db.countedOriginal], [16700, 0]);

    // اليوم يأخذ الرقم المصحّح
    const days = await call('GET', '/admin/business-days', undefined, A);
    const d = days.j.days.find((x: { id: string }) => x.id === dayId);
    assert.equal(d.countedCash, 16700);
    assert.equal(d.cashDifference, -100);

    const audit = await c.prisma.auditLog.findFirst({ where: { companyId: f.companyId, action: 'shift.recount' }, orderBy: { createdAt: 'desc' } });
    assert.ok(audit, 'سجل التدقيق');
  });

  it('إعادة إرسال الجهاز للوردية لا تمحو التصحيح', async () => {
    const r = await call('POST', '/sync/push', { shifts: [closed], orders: [] }, f.deviceHeaders);
    assert.equal(r.s, 200);
    const db = await c.prisma.shift.findUniqueOrThrow({ where: { id: sh.id } });
    assert.equal(db.closingCash, 16700);
  });

  it('وردية مفتوحة أو في شهر مقفل: لا تُصحَّح', async () => {
    const open = s();
    await call('POST', '/sync/push', { shifts: [open], orders: [] }, f.deviceHeaders);
    const r1 = await call('POST', `/admin/business-days/shifts/${open.id}/recount`, { counted: 100, reason: 'تجربة' }, A);
    assert.equal(r1.s, 400);
    assert.match(r1.j.message, /مفتوحة/);

    const month = new Date().toISOString().slice(0, 7);
    const start = new Date(`${month}-01T00:00:00Z`);
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
    const branchId = (await c.prisma.shift.findUniqueOrThrow({ where: { id: sh.id } })).branchId;
    const lock = await c.prisma.periodClose.create({ data: { companyId: f.companyId, branchId, month, periodStart: new Date(start.getTime() - 86400_000), periodEnd: new Date(end.getTime() + 86400_000), closedById: f.ownerId, snapshot: {} } });
    const r2 = await call('POST', `/admin/business-days/shifts/${sh.id}/recount`, { counted: 16800, reason: 'بعد الإقفال' }, A);
    assert.equal(r2.s, 400);
    assert.match(r2.j.message, /مقفل/);
    await c.prisma.periodClose.delete({ where: { id: lock.id } });
  });

  it('العدّ الأعمى: يُفعَّل من بيانات المنشأة ويصل للكاشير مع المنيو', async () => {
    const before = await call('GET', '/sync/menu', undefined, f.deviceHeaders);
    assert.equal(before.j.store.blindCashCount, false);
    const company = (await call('GET', '/admin/company', undefined, A)).j;
    const r = await call('PUT', '/admin/company', { name: company.name, blindCashCount: true }, A);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const after = await call('GET', '/sync/menu', undefined, f.deviceHeaders);
    assert.equal(after.j.store.blindCashCount, true);
  });
});
