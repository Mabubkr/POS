/**
 * سجل التدقيق (/admin/audit) ودخول الدعم الفني المؤقت (/admin/support-access، /platform/companies/:id/support-*):
 * الفلاتر والترقيم والعزل بين المنشآت، ودورة منح الإذن وإلغائه، وجلسة الدعم قراءة فقط أو قراءة وتعديل،
 * وأن كل دخول يُسجَّل في سجل المنشأة.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';
import { forgetGrant } from '../src/auth/support-access';

type Row = { id: string; action: string; entity: string | null; entityId: string | null; entityName: string | null; userId: string | null; userName: string | null; createdAt: string };

describe('سجل التدقيق', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let alice: string, bob: string;
  const list = (q = '', h = O) => call('GET', `/admin/audit${q ? `?${q}` : ''}`, undefined, h);

  async function log(companyId: string, d: { action: string; entity?: string; entityId?: string; entityName?: string; userId?: string | null; userName?: string | null; at: string; label?: string }) {
    await c.prisma.auditLog.create({
      data: { companyId, action: d.action, label: d.label ?? 'حدث اختبار', entity: d.entity ?? null, entityId: d.entityId ?? null, entityName: d.entityName ?? null, userId: d.userId ?? null, userName: d.userName ?? null, createdAt: new Date(d.at) },
    });
  }

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    alice = f.ownerId;
    bob = (await c.prisma.user.create({ data: { companyId: f.companyId, roleId: f.ownerRoleId, name: 'Bob Cashier', email: `bob.${f.tag}@test.local`, passwordHash: 'x' } })).id;

    // مارس 2025 بتوقيت الرياض (+03:00)
    await log(f.companyId, { action: 'product.update', entity: 'product', entityId: 'p1', entityName: 'Latte Special', userId: alice, userName: 'Alice', at: '2025-03-10T10:00:00Z' });
    await log(f.companyId, { action: 'product.create', entity: 'product', entityId: 'p2', entityName: 'إسبريسو مضاعف', userId: bob, userName: 'Bob Cashier', at: '2025-03-11T10:00:00Z' });
    await log(f.companyId, { action: 'role.update', entity: 'role', entityId: 'r1', entityName: 'كاشير', userId: alice, userName: 'Alice', at: '2025-03-11T22:00:00Z' }); // 12 مارس 01:00 بالرياض
    await log(f.companyId, { action: 'auth.login', userId: null, userName: 'Hacker', at: '2025-03-12T10:00:00Z' }); // محاولة بلا مستخدم معروف
    await log(other.companyId, { action: 'product.update', entity: 'product', entityId: 'x1', entityName: 'Latte Special', userId: other.ownerId, userName: 'Other Owner', at: '2025-03-10T10:00:00Z' });
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('A1: يلزم تسجيل الدخول وصلاحية audit.view', async () => {
    assert.equal((await call('GET', '/admin/audit')).s, 401);
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `بلا تدقيق ${f.tag}`, permissions: ['menu.products'] } });
    const u = await c.prisma.user.create({ data: { companyId: f.companyId, roleId: role.id, name: 'موظف', email: `na.${f.tag}@test.local`, passwordHash: 'x' } });
    const H = bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: ['menu.products'], tv: u.tokenVersion }));
    assert.equal((await list('', H)).s, 403);
  });

  it('A2: يعرض أحداث المنشأة فقط والأحدث أولًا', async () => {
    const r = await list('entity=product&action=product');
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const rows: Row[] = r.j.rows;
    assert.deepEqual(rows.map((x) => x.entityId), ['p2', 'p1']);
    assert.equal(rows.some((x) => x.entityId === 'x1'), false);
    const all: Row[] = (await list()).j.rows;
    assert.equal(all.length, 4);
    assert.deepEqual(all.map((x) => +new Date(x.createdAt)), [...all.map((x) => +new Date(x.createdAt))].sort((a, b) => b - a));
  });

  it('A3: الفلاتر: الكيان، معرّف الكيان، المستخدم، بادئة الإجراء', async () => {
    assert.equal((await list('entity=role')).j.rows.length, 1);
    assert.deepEqual((await list('entityId=p1')).j.rows.map((x: Row) => x.action), ['product.update']);
    assert.equal((await list(`userId=${bob}`)).j.rows.length, 1);
    assert.equal((await list(`userId=${alice}`)).j.rows.length, 2);
    // بادئة الإجراء: product. تطابق update وcreate
    assert.equal((await list('action=product.')).j.rows.length, 2);
    assert.equal((await list('action=product.create')).j.rows.length, 1);
    assert.equal((await list('action=oduct')).j.rows.length, 0, 'البحث بالبادئة لا بالاحتواء');
  });

  it('A4: البحث q بلا حساسية لحالة الأحرف في اسم الكيان واسم المستخدم', async () => {
    assert.equal((await list('q=latte')).j.rows.length, 1);
    assert.equal((await list('q=LATTE%20SPECIAL')).j.rows.length, 1);
    assert.equal((await list('q=bob')).j.rows.length, 1);
    assert.equal((await list(`q=${encodeURIComponent('إسبريسو')}`)).j.rows.length, 1);
    assert.equal((await list('q=nomatch')).j.rows.length, 0);
    // رموز البحث الخاصة تُعامل نصًا عاديًا
    assert.equal((await list('q=%25')).j.rows.length, 0);
  });

  it('A5: فلتر التاريخ بتوقيت الرياض: من/إلى يشملان اليوم كاملًا', async () => {
    const day = async (q: string) => (await list(q)).j.rows.map((x: Row) => x.action).sort();
    // 11 مارس بالرياض = من 10/3 21:00Z إلى 11/3 21:00Z: حدث 11/3 10:00Z فقط
    assert.deepEqual(await day('from=2025-03-11&to=2025-03-11'), ['product.create']);
    // حدث 11/3 22:00Z هو 12 مارس 01:00 بالرياض
    assert.deepEqual(await day('from=2025-03-12&to=2025-03-12'), ['auth.login', 'role.update']);
    assert.deepEqual(await day('from=2025-03-10&to=2025-03-10'), ['product.update']);
    assert.equal((await list('from=2025-03-13')).j.rows.length, 0);
  });

  it('A6: «before» لا يوسّع حد «to»', async () => {
    // to=10 مارس يعني حتى نهاية 10 مارس، وbefore أبعد منه لا يُظهر أحداثًا أحدث
    const r = await list(`to=2025-03-10&before=${encodeURIComponent('2025-03-20T00:00:00Z')}`);
    assert.equal(r.s, 200);
    assert.deepEqual(r.j.rows.map((x: Row) => x.action), ['product.update']);
  });

  it('A7: تاريخ غير صالح يرجع 400 لا 500', async () => {
    assert.equal((await list('from=garbage')).s, 400);
    assert.equal((await list('to=2025-13-45')).s, 400);
    assert.equal((await list('before=not-a-date')).s, 400);
  });

  it('A8: قائمة المستخدمين للفلتر: مستخدمو المنشأة فقط بلا الأحداث بلا مستخدم', async () => {
    const users: { id: string; name: string }[] = (await list()).j.users;
    assert.deepEqual(users.map((u) => u.id).sort(), [alice, bob].sort());
    assert.equal(users.some((u) => u.name === 'Other Owner' || u.name === 'Hacker'), false);
  });

  it('A9: الترقيم: 100 صف والباقي بـ before، و«more» صحيحة', async () => {
    const base = Date.UTC(2025, 5, 1, 9, 0, 0);
    await c.prisma.auditLog.createMany({
      data: Array.from({ length: 105 }, (_, i) => ({ companyId: f.companyId, action: 'bulk.item', label: 'دفعة', entity: 'bulk', entityId: `b${i}`, createdAt: new Date(base + i * 1000) })),
    });
    const p1 = (await list('entity=bulk')).j;
    assert.equal(p1.rows.length, 100);
    assert.equal(p1.more, true);
    assert.equal(p1.rows[0].entityId, 'b104');
    const last: string = p1.rows[99].createdAt;
    const p2 = (await list(`entity=bulk&before=${encodeURIComponent(last)}`)).j;
    assert.equal(p2.rows.length, 5);
    assert.equal(p2.more, false);
    assert.deepEqual(p2.rows.map((x: Row) => x.entityId), ['b4', 'b3', 'b2', 'b1', 'b0']);
  });

  it('A10: منشأة أخرى لا ترى أحداث هذه المنشأة', async () => {
    const r = (await list('', bearer(other.ownerToken))).j;
    assert.equal(r.rows.length, 1);
    assert.equal(r.rows[0].entityId, 'x1');
    assert.equal((await list(`entityId=p1`, bearer(other.ownerToken))).j.rows.length, 0);
  });
});

describe('دخول الدعم الفني المؤقت', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let support: Record<string, string>, sales: Record<string, string>, manager: Record<string, string>;
  let adminIds: string[] = [];
  let supportAdminId = '';

  const grant = (body: Record<string, unknown>, h = O) => call('POST', '/admin/support-access', body, h);
  const session = (companyId = f.companyId, h = support) => call('POST', `/platform/companies/${companyId}/support-session`, undefined, h);
  const auditOf = async (action: string) => (await call('GET', `/admin/audit?action=${action}`, undefined, O)).j.rows as { action: string; userName: string | null; meta: any; entityId: string }[];
  const supportUser = async (role: 'OWNER' | 'MANAGER' | 'SUPPORT' | 'SALES', name: string) => {
    const a = await c.prisma.platformAdmin.create({ data: { name, email: `${role.toLowerCase()}.${f.tag}.${adminIds.length}@platform.local`, passwordHash: 'x', role } });
    adminIds.push(a.id);
    return { id: a.id, h: bearer(signJwt({ sub: a.id, companyId: '', permissions: [], scope: 'platform', tv: a.tokenVersion })) };
  };
  const tender = (code: string, extra: Record<string, unknown> = {}) => ({ code, name: `دفع ${code}`, kind: 'OTHER', ...extra });

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    const s = await supportUser('SUPPORT', 'سارة الدعم');
    supportAdminId = s.id;
    support = s.h;
    sales = (await supportUser('SALES', 'سالم المبيعات')).h;
    manager = (await supportUser('MANAGER', 'منى المديرة')).h;
  });
  after(async () => {
    await c.prisma.platformAdmin.deleteMany({ where: { id: { in: adminIds } } });
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('S1: المنح يلزمه تسجيل الدخول وصلاحية org.users', async () => {
    assert.equal((await call('POST', '/admin/support-access', { hours: 1, mode: 'READ' })).s, 401);
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `منتجات ${f.tag}`, permissions: ['menu.products'] } });
    const u = await c.prisma.user.create({ data: { companyId: f.companyId, roleId: role.id, name: 'موظف المنتجات', email: `pr.${f.tag}@test.local`, passwordHash: 'x' } });
    const H = bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: ['menu.products'], tv: u.tokenVersion }));
    assert.equal((await grant({ hours: 1, mode: 'READ' }, H)).s, 403);
    assert.equal((await call('GET', '/admin/support-access', undefined, H)).s, 403);
    // الحالة لمن لا يملك الصلاحية: لا شيء بدل رفض
    const st = await call('GET', '/admin/support-access/status', undefined, H);
    assert.equal(st.s, 200);
    assert.equal(st.j.active, null);
  });

  it('S2: التحقق من المدخلات: المدة والنمط والسبب', async () => {
    assert.equal((await grant({ hours: 5, mode: 'READ' })).s, 400);
    assert.equal((await grant({ hours: 4, mode: 'ADMIN' })).s, 400);
    assert.equal((await grant({ hours: 4 })).s, 400);
    assert.equal((await grant({ hours: 4, mode: 'READ', reason: 'س'.repeat(301) })).s, 400);
    assert.equal((await grant({ hours: 4, mode: 'READ', ticketId: 'not-a-uuid' })).s, 400);
    assert.equal((await call('GET', '/admin/support-access', undefined, O)).j.history.length, 0, 'لا شيء يُنشأ عند الرفض');
  });

  it('S3: منح إذن قراءة لأربع ساعات: يظهر ساريًا ويُسجَّل في التدقيق', async () => {
    const r = await grant({ hours: 4, mode: 'READ', reason: '  مشكلة في تقرير المبيعات  ' });
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal(r.j.state, 'ACTIVE');
    assert.equal(r.j.mode, 'READ');
    assert.equal(r.j.reason, 'مشكلة في تقرير المبيعات', 'السبب يُقصّ');
    const hours = (+new Date(r.j.expiresAt) - Date.now()) / 3600_000;
    assert.ok(hours > 3.9 && hours <= 4, `المدة ${hours}`);
    const l = (await call('GET', '/admin/support-access', undefined, O)).j;
    assert.equal(l.active.id, r.j.id);
    assert.equal((await call('GET', '/admin/support-access/status', undefined, O)).j.active.id, r.j.id);
    const a = await auditOf('support.grant');
    assert.equal(a.length, 1);
    assert.equal(a[0].meta.hours, 4);
    assert.equal(a[0].entityId, r.j.id);
  });

  it('S4: إذن واحد ساري: الجديد يحل محل القديم ويُلغيه بوسم الاستبدال', async () => {
    const before = (await call('GET', '/admin/support-access', undefined, O)).j.active;
    const r = await grant({ hours: 24, mode: 'EDIT' });
    assert.equal(r.s, 201);
    const l = (await call('GET', '/admin/support-access', undefined, O)).j;
    assert.equal(l.active.id, r.j.id);
    assert.equal(l.active.mode, 'EDIT');
    const old = l.history.find((g: { id: string }) => g.id === before.id);
    assert.equal(old.state, 'REVOKED');
    assert.match(old.revokedByName, /استُبدل بإذن جديد/);
    assert.equal(l.history.filter((g: { state: string }) => g.state === 'ACTIVE').length, 1);
  });

  it('S5: التذكرة: من منشأة أخرى مرفوضة، ومن المنشأة تُكتب فيها رسالة', async () => {
    const mk = (companyId: string, byId: string) => c.prisma.supportTicket.create({ data: { companyId, createdById: byId, createdByName: 'م', subject: 'مشكلة' } });
    const foreign = await mk(other.companyId, other.ownerId);
    assert.equal((await grant({ hours: 1, mode: 'READ', ticketId: foreign.id })).s, 400);
    const mine = await mk(f.companyId, f.ownerId);
    const r = await grant({ hours: 1, mode: 'READ', ticketId: mine.id });
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal(r.j.ticketId, mine.id);
    const msgs = await c.prisma.supportMessage.findMany({ where: { ticketId: mine.id } });
    assert.equal(msgs.length, 1);
    assert.match(msgs[0].body, /قراءة فقط/);
    assert.match(msgs[0].body, /1 ساعة/);
  });

  it('S6: واجهة المنصة: دور المبيعات ممنوع وغير المسجّل ورمز المنشأة مرفوضان', async () => {
    const path = `/platform/companies/${f.companyId}/support-access`;
    assert.equal((await call('GET', path)).s, 401);
    assert.equal((await call('GET', path, undefined, O)).s, 401, 'رمز مدير المنشأة لا يصلح للمنصة');
    assert.equal((await call('GET', path, undefined, sales)).s, 403);
    assert.equal((await session(f.companyId, sales)).s, 403);
    assert.equal((await call('POST', `/platform/companies/${f.companyId}/support-session`)).s, 401);
    const ok = await call('GET', path, undefined, support);
    assert.equal(ok.s, 200);
    assert.equal(ok.j.active.mode, 'READ', 'آخر إذن ساري هو إذن التذكرة (قراءة)');
    assert.equal((await call('GET', path, undefined, manager)).s, 200);
  });

  it('S7: بدء الجلسة بلا إذن ساري: 400، ومنشأة غير موجودة: 404', async () => {
    const r = await session(other.companyId);
    assert.equal(r.s, 400);
    assert.match(r.j.message, /لا يوجد إذن/);
    assert.equal((await session('00000000-0000-4000-8000-000000000000')).s, 404);
    assert.equal((await call('POST', '/platform/companies/not-uuid/support-session', undefined, support)).s, 400);
  });

  it('S8: جلسة قراءة فقط: القراءة تعمل والكتابة ممنوعة، وتُسجَّل باسم عضو الفريق', async () => {
    // الإذن الساري الآن (ساعة، قراءة)
    const r = await session();
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.equal(r.j.mode, 'READ');
    const left = (+new Date(r.j.expiresAt) - Date.now()) / 3600_000;
    assert.ok(left > 0.9 && left <= 1, `الجلسة لا تتجاوز مدة الإذن: ${left}`);
    const S = bearer(r.j.token);
    assert.equal((await call('GET', '/admin/tenders', undefined, S)).s, 200);
    const w = await call('POST', '/admin/tenders', tender('SUP1'), S);
    assert.equal(w.s, 403);
    assert.match(w.j.message, /للقراءة فقط/);
    assert.equal((await call('GET', '/admin/tenders', undefined, O)).j.some((t: { code: string }) => t.code === 'SUP1'), false);

    const a = await auditOf('support.session');
    assert.equal(a.length, 1);
    assert.equal(a[0].userName, 'سارة الدعم (الدعم الفني)');
    assert.equal(a[0].meta.platformAdminId, supportAdminId);
    const g = await c.prisma.supportAccess.findFirstOrThrow({ where: { companyId: f.companyId, revokedAt: null, expiresAt: { gt: new Date() } } });
    assert.equal(g.useCount, 1);
    assert.equal(g.lastUsedBy, 'سارة الدعم');
  });

  it('S9: جلسة قراءة وتعديل: الجلسة لا تتجاوز ساعتين ولو كان الإذن 24 ساعة، والتعديل يعمل', async () => {
    await grant({ hours: 24, mode: 'EDIT' });
    const r = await session();
    assert.equal(r.j.mode, 'EDIT');
    const left = (+new Date(r.j.expiresAt) - Date.now()) / 3600_000;
    assert.ok(left > 1.9 && left <= 2, `الجلسة ساعتان على الأكثر: ${left}`);
    const S = bearer(r.j.token);
    assert.equal((await call('POST', '/admin/tenders', tender('SUP2'), S)).s, 201);
    assert.equal((await call('GET', '/admin/tenders', undefined, O)).j.some((t: { code: string }) => t.code === 'SUP2'), true);
    // الجلسة تقرأ سجل التدقيق أيضًا
    assert.equal((await call('GET', '/admin/audit', undefined, S)).s, 200);
  });

  it('S10: حتى مع إذن التعديل: كلمات المرور وPIN وصفحة الأذونات وكتابة /auth ممنوعة', async () => {
    const S = bearer((await session()).j.token);
    for (const key of ['password', 'pin', 'pinCode', 'apiToken', 'secret']) {
      const r = await call('POST', '/admin/tenders', tender(`K${key}`.slice(0, 8).toUpperCase(), { [key]: 'x1234' }), S);
      assert.equal(r.s, 403, `${key}: ${JSON.stringify(r.j)}`);
    }
    assert.equal((await call('GET', '/admin/support-access', undefined, S)).s, 403);
    assert.equal((await call('POST', '/admin/support-access', { hours: 72, mode: 'EDIT' }, S)).s, 403);
    assert.equal((await call('POST', '/auth/logout-all', undefined, S)).s, 403);
  });

  it('S11: لا يُنشأ إلا مستخدم داخلي واحد للدعم، ولا يظهر في الموظفين', async () => {
    await session();
    await session();
    const sys = await c.prisma.user.findMany({ where: { companyId: f.companyId, isSystem: true } });
    assert.equal(sys.length, 1);
    assert.equal(sys[0].isActive, false);
    assert.equal(sys[0].passwordHash, null);
  });

  it('S12: الإلغاء: يوقف الجلسة المفتوحة فورًا، ويتكرر دون خطأ، ومنشأة أخرى لا تلغي', async () => {
    const live = (await call('GET', '/admin/support-access', undefined, O)).j.active;
    const S = bearer((await session()).j.token);
    assert.equal((await call('GET', '/admin/tenders', undefined, S)).s, 200);

    assert.equal((await call('POST', `/admin/support-access/${live.id}/revoke`, undefined, bearer(other.ownerToken))).s, 404, 'إذن منشأة أخرى');
    assert.equal((await call('POST', `/admin/support-access/${live.id}/revoke`)).s, 401);
    const r = await call('POST', `/admin/support-access/${live.id}/revoke`, undefined, O);
    assert.equal(r.s, 200);
    assert.equal(r.j.state, 'REVOKED');
    assert.equal(r.j.revokedByName, `مالك ${f.tag}`);

    const dead = await call('GET', '/admin/tenders', undefined, S);
    assert.equal(dead.s, 401);
    assert.match(dead.j.message, /انتهى إذن دخول الدعم/);
    assert.equal((await session()).s, 400, 'لا جلسة جديدة بعد الإلغاء');
    // إلغاء مكرر لا يغيّر شيئًا
    const again = await call('POST', `/admin/support-access/${live.id}/revoke`, undefined, O);
    assert.equal(again.s, 200);
    assert.equal(again.j.state, 'REVOKED');
    assert.equal((await call('POST', '/admin/support-access/not-uuid/revoke', undefined, O)).s, 400);
    assert.equal((await auditOf('support.revoke')).length, 1, 'الإلغاء المكرر لا يكرر السجل');
    assert.equal((await call('GET', '/admin/support-access/status', undefined, O)).j.active, null);
  });

  it('S13: انتهاء مدة الإذن يُنهي الجلسة ويمنع جلسة جديدة', async () => {
    const g = (await grant({ hours: 1, mode: 'READ' })).j;
    const S = bearer((await session()).j.token);
    assert.equal((await call('GET', '/admin/tenders', undefined, S)).s, 200);
    await c.prisma.supportAccess.update({ where: { id: g.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    forgetGrant(g.id);
    assert.equal((await call('GET', '/admin/tenders', undefined, S)).s, 401);
    assert.equal((await session()).s, 400);
    const l = (await call('GET', '/admin/support-access', undefined, O)).j;
    assert.equal(l.active, null);
    assert.equal(l.history.find((x: { id: string }) => x.id === g.id).state, 'EXPIRED');
  });

  it('S14: العزل: رمز دعم منشأة لا يفتح منشأة أخرى، وأذونات منشأة لا تظهر لأخرى', async () => {
    const g = (await grant({ hours: 4, mode: 'EDIT' })).j;
    const mine = bearer((await session()).j.token);
    assert.equal((await call('GET', '/admin/tenders', undefined, mine)).s, 200);
    // إذن منشأة f لا يفتح other
    assert.equal((await session(other.companyId)).s, 400);
    assert.equal((await call('GET', '/admin/support-access', undefined, bearer(other.ownerToken))).j.history.length, 0);
    assert.equal((await call('GET', `/platform/companies/${other.companyId}/support-access`, undefined, support)).j.active, null);
    // رمز دعم بإذن f لكن مُوقَّع على منشأة other: الإذن لا يطابق المنشأة
    const forged = bearer(signJwt({ sub: f.ownerId, companyId: other.companyId, permissions: ['*'], scope: 'support', sg: g.id, sa: supportAdminId, sn: 'x' }));
    assert.equal((await call('GET', '/admin/tenders', undefined, forged)).s, 401);
  });

  it('S15: إيقاف عضو الفريق يُنهي جلسات دعمه', async () => {
    const t = await supportUser('OWNER', 'مالك مؤقت');
    const g = (await call('GET', '/admin/support-access', undefined, O)).j.active;
    assert.ok(g, 'إذن ساري من S14');
    const S = bearer(signJwt({ sub: f.ownerId, companyId: f.companyId, permissions: ['*'], scope: 'support', sg: g.id, sa: t.id, sn: 'مالك مؤقت' }));
    assert.equal((await call('GET', '/admin/tenders', undefined, S)).s, 200);
    await c.prisma.platformAdmin.update({ where: { id: t.id }, data: { isActive: false } });
    // الحالة تُحفظ في الذاكرة 10 ثوانٍ: نتجاوزها بعضو لم يُخزَّن بعد
    const t2 = await supportUser('OWNER', 'مالك موقوف');
    await c.prisma.platformAdmin.update({ where: { id: t2.id }, data: { isActive: false } });
    const S2 = bearer(signJwt({ sub: f.ownerId, companyId: f.companyId, permissions: ['*'], scope: 'support', sg: g.id, sa: t2.id, sn: 'مالك موقوف' }));
    assert.equal((await call('GET', '/admin/tenders', undefined, S2)).s, 401);
  });
});
