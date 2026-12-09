/**
 * طرق الدفع (specs/coverage-map.md، P1): الإنشاء التلقائي للافتراضية، الإنشاء والتحقق، التعديل (الكود ثابت، منع تغيير
 * التصنيف بعد الاستخدام)، الإيقاف (واحدة مفعّلة على الأقل)، الصلاحيات، العزل، وظهور الطريقة في تقرير المبيعات.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, paidOrder, seed, settle, shift, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';

const prev = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 10, 9, 0, 0));
const DAY = prev.toISOString().slice(0, 10);

type T = { id: string; code: string; name: string; kind: string; isActive: boolean; used: boolean; sortOrder: number; requiresRef: boolean; glAccount: string | null; nameEn: string | null };

describe('طرق الدفع', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;

  const list = async (h = O) => (await call('GET', '/admin/tenders', undefined, h)).j as T[];
  const create = (body: Record<string, unknown>, h = O) => call('POST', '/admin/tenders', body, h);
  const update = (id: string, body: Record<string, unknown>, h = O) => call('PUT', `/admin/tenders/${id}`, body, h);
  const mk = async (perms: string[], tag: string) => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `${tag} ${f.tag}`, permissions: perms } });
    const u = await c.prisma.user.create({ data: { companyId: f.companyId, roleId: role.id, name: tag, email: `${tag}.${f.tag}@test.local`, passwordHash: 'x' } });
    return bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: perms, tv: u.tokenVersion }));
  };

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('T1: أول طلب للقائمة ينشئ الطرق الافتراضية مرتبة ولا يكرّرها', async () => {
    assert.equal(await c.prisma.tender.count({ where: { companyId: f.companyId } }), 0);
    const a = await list();
    assert.deepEqual(a.map((t) => t.code), ['CASH', 'MADA', 'CARD', 'ONLINE']);
    assert.deepEqual(a.map((t) => t.kind), ['CASH', 'CARD', 'CARD', 'ONLINE']);
    assert.equal(a.every((t) => t.isActive && !t.used), true);
    const b = await list();
    assert.deepEqual(b.map((t) => t.id), a.map((t) => t.id));
    assert.equal(await c.prisma.tender.count({ where: { companyId: f.companyId } }), 4);
  });

  it('T2: القائمة تتطلب تسجيل دخول فقط (التقارير تحتاجها) والكتابة تتطلب org.settings', async () => {
    assert.equal((await call('GET', '/admin/tenders')).s, 401);
    const viewer = await mk(['orders.view'], 'عارض');
    assert.equal((await call('GET', '/admin/tenders', undefined, viewer)).s, 200);
    const cash = (await list())[0];
    assert.equal((await create({ code: 'XPAY', name: 'x', kind: 'ONLINE' }, viewer)).s, 403);
    assert.equal((await update(cash.id, { code: 'CASH', name: 'x', kind: 'CASH' }, viewer)).s, 403);
    const admin = await mk(['org.settings'], 'مسؤول');
    assert.equal((await create({ code: 'ADM1', name: 'عبر المسؤول', kind: 'OTHER' }, admin)).s, 201);
  });

  it('T3: الإنشاء: الكود يُكبَّر والاسم يُقصّ والقيم الافتراضية', async () => {
    const r = await create({ code: 'stcpay', name: '  إس تي سي باي  ', kind: 'ONLINE', glAccount: '  110200 ', nameEn: ' STC Pay ' });
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal(r.j.code, 'STCPAY');
    assert.equal(r.j.name, 'إس تي سي باي');
    assert.equal(r.j.nameEn, 'STC Pay');
    assert.equal(r.j.glAccount, '110200');
    assert.equal(r.j.requiresRef, false);
    assert.equal(r.j.isActive, true);
    assert.equal(r.j.sortOrder, 0);
    assert.equal(r.j.companyId, f.companyId);
    const bare = await create({ code: 'BARE', name: 'بلا تفاصيل', kind: 'OTHER' });
    assert.equal(bare.j.glAccount, null);
    assert.equal(bare.j.nameEn, null);
    assert.ok((await list()).some((t) => t.code === 'STCPAY'));
  });

  it('T4: الإنشاء: التحقق من الكود المكرر والصيغة والاسم والتصنيف', async () => {
    const dup = await create({ code: 'Cash', name: 'مكرر', kind: 'CASH' });
    assert.equal(dup.s, 400, JSON.stringify(dup.j));
    for (const code of ['', 'مدى', 'A B', '-X', 'X'.repeat(21), 'A!']) {
      assert.equal((await create({ code, name: 'س', kind: 'CASH' })).s, 400, `كود: ${code}`);
    }
    assert.equal((await create({ code: 'OKX1', name: '', kind: 'CASH' })).s, 400);
    assert.equal((await create({ code: 'OKX2', name: 'ا'.repeat(31), kind: 'CASH' })).s, 400);
    assert.equal((await create({ code: 'OKX3', name: 'ا'.repeat(30), kind: 'CASH' })).s, 201);
    assert.equal((await create({ code: 'OKX4', name: 'س', kind: 'BITCOIN' })).s, 400);
    assert.equal((await create({ code: 'OKX5', name: 'س' })).s, 400);
    assert.equal((await create({ code: 'A', name: 'حرف واحد', kind: 'OTHER' })).s, 201);
    assert.equal((await create({ code: 'A_B-1', name: 'رموز مسموحة', kind: 'OTHER' })).s, 201);
  });

  it('T5: التعديل: الاسم والحساب والترتيب، والكود ثابت (بصرف النظر عن حالة الأحرف)', async () => {
    const t = (await list()).find((x) => x.code === 'MADA')!;
    const r = await update(t.id, { code: 'mada', name: 'مدى (شبكة)', kind: 'CARD', glAccount: '110300', requiresRef: true, sortOrder: 7, nameEn: 'mada' });
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.equal(r.j.name, 'مدى (شبكة)');
    assert.equal(r.j.glAccount, '110300');
    assert.equal(r.j.requiresRef, true);
    assert.equal(r.j.sortOrder, 7);
    assert.equal(r.j.code, 'MADA');
    const ren = await update(t.id, { code: 'MADA2', name: 'مدى', kind: 'CARD' });
    assert.equal(ren.s, 400, JSON.stringify(ren.j));
    // PUT بدل PATCH: الحقول الاختيارية غير المرسلة تعود للافتراضي
    const reset = await update(t.id, { code: 'MADA', name: 'مدى', kind: 'CARD' });
    assert.equal(reset.j.requiresRef, false);
    assert.equal(reset.j.glAccount, null);
    assert.equal(reset.j.sortOrder, 0);
    assert.equal((await update(t.id, { code: 'MADA', name: '', kind: 'CARD' })).s, 400);
    assert.equal((await update('not-a-uuid', { code: 'MADA', name: 'x', kind: 'CARD' })).s, 400);
    assert.equal((await update('00000000-0000-4000-8000-000000000000', { code: 'MADA', name: 'x', kind: 'CARD' })).s, 404);
  });

  it('T6: تغيير التصنيف مسموح قبل الاستخدام وممنوع بعده، وعلامة «مستخدمة»', async () => {
    const t = (await list()).find((x) => x.code === 'ONLINE')!;
    const ok = await update(t.id, { code: 'ONLINE', name: 'مدفوع أونلاين', kind: 'OTHER' });
    assert.equal(ok.s, 200, JSON.stringify(ok.j));
    assert.equal(ok.j.kind, 'OTHER');
    await update(t.id, { code: 'ONLINE', name: 'مدفوع أونلاين', kind: 'ONLINE' });

    const s = shift(f, `${DAY}T06:00:00.000Z`);
    const o = paidOrder(f, s.id, { gross: 2300, createdAt: `${DAY}T09:00:00.000Z` });
    const push = await call('POST', '/sync/push', { shifts: [s], orders: [o] }, f.deviceHeaders);
    assert.equal(push.s, 200, JSON.stringify(push.j));
    await settle(c, f.companyId);
    await c.prisma.payment.updateMany({ where: { orderId: o.id }, data: { tenderId: t.id, method: 'ONLINE' } });

    assert.equal((await list()).find((x) => x.id === t.id)!.used, true);
    const blocked = await update(t.id, { code: 'ONLINE', name: 'مدفوع أونلاين', kind: 'CASH' });
    assert.equal(blocked.s, 400, JSON.stringify(blocked.j));
    // الاسم والحساب يتغيران بعد الاستخدام، والتصنيف نفسه (بلا تغيير) مقبول
    const same = await update(t.id, { code: 'ONLINE', name: 'أونلاين (تطبيقات)', kind: 'ONLINE', glAccount: '110400' });
    assert.equal(same.s, 200, JSON.stringify(same.j));
    assert.equal(same.j.name, 'أونلاين (تطبيقات)');
  });

  it('T7: تظهر الطريقة باسمها وكودها في تقرير المبيعات بعد تعديلها', async () => {
    const r = await call('GET', `/admin/reports/sales?from=${DAY}&to=${DAY}`, undefined, O);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const row = r.j.byTender.find((x: { code: string }) => x.code === 'ONLINE');
    assert.ok(row, JSON.stringify(r.j.byTender));
    assert.equal(row.name, 'أونلاين (تطبيقات)');
    assert.equal(row.kind, 'ONLINE');
    assert.equal(row.total, 2300);
    assert.equal(r.j.byTender.reduce((x: number, y: { total: number }) => x + y.total, 0), r.j.totals.total);
  });

  it('T8: الإيقاف: لا يُوقف آخر طريقة مفعّلة، وتبقى المستخدمة قابلة للإيقاف', async () => {
    const all = await list();
    const [keep, ...rest] = all;
    for (const t of rest) {
      const r = await update(t.id, { code: t.code, name: t.name, kind: t.kind, isActive: false, glAccount: t.glAccount ?? undefined });
      assert.equal(r.s, 200, `${t.code}: ${JSON.stringify(r.j)}`);
      assert.equal(r.j.isActive, false);
    }
    const last = await update(keep.id, { code: keep.code, name: keep.name, kind: keep.kind, isActive: false });
    assert.equal(last.s, 400, JSON.stringify(last.j));
    assert.equal((await list()).filter((t) => t.isActive).length, 1);
    // إعادة التفعيل
    const back = await update(rest[0].id, { code: rest[0].code, name: rest[0].name, kind: rest[0].kind, isActive: true });
    assert.equal(back.j.isActive, true);
    // إيقاف طريقة مفعّلة مكرّرًا (غير مفعّلة أصلًا) لا يُرفض
    const again = await update(rest[1].id, { code: rest[1].code, name: rest[1].name, kind: rest[1].kind, isActive: false });
    assert.equal(again.s, 200);
  });

  it('T9: العزل: منشأة أخرى لا ترى طرقنا ولا تعدّلها ويصح تكرار الكود بين المنشآت', async () => {
    const ours = (await list()).find((t) => t.code === 'STCPAY')!;
    const H = bearer(other.ownerToken);
    const theirs = await list(H);
    assert.equal(theirs.some((t) => t.id === ours.id || t.code === 'STCPAY'), false);
    assert.deepEqual(theirs.map((t) => t.code).slice(0, 4), ['CASH', 'MADA', 'CARD', 'ONLINE']);
    assert.equal((await update(ours.id, { code: 'STCPAY', name: 'اختراق', kind: 'ONLINE' }, H)).s, 404);
    assert.equal((await create({ code: 'STCPAY', name: 'عندنا نفس الكود', kind: 'ONLINE' }, H)).s, 201);
    assert.equal((await list()).find((t) => t.id === ours.id)!.name, 'إس تي سي باي');
  });
});
