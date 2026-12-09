/**
 * إدارة الفوترة الإلكترونية من اللوحة (specs/coverage-map.md، البند P0 رقم 5): الملخص، الإعدادات (التحقق وإخفاء المفتاح
 * وإعادة جدولة المعلّق)، قائمة المستندات (الفلاتر والنطاق والعزل)، إعادة المحاولة اليدوية، وتشغيل الدورة.
 * المستندات تُصدر فعليًا من طلبات مزامنة في وضع المحاكاة (التحقق المحلي، بلا اتصال بالهيئة).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { bearer, cleanup, client, Ctx, Fixture, paidOrder, seed, shift, startApp } from './helpers';
import { hashToken } from '../src/auth/device-auth.guard';
import { signJwt } from '../src/auth/crypto';
import { ZatcaService } from '../src/zatca/zatca.service';

describe('إدارة الفوترة الإلكترونية', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let zatca: ZatcaService;
  let dev2: string;
  const ids: Record<'reported' | 'rejected' | 'pending' | 'branch2', string> = { reported: '', rejected: '', pending: '', branch2: '' };

  async function sell(headers: Record<string, string>, userId: string) {
    const s = shift({ ownerId: userId } as Fixture);
    const o = paidOrder({ ...f, ownerId: userId } as Fixture, s.id);
    const r = await call('POST', '/sync/push', { shifts: [s], orders: [o] }, headers);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.equal(r.j.orders[0].result, 'accepted', JSON.stringify(r.j));
    await zatca.processOrder(o.id);
    const doc = await c.prisma.zatcaDocument.findFirstOrThrow({ where: { orderId: o.id, type: 'INVOICE' } });
    return doc.id;
  }
  const mk = async (perms: string[], extra: Record<string, unknown>, tag: string, fx = f) => {
    const role = await c.prisma.role.create({ data: { companyId: fx.companyId, name: `${tag} ${fx.tag}`, permissions: perms } });
    const u = await c.prisma.user.create({ data: { companyId: fx.companyId, roleId: role.id, name: tag, email: `${tag}.${fx.tag}@test.local`, passwordHash: 'x', ...extra } });
    return { u, h: bearer(signJwt({ sub: u.id, companyId: fx.companyId, permissions: perms, tv: u.tokenVersion })) };
  };

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    zatca = c.app.get(ZatcaService);
    await c.prisma.company.update({ where: { id: f.companyId }, data: { zatcaMode: 'SIMULATION', zatcaEnv: 'SIMULATION' } });
    const token = randomUUID();
    dev2 = (await c.prisma.device.create({ data: { branchId: f.branch2Id, type: 'CASHIER', name: 'كاشير 2', apiTokenHash: hashToken(token) } })).id;

    ids.reported = await sell(f.deviceHeaders, f.ownerId);
    ids.rejected = await sell(f.deviceHeaders, f.ownerId);
    ids.pending = await sell(f.deviceHeaders, f.ownerId);
    ids.branch2 = await sell({ 'x-device-id': dev2, authorization: `Bearer ${token}` }, f.ownerId);
    // حالات معروفة بدل انتظار المحاكاة
    await c.prisma.zatcaDocument.update({ where: { id: ids.reported }, data: { status: 'REPORTED', submittedAt: new Date() } });
    await c.prisma.zatcaDocument.update({ where: { id: ids.rejected }, data: { status: 'REJECTED', lastError: 'خطأ تحقق', attempts: 3 } });
    await c.prisma.zatcaDocument.update({ where: { id: ids.pending }, data: { status: 'PENDING', nextAttemptAt: new Date(Date.now() + 3600_000) } });
    await c.prisma.zatcaDocument.update({ where: { id: ids.branch2 }, data: { status: 'REPORTED' } });
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('Z1: الملخص يعدّ المستندات بالحالة والنوع ويعرض الوضع والرقم الضريبي', async () => {
    const r = await call('GET', '/admin/zatca/summary', undefined, O);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.equal(r.j.mode, 'SIMULATION');
    assert.equal(r.j.vatNumber, '300000000000003');
    assert.deepEqual(r.j.byStatus, { REPORTED: 2, REJECTED: 1, PENDING: 1 });
    assert.deepEqual(r.j.byType, { INVOICE: 4 });
  });

  it('Z2: الإعدادات: وضع أو بيئة غير صالحة ورابط مزوّد خاطئ → 400، ومفتاح المزوّد لا يعود أبدًا', async () => {
    assert.equal((await call('PUT', '/admin/zatca/settings', { mode: 'WRONG' }, O)).s, 400);
    assert.equal((await call('PUT', '/admin/zatca/settings', { mode: 'SIMULATION', env: 'NOPE' }, O)).s, 400);
    assert.equal((await call('PUT', '/admin/zatca/settings', { mode: 'PROVIDER', providerUrl: 'not a url' }, O)).s, 400);

    const ok = await call('PUT', '/admin/zatca/settings', { mode: 'PROVIDER', env: 'SIMULATION', providerUrl: 'http://127.0.0.1:9/provider', providerKey: 'SECRET-KEY-123' }, O);
    assert.equal(ok.s, 200, JSON.stringify(ok.j));
    assert.deepEqual(ok.j, { mode: 'PROVIDER', env: 'SIMULATION', providerUrl: 'http://127.0.0.1:9/provider', hasProviderKey: true });
    assert.ok(!JSON.stringify((await call('GET', '/admin/zatca/settings', undefined, O)).j).includes('SECRET-KEY-123'));
    const stored = await c.prisma.company.findUniqueOrThrow({ where: { id: f.companyId } });
    assert.notEqual(stored.zatcaProviderKey, 'SECRET-KEY-123', 'المفتاح مشفّر في القاعدة');

    // حفظ بلا مفتاح لا يمسحه، ورابط فارغ يمسح الرابط
    const again = await call('PUT', '/admin/zatca/settings', { mode: 'SIMULATION', providerUrl: '' }, O);
    assert.deepEqual([again.j.hasProviderKey, again.j.providerUrl, again.j.mode], [true, null, 'SIMULATION']);
  });

  it('Z3: حفظ الإعدادات يعيد جدولة المستندات المعلّقة الآن (لا غيرها)', async () => {
    await c.prisma.zatcaDocument.update({ where: { id: ids.pending }, data: { nextAttemptAt: new Date(Date.now() + 3600_000) } });
    const rejectedBefore = await c.prisma.zatcaDocument.findUniqueOrThrow({ where: { id: ids.rejected } });
    await call('PUT', '/admin/zatca/settings', { mode: 'SIMULATION' }, O);
    const p = await c.prisma.zatcaDocument.findUniqueOrThrow({ where: { id: ids.pending } });
    assert.ok(p.nextAttemptAt.getTime() <= Date.now() + 1000, 'المعلّق صار مستحقًا الآن');
    const r = await c.prisma.zatcaDocument.findUniqueOrThrow({ where: { id: ids.rejected } });
    assert.equal(r.nextAttemptAt.getTime(), rejectedBefore.nextAttemptAt.getTime(), 'المرفوض لم يُمس');
    await c.prisma.zatcaDocument.update({ where: { id: ids.pending }, data: { nextAttemptAt: new Date(Date.now() + 3600_000) } });
  });

  it('Z4: قائمة المستندات: فلتر الحالة والفرع، حالة غير صحيحة 400، الصفحات', async () => {
    const all = await call('GET', '/admin/zatca/documents', undefined, O);
    assert.equal(all.s, 200);
    assert.equal(all.j.total, 4);
    assert.equal(all.j.pageSize, 50);
    const rej = await call('GET', '/admin/zatca/documents?status=REJECTED', undefined, O);
    assert.deepEqual(rej.j.rows.map((x: { id: string }) => x.id), [ids.rejected]);
    assert.equal(rej.j.rows[0].lastError, 'خطأ تحقق');
    const b2 = await call('GET', `/admin/zatca/documents?branchId=${f.branch2Id}`, undefined, O);
    assert.deepEqual(b2.j.rows.map((x: { id: string }) => x.id), [ids.branch2]);
    assert.equal((await call('GET', '/admin/zatca/documents?status=BOGUS', undefined, O)).s, 400);
    const p2 = await call('GET', '/admin/zatca/documents?page=2', undefined, O);
    assert.deepEqual([p2.j.page, p2.j.rows.length, p2.j.total], [2, 0, 4]);
    assert.equal((await call('GET', '/admin/zatca/documents?page=abc', undefined, O)).j.page, 1, 'صفحة غير رقمية ترجع للأولى');
  });

  it('Z5: مستخدم محصور في فرع يرى مستنداته وملخصه فقط، ولا يفتح ملف فرع آخر', async () => {
    const { h } = await mk(['zatca.view'], { dataScope: 'BRANCHES' }, 'scoped').then(async (x) => {
      await c.prisma.userBranch.create({ data: { userId: x.u.id, branchId: f.branchId } });
      return x;
    });
    const list = await call('GET', '/admin/zatca/documents', undefined, h);
    assert.equal(list.s, 200, JSON.stringify(list.j));
    assert.equal(list.j.total, 3);
    assert.ok(!list.j.rows.some((x: { id: string }) => x.id === ids.branch2));
    const sum = await call('GET', '/admin/zatca/summary', undefined, h);
    assert.deepEqual(sum.j.byStatus, { REPORTED: 1, REJECTED: 1, PENDING: 1 });
    // ملف فرع آخر: 404
    assert.equal((await call('GET', `/admin/zatca/documents/${ids.branch2}/xml`, undefined, h)).s, 404);
  });

  it('Z6: الصلاحيات: العرض وحده لا يغيّر الإعدادات ولا يعيد المحاولة ولا يشغّل الدورة، وبلا صلاحية 403', async () => {
    const viewer = (await mk(['zatca.view'], {}, 'viewer')).h;
    assert.equal((await call('GET', '/admin/zatca/summary', undefined, viewer)).s, 200);
    assert.equal((await call('PUT', '/admin/zatca/settings', { mode: 'OFF' }, viewer)).s, 403);
    assert.equal((await call('POST', `/admin/zatca/documents/${ids.rejected}/retry`, {}, viewer)).s, 403);
    assert.equal((await call('POST', '/admin/zatca/run', {}, viewer)).s, 403);
    assert.equal((await call('POST', `/admin/zatca/devices/${f.deviceId}/onboard`, { otp: '123456' }, viewer)).s, 403);
    const none = (await mk(['inventory.reports'], {}, 'nozatca')).h;
    assert.equal((await call('GET', '/admin/zatca/summary', undefined, none)).s, 403);
    assert.equal((await call('GET', '/admin/zatca/settings', undefined, none)).s, 403);
    assert.equal((await rowMode()), 'SIMULATION', 'الوضع لم يتغير');
  });
  const rowMode = async () => (await c.prisma.company.findUniqueOrThrow({ where: { id: f.companyId } })).zatcaMode;

  it('Z7: إعادة المحاولة اليدوية تصفّر المحاولات وتعيد الإرسال، ومستند منشأة أخرى 404', async () => {
    const r = await call('POST', `/admin/zatca/documents/${ids.rejected}/retry`, {}, O);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal(r.j.id, ids.rejected);
    const d = await c.prisma.zatcaDocument.findUniqueOrThrow({ where: { id: ids.rejected } });
    assert.equal(d.attempts, 1, 'صُفّرت ثم احتُسبت محاولة الإرسال الجديدة');
    assert.notEqual(d.lastError, 'خطأ تحقق', 'الخطأ القديم مُسح أو استُبدل بنتيجة جديدة');
    assert.ok(['REPORTED', 'WARNING', 'REJECTED'].includes(d.status));

    assert.equal((await call('POST', `/admin/zatca/documents/${ids.rejected}/retry`, {}, bearer(other.ownerToken))).s, 404);
    assert.equal((await call('POST', `/admin/zatca/documents/${randomUUID()}/retry`, {}, O)).s, 404);
    assert.equal((await call('POST', '/admin/zatca/documents/not-a-uuid/retry', {}, O)).s, 400);
  });

  it('Z8: وضع OFF: إعادة المحاولة لا ترسل ولا تغيّر حالة المستند', async () => {
    await c.prisma.company.update({ where: { id: f.companyId }, data: { zatcaMode: 'OFF' } });
    await c.prisma.zatcaDocument.update({ where: { id: ids.pending }, data: { status: 'PENDING', attempts: 0 } });
    const r = await call('POST', `/admin/zatca/documents/${ids.pending}/retry`, {}, O);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    const d = await c.prisma.zatcaDocument.findUniqueOrThrow({ where: { id: ids.pending } });
    assert.equal(d.submittedAt, null);
    assert.equal(d.attempts, 0);
    await c.prisma.company.update({ where: { id: f.companyId }, data: { zatcaMode: 'SIMULATION' } });
  });

  it('Z9: عزل المنشآت: لا تُرى مستندات منشأتنا ولا ملخصها عند المنشأة الأخرى', async () => {
    const O2 = bearer(other.ownerToken);
    const docs = await call('GET', '/admin/zatca/documents', undefined, O2);
    assert.equal(docs.j.total, 0);
    const sum = await call('GET', '/admin/zatca/summary', undefined, O2);
    assert.deepEqual(sum.j.byStatus, {});
    assert.equal((await call('GET', `/admin/zatca/documents/${ids.reported}/xml`, undefined, O2)).s, 404);
  });

  it('Z10: تشغيل الدورة يرسل المعلّق المستحق فقط', async () => {
    await c.prisma.zatcaDocument.update({ where: { id: ids.pending }, data: { status: 'PENDING', nextAttemptAt: new Date(Date.now() - 1000), attempts: 0, submittedAt: null } });
    const future = ids.branch2;
    await c.prisma.zatcaDocument.update({ where: { id: future }, data: { status: 'PENDING', nextAttemptAt: new Date(Date.now() + 3600_000), attempts: 0, submittedAt: null } });
    const r = await call('POST', '/admin/zatca/run', {}, O);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.deepEqual(r.j, { ok: true });
    const due = await c.prisma.zatcaDocument.findUniqueOrThrow({ where: { id: ids.pending } });
    assert.ok(due.submittedAt, 'المستحق أُرسل');
    const notDue = await c.prisma.zatcaDocument.findUniqueOrThrow({ where: { id: future } });
    assert.equal(notDue.submittedAt, null, 'غير المستحق لم يُرسل');
    assert.equal(notDue.status, 'PENDING');
  });
});
