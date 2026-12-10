/**
 * العروض (admin/promotions): العزل بين الشركات، الصلاحيات، النطاق الفرعي، الإحصاءات،
 * والتحقق من المدخلات على الحواف (مسافات، أيام، فترات، تعديل عرض موقوف).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { signJwt } from '../src/auth/crypto';
import { bearer, cleanup, client, Ctx, Fixture, paidOrder, seed, settle, shift, startApp } from './helpers';

describe('العروض — مصفوفة', () => {
  let c: Ctx;
  let a: Fixture;
  let b: Fixture;
  let call: ReturnType<typeof client>;
  let A: Record<string, string>;
  let B: Record<string, string>;
  const base = { name: 'عرض اختبار', kind: 'PERCENT', value: 20 };

  before(async () => {
    c = await startApp();
    a = await seed(c.prisma);
    b = await seed(c.prisma);
    call = client(c.base);
    A = bearer(a.ownerToken);
    B = bearer(b.ownerToken);
  });
  after(async () => {
    await cleanup(c.prisma, a);
    await cleanup(c.prisma, b);
    await c.close();
  });

  /** مستخدم بدور محدد (وفروع اختيارية) داخل منشأة (أ) */
  async function userWith(permissions: string[], branchIds?: string[]) {
    const tag = `${a.tag}${Math.floor(Math.random() * 1e6)}`;
    const role = await c.prisma.role.create({ data: { companyId: a.companyId, name: `دور ${tag}`, permissions } });
    const u = await c.prisma.user.create({ data: { companyId: a.companyId, roleId: role.id, name: `م ${tag}`, email: `u.${tag}@test.local`, passwordHash: 'x', ...(branchIds ? { dataScope: 'BRANCHES' as const } : {}) } });
    for (const br of branchIds ?? []) await c.prisma.userBranch.create({ data: { userId: u.id, branchId: br } });
    return bearer(signJwt({ sub: u.id, companyId: a.companyId, permissions, tv: u.tokenVersion }));
  }

  it('P1 عزل الشركات: عرض شركة أخرى لا يُرى ولا يُعدَّل ولا يُحذف ولا يُنسخ ولا يُوقَف', async () => {
    const mine = await call('POST', '/admin/promotions', { ...base, name: 'عرض أ' }, A);
    const theirs = await call('POST', '/admin/promotions', { ...base, name: 'عرض ب' }, B);
    assert.equal(mine.s, 201, JSON.stringify(mine.j));
    assert.equal(theirs.s, 201);

    const listA = await call('GET', '/admin/promotions', undefined, A);
    const ids = (listA.j as { id: string }[]).map((p) => p.id);
    assert.ok(ids.includes(mine.j.id) && !ids.includes(theirs.j.id), 'عرض شركة أخرى ظهر في القائمة');

    assert.equal((await call('PUT', `/admin/promotions/${theirs.j.id}`, base, A)).s, 404);
    assert.equal((await call('PUT', `/admin/promotions/${theirs.j.id}/active`, { isActive: false }, A)).s, 404);
    assert.equal((await call('POST', `/admin/promotions/${theirs.j.id}/duplicate`, {}, A)).s, 404);
    assert.equal((await call('DELETE', `/admin/promotions/${theirs.j.id}`, undefined, A)).s, 404);

    const still = await c.prisma.promotion.findUnique({ where: { id: theirs.j.id } });
    assert.ok(still, 'العرض حُذف');
    assert.equal(still!.isActive, true, 'العرض أُوقف من شركة أخرى');
    assert.equal(still!.name, 'عرض ب');
    assert.equal(await c.prisma.promotion.count({ where: { companyId: b.companyId } }), 1, 'نسخة عرض ظهرت في شركة أخرى');
  });

  it('P2 لا تُربط العروض بأصناف أو فئات أو فروع شركة أخرى', async () => {
    assert.equal((await call('POST', '/admin/promotions', { ...base, productIds: [b.productId] }, A)).s, 400, 'صنف شركة أخرى');
    assert.equal((await call('POST', '/admin/promotions', { ...base, categoryIds: [b.categoryId] }, A)).s, 400, 'فئة شركة أخرى');
    assert.equal((await call('POST', '/admin/promotions', { ...base, branchIds: [b.branchId] }, A)).s, 400, 'فرع شركة أخرى');
    const ok = await call('POST', '/admin/promotions', { ...base, productIds: [a.productId], categoryIds: [a.categoryId], branchIds: [a.branchId] }, A);
    assert.equal(ok.s, 201, JSON.stringify(ok.j));
    const opt = await call('GET', '/admin/promotions/options', undefined, A);
    const text = JSON.stringify(opt.j);
    assert.ok(text.includes(a.productId) && !text.includes(b.productId) && !text.includes(b.branchId) && !text.includes(b.categoryId), 'خيارات النموذج فيها بيانات شركة أخرى');
  });

  it('P3 الصلاحيات: بلا promotions.manage ممنوع، ومدير المنيو مسموح', async () => {
    const none = await userWith(['reports.view']);
    for (const [m, p, body] of [
      ['GET', '/admin/promotions', undefined],
      ['GET', '/admin/promotions/stats', undefined],
      ['GET', '/admin/promotions/options', undefined],
      ['POST', '/admin/promotions', base],
    ] as const) {
      assert.equal((await call(m, p, body, none)).s, 403, `${m} ${p}`);
    }
    const mgr = await userWith(['promotions.manage']);
    assert.equal((await call('GET', '/admin/promotions', undefined, mgr)).s, 200);
    assert.equal((await call('POST', '/admin/promotions', base, mgr)).s, 201);
    assert.equal((await call('GET', '/admin/promotions')).s, 401, 'بلا تسجيل دخول');
  });

  it('P4 مستخدم محصور بفرع: لا يكتب في العروض (إدارة مركزية)', async () => {
    const scoped = await userWith(['promotions.manage'], [a.branchId]);
    const r = await call('POST', '/admin/promotions', base, scoped);
    assert.equal(r.s, 403, JSON.stringify(r.j));
    const mine = await call('POST', '/admin/promotions', base, A);
    assert.equal((await call('PUT', `/admin/promotions/${mine.j.id}/active`, { isActive: false }, scoped)).s, 403);
    assert.equal((await call('DELETE', `/admin/promotions/${mine.j.id}`, undefined, scoped)).s, 403);
    assert.ok(await c.prisma.promotion.findUnique({ where: { id: mine.j.id } }));
  });

  it('P5 حواف المدخلات: النسبة والمبلغ والأيام والفترة والتواريخ والكميات', async () => {
    const bad = async (patch: Record<string, unknown>, why: string) =>
      assert.equal((await call('POST', '/admin/promotions', { ...base, ...patch }, A)).s, 400, why);
    await bad({ value: 0 }, 'نسبة صفر');
    await bad({ value: 101 }, 'نسبة فوق 100');
    await bad({ value: 1.5 }, 'نسبة كسرية');
    await bad({ kind: 'AMOUNT', value: 0 }, 'مبلغ صفر');
    await bad({ kind: 'AMOUNT', value: -5 }, 'مبلغ سالب');
    await bad({ kind: 'NOPE' }, 'نوع غير معروف');
    await bad({ kind: 'BUY_GET', buyQty: 2, getQty: 1, value: 0 }, 'هدية بنسبة صفر');
    await bad({ kind: 'BUY_GET', buyQty: 0, getQty: 1, value: 100 }, 'كمية شراء صفر');
    await bad({ days: [7] }, 'يوم 7');
    await bad({ days: [-1] }, 'يوم سالب');
    await bad({ fromMinute: 1440, toMinute: 10 }, 'دقيقة 1440');
    await bad({ fromMinute: 600, toMinute: 600 }, 'فترة طولها صفر');
    await bad({ startsAt: '2030-01-02T00:00:00Z', endsAt: '2030-01-01T00:00:00Z' }, 'نهاية قبل البداية');
    await bad({ startsAt: '2030-01-01T00:00:00Z', endsAt: '2030-01-01T00:00:00Z' }, 'نهاية تساوي البداية');
    await bad({ maxUnits: 0 }, 'حد وحدات صفر');
    await bad({ maxUnits: 101 }, 'حد وحدات فوق الأقصى');
    await bad({ orderTypes: ['SPACESHIP'] }, 'نوع طلب غير معروف');
    await bad({ startsAt: 'غدًا' }, 'تاريخ غير صالح');
    await bad({ name: 'ع' }, 'اسم حرف واحد');
    await bad({ productIds: ['ليس-معرفًا'] }, 'معرّف غير UUID');
  });

  it('P6 فترة يومية تعبر منتصف الليل وأيام مكررة وتنظيف القوائم', async () => {
    const r = await call('POST', '/admin/promotions', {
      ...base, name: ' سهرة ', days: [5, 1, 5, 1], fromMinute: 1320, toMinute: 120, sizeNames: [' صغير ', 'صغير', '  '],
      productIds: [a.productId, a.productId], orderTypes: ['DINE_IN', 'DINE_IN'],
    }, A);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal(r.j.name, 'سهرة', 'الاسم لم يُقصّ');
    assert.deepEqual(r.j.days, [1, 5]);
    assert.deepEqual(r.j.sizeNames, ['صغير']);
    assert.deepEqual(r.j.productIds, [a.productId]);
    assert.deepEqual(r.j.orderTypes, ['DINE_IN']);
    assert.equal(r.j.fromMinute, 1320);
    assert.equal(r.j.toMinute, 120);
  });

  it('P7 الاسم من مسافات فقط لا يُحفظ فارغًا', async () => {
    const r = await call('POST', '/admin/promotions', { ...base, name: '   ' }, A);
    assert.equal(r.s, 400, `حُفظ عرض باسم فارغ: ${JSON.stringify(r.j)}`);
  });

  it('P8 تعديل عرض موقوف لا يعيد تفعيله', async () => {
    const p = await call('POST', '/admin/promotions', { ...base, name: 'موقوف' }, A);
    await call('PUT', `/admin/promotions/${p.j.id}/active`, { isActive: false }, A);
    // الجسم بلا isActive (كما يرسله أي عميل API لا يعرف الحقل)
    const e = await call('PUT', `/admin/promotions/${p.j.id}`, { ...base, name: 'موقوف بعد التعديل' }, A);
    assert.equal(e.s, 200, JSON.stringify(e.j));
    assert.equal(e.j.status, 'PAUSED', 'التعديل أعاد تفعيل عرض موقوف');
  });

  it('P9 الحالات: منتهٍ، ومجدول يصير سريًا بتعديل التاريخ، والنسخة تحتفظ بالإعدادات', async () => {
    const ended = await call('POST', '/admin/promotions', { ...base, startsAt: '2020-01-01T00:00:00Z', endsAt: '2020-02-01T00:00:00Z' }, A);
    assert.equal(ended.j.status, 'ENDED');
    const dup = await call('POST', `/admin/promotions/${ended.j.id}/duplicate`, {}, A);
    assert.equal(dup.s, 201);
    assert.equal(dup.j.status, 'PAUSED');
    assert.equal(dup.j.name, `${ended.j.name} (نسخة)`);
    assert.equal(dup.j.value, ended.j.value);
    assert.equal(dup.j.kind, ended.j.kind);
    assert.notEqual(dup.j.id, ended.j.id);
  });

  it('P10 الإحصاءات: آخر N يومًا، لشركتي فقط، وحدود days', async () => {
    const promo = await call('POST', '/admin/promotions', { ...base, name: 'إحصاء' }, A);
    const other = await call('POST', '/admin/promotions', { ...base, name: 'إحصاء ب' }, B);
    const s = shift(a);
    const sb = shift(b);
    const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
    const withPromo = (id: string, amount: number) => ({ promotions: [{ id, name: 'عرض', amount }] });
    const orders = [
      paidOrder(a, s.id, { extra: withPromo(promo.j.id, 300) }),
      paidOrder(a, s.id, { extra: withPromo(promo.j.id, 200) }),
      paidOrder(a, s.id, { createdAt: day(20), extra: withPromo(promo.j.id, 100) }),
      paidOrder(a, s.id, { createdAt: day(60), extra: withPromo(promo.j.id, 999) }),
    ];
    const r = await call('POST', '/sync/push', { shifts: [s], orders }, a.deviceHeaders);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const rb = await call('POST', '/sync/push', { shifts: [sb], orders: [paidOrder(b, sb.id, { extra: withPromo(other.j.id, 777) })] }, b.deviceHeaders);
    assert.equal(rb.s, 200);
    await settle(c, a.companyId);
    await settle(c, b.companyId);

    const st = await call('GET', '/admin/promotions/stats?days=30', undefined, A);
    assert.equal(st.s, 200, JSON.stringify(st.j));
    const mine = st.j.items.find((x: { id: string }) => x.id === promo.j.id);
    assert.ok(mine, 'العرض غائب من الإحصاءات');
    assert.equal(mine.uses, 3, 'الطلب القديم (60 يومًا) دخل في آخر 30');
    assert.equal(mine.orders, 3);
    assert.equal(mine.amount, 600);
    assert.ok(!JSON.stringify(st.j).includes(other.j.id), 'إحصاءات شركة أخرى ظهرت');

    const wide = await call('GET', '/admin/promotions/stats?days=90', undefined, A);
    assert.equal(wide.j.items.find((x: { id: string }) => x.id === promo.j.id).amount, 1599);

    assert.equal((await call('GET', '/admin/promotions/stats?days=99999', undefined, A)).j.days, 365);
    assert.equal((await call('GET', '/admin/promotions/stats?days=abc', undefined, A)).j.days, 30);
    assert.equal((await call('GET', '/admin/promotions/stats?days=-5', undefined, A)).j.days, 1);
  });

  it('P11 الحذف لا يمس الطلبات القديمة، والمعرّف الفاسد 400', async () => {
    const p = await call('POST', '/admin/promotions', { ...base, name: 'للحذف' }, A);
    const s = shift(a);
    const o = paidOrder(a, s.id, { extra: { promotions: [{ id: p.j.id, name: 'للحذف', amount: 50 }] } });
    assert.equal((await call('POST', '/sync/push', { shifts: [s], orders: [o] }, a.deviceHeaders)).s, 200);
    await settle(c, a.companyId);
    assert.equal((await call('DELETE', `/admin/promotions/${p.j.id}`, undefined, A)).s, 200);
    const saved = await c.prisma.order.findUnique({ where: { id: o.id } });
    assert.ok(saved, 'الطلب اختفى مع العرض');
    assert.equal(JSON.stringify(saved!.promotions).includes('للحذف'), true, 'اسم العرض ضاع من الطلب');
    assert.equal((await call('DELETE', `/admin/promotions/${p.j.id}`, undefined, A)).s, 404, 'حذف مرتين');
    assert.equal((await call('DELETE', '/admin/promotions/ليس-معرفًا', undefined, A)).s, 400);
    assert.equal((await call('PUT', `/admin/promotions/${randomUUID()}`, base, A)).s, 404);
  });

  it('P12 يُسجَّل في سجل التدقيق: إنشاء وتعديل وتفعيل ونسخ وحذف', async () => {
    const p = await call('POST', '/admin/promotions', { ...base, name: 'تدقيق' }, A);
    await call('PUT', `/admin/promotions/${p.j.id}`, { ...base, name: 'تدقيق 2' }, A);
    await call('PUT', `/admin/promotions/${p.j.id}/active`, { isActive: false }, A);
    const d = await call('POST', `/admin/promotions/${p.j.id}/duplicate`, {}, A);
    await call('DELETE', `/admin/promotions/${d.j.id}`, undefined, A);
    const rows = await c.prisma.auditLog.findMany({ where: { companyId: a.companyId, entity: 'promotion' }, select: { action: true } });
    const actions = new Set(rows.map((r) => r.action));
    for (const x of ['promotion.create', 'promotion.update', 'promotion.toggle', 'promotion.duplicate', 'promotion.delete']) {
      assert.ok(actions.has(x), `غاب من التدقيق: ${x} (الموجود: ${[...actions].join(',')})`);
    }
  });
});
