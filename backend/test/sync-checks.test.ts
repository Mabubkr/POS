/**
 * طلبات التحقق من وصول مبيعات الفروع حتى تاريخ: نتيجة كل فرع تُحفظ،
 * وإعادة الفحص تتابع غير المكتمل فقط وتعيد ما اكتمل الآن.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { businessDateOf, ymd } from '../src/org/business-day';

describe('طلبات التحقق من وصول المبيعات', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let H: Record<string, string>;
  let yesterday = '';
  let checkId = '';
  const branchOf = (r: { branches: { branchId: string; status: string; completedAt: string | null }[] }, id: string) => r.branches.find((b) => b.branchId === id)!;

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    H = bearer(f.ownerToken);
    const co = await c.prisma.company.findUniqueOrThrow({ where: { id: f.companyId } });
    yesterday = ymd(new Date(businessDateOf(new Date(), co.dayCutoffMinutes).getTime() - 86400_000));
    // الجهاز موجود منذ أيام، وآخر اتصاله قبل نهاية يوم أمس
    await c.prisma.device.update({
      where: { id: f.deviceId },
      data: { createdAt: new Date(Date.now() - 5 * 86400_000), lastSyncAt: new Date(Date.now() - 3 * 86400_000), pendingCount: 0, oldestPendingAt: null },
    });
  });
  after(async () => {
    await c.prisma.syncCheck.deleteMany({ where: { companyId: f.companyId } });
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('طلب جديد: الفرع الصامت والفرع بلا جهاز يظهران غير مكتملين', async () => {
    const r = await call('POST', '/admin/sync-checks', { untilDate: yesterday, note: 'إقفال أمس' }, H);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    checkId = r.j.id;
    assert.equal(r.j.status, 'OPEN');
    assert.equal(branchOf(r.j, f.branchId).status, 'SILENT');
    assert.equal(branchOf(r.j, f.branch2Id).status, 'NO_DEVICE');
  });

  it('بعد اتصال الجهاز: إعادة الفحص تكمل الفرع وتذكره ضمن ما اكتمل الآن', async () => {
    await c.prisma.device.update({ where: { id: f.deviceId }, data: { lastSyncAt: new Date(), pendingCount: 0 } });
    const r = await call('POST', `/admin/sync-checks/${checkId}/recheck`, {}, H);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    const b = branchOf(r.j, f.branchId);
    assert.equal(b.status, 'COMPLETE');
    assert.ok(b.completedAt);
    assert.equal(r.j.newlyComplete.length, 1);
  });

  it('المكتمل يبقى محفوظًا: لا يُعاد فحصه ولو تغيّر الجهاز لاحقًا', async () => {
    const before = (await call('GET', `/admin/sync-checks/${checkId}`, undefined, H)).j;
    await c.prisma.device.update({ where: { id: f.deviceId }, data: { pendingCount: 4, oldestPendingAt: new Date(Date.now() - 2 * 86400_000) } });
    const r = await call('POST', `/admin/sync-checks/${checkId}/recheck`, {}, H);
    const b = branchOf(r.j, f.branchId);
    assert.equal(b.status, 'COMPLETE');
    assert.equal(b.completedAt, branchOf(before, f.branchId).completedAt);
    assert.equal(r.j.newlyComplete.length, 0);
  });

  it('طلب جديد يفحص من جديد: الجهاز المعلّق يظهر', async () => {
    const r = await call('POST', '/admin/sync-checks', { untilDate: yesterday }, H);
    assert.equal(branchOf(r.j, f.branchId).status, 'PENDING');
  });

  it('يوم لم ينتهِ بعد: «لم ينتهِ»', async () => {
    const co = await c.prisma.company.findUniqueOrThrow({ where: { id: f.companyId } });
    const today = ymd(businessDateOf(new Date(), co.dayCutoffMinutes));
    const r = await call('POST', '/admin/sync-checks', { untilDate: today, branchIds: [f.branchId] }, H);
    assert.equal(r.j.branches.length, 1);
    assert.equal(r.j.branches[0].status, 'NOT_ENDED');
  });

  it('القائمة تعرض العدادات', async () => {
    const r = await call('GET', '/admin/sync-checks', undefined, H);
    const mine = r.j.find((x: { id: string }) => x.id === checkId);
    assert.equal(mine.total, 2);
    assert.equal(mine.complete, 1);
    assert.equal(mine.untilDate, yesterday);
  });

  it('إنهاء طلب قديم مفتوح: بسبب، ويبقى بنتائجه، ولا يُعاد فحصه', async () => {
    const r = await call('POST', '/admin/sync-checks', { untilDate: yesterday, note: 'قديم' }, H);
    const id = r.j.id as string;
    assert.equal((await call('POST', `/admin/sync-checks/${id}/close`, { reason: '' }, H)).s, 400);
    const done = await call('POST', `/admin/sync-checks/${id}/close`, { reason: 'فرع مغلق' }, H);
    assert.equal(done.s, 201, JSON.stringify(done.j));
    assert.equal(done.j.status, 'CLOSED');
    assert.match(done.j.note, /قديم — أُنهي: فرع مغلق/);
    assert.ok(done.j.branches.length > 0, 'النتائج باقية');
    assert.equal((await call('POST', `/admin/sync-checks/${id}/recheck`, {}, H)).s, 409);
    assert.equal((await call('POST', `/admin/sync-checks/${id}/close`, { reason: 'مرة ثانية' }, H)).s, 409);
  });
});
