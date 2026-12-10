/**
 * لوحة المنصة (specs/coverage-map.md البند 9): مصفوفة صلاحيات أدوار الفريق على كل مسار، والعزل بين رموز
 * المنصة ورموز المنشآت، وتذاكر الدعم من الجهتين، وطلبات التواصل والديمو (مع إساءة الاستخدام: الروبوتات
 * والتكرار والسباق)، والباقات وخصائص المنشأة وأثرها الفعلي، والأخطاء المرصودة، وتصدير وحذف بيانات المنشأة.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';

type Role = 'OWNER' | 'MANAGER' | 'SUPPORT' | 'SALES';
const ROLES: Role[] = ['OWNER', 'MANAGER', 'SUPPORT', 'SALES'];
const NONE = '00000000-0000-4000-8000-000000000000';

describe('لوحة المنصة', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  const P = {} as Record<Role, Record<string, string>>;
  const adminOf = {} as Record<Role, string>;
  const adminIds: string[] = [];
  const extraCompanies: string[] = [];
  const planCode = `qa-${Date.now().toString(36)}`;
  let tag = '';

  async function platformUser(role: Role, name: string, isActive = true) {
    const a = await c.prisma.platformAdmin.create({ data: { name, email: `${role.toLowerCase()}.${randomUUID().slice(0, 8)}@platform.local`, passwordHash: 'x', role, isActive } });
    adminIds.push(a.id);
    return { id: a.id, h: bearer(signJwt({ sub: a.id, companyId: '', permissions: [], scope: 'platform', tv: a.tokenVersion })) };
  }
  const ticket = (h: Record<string, string>, subject = 'جهاز لا يرسل المبيعات') =>
    call('POST', '/support/tickets', { subject, body: 'الكاشير في الفرع الأول متوقف عن المزامنة', category: 'PROBLEM', priority: 'NORMAL' }, h);
  const contact = (extra: Record<string, unknown> = {}) =>
    call('POST', '/public/contact', { name: 'عميل محتمل', phone: '0501234567', message: 'أريد عرض سعر لثلاثة فروع', openedAt: Date.now() - 10_000, ...extra });
  const demo = (extra: Record<string, unknown> = {}) => call('POST', '/public/demo', {
    companyName: `ديمو ${tag}`, fullName: 'مدير تجريبي', phone: '0551234567', email: `demo.${tag}@test.local`,
    password: 'Demo#Pass2026', consent: true, openedAt: Date.now() - 10_000, ...extra,
  });

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    tag = f.tag;
    call = client(c.base);
    O = bearer(f.ownerToken);
    for (const r of ROLES) {
      const u = await platformUser(r, `عضو ${r}`);
      P[r] = u.h;
      adminOf[r] = u.id;
    }
  });
  after(async () => {
    // تجهيز بيانات الديمو يعمل في الخلفية: حذف منشأة أثناء تجهيزها يعلّق التنظيف
    for (let i = 0; i < 400; i++) {
      if (!(await c.prisma.demoRequest.count({ where: { email: { contains: tag }, seedState: 'PENDING' } }))) break;
      await new Promise((ok) => setTimeout(ok, 500));
    }
    for (const id of extraCompanies) await cleanup(c.prisma, { companyId: id } as Fixture).catch(() => undefined);
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.prisma.contactMessage.deleteMany({ where: { message: { contains: tag } } });
    await c.prisma.errorLog.deleteMany({ where: { message: { contains: tag } } });
    await c.prisma.plan.deleteMany({ where: { code: planCode } });
    await c.prisma.platformAdmin.deleteMany({ where: { id: { in: adminIds } } });
    await c.close();
  });

  it('PL1: مصفوفة الصلاحيات: كل دور يصل لما يخصه فقط', async () => {
    const id = f.companyId;
    const matrix: [string, string, Role[], unknown?][] = [
      ['GET', '/platform/plans', ROLES],
      ['PUT', `/platform/plans/${planCode}-x`, ['OWNER', 'MANAGER'], {}],
      ['POST', '/platform/plans/none-such/archive', ['OWNER', 'MANAGER'], {}],
      ['POST', '/platform/plans/none-such/apply-limits', ['OWNER', 'MANAGER']],
      ['GET', `/platform/companies/${id}/features`, ROLES],
      ['PUT', `/platform/companies/${id}/features`, ['OWNER', 'MANAGER'], {}],
      ['GET', '/platform/health', ROLES],
      ['GET', '/platform/errors', ROLES],
      ['POST', `/platform/errors/${NONE}/resolve`, ['OWNER', 'MANAGER', 'SUPPORT']],
      ['GET', '/platform/backups', ROLES],
      ['GET', '/platform/team', ['OWNER']],
      ['GET', '/platform/support', ['OWNER', 'MANAGER', 'SUPPORT']],
      ['GET', '/platform/support/badge', ['OWNER', 'MANAGER', 'SUPPORT']],
      ['POST', `/platform/support/${NONE}/reply`, ['OWNER', 'MANAGER', 'SUPPORT'], {}],
      ['GET', '/platform/contact', ['OWNER', 'MANAGER', 'SALES']],
      ['PUT', `/platform/contact/${NONE}`, ['OWNER', 'MANAGER', 'SALES'], {}],
      ['GET', '/platform/demo', ['OWNER', 'MANAGER', 'SALES']],
      ['POST', `/platform/demo/${NONE}/extend`, ['OWNER', 'MANAGER', 'SALES'], {}],
      ['GET', `/platform/companies/${id}/export-info`, ['OWNER', 'MANAGER']],
      ['POST', `/platform/companies/${id}/purge-demo`, ['OWNER', 'MANAGER'], {}],
      ['GET', `/platform/companies/${id}/purge-status`, ['OWNER', 'MANAGER']],
      ['GET', `/platform/companies/${id}/support-access`, ['OWNER', 'MANAGER', 'SUPPORT']],
      ['POST', '/platform/companies', ['OWNER', 'MANAGER'], {}],
      ['PUT', `/platform/companies/${id}`, ['OWNER', 'MANAGER'], { __invalid: true }],
    ];
    const wrong: string[] = [];
    for (const [method, path, allowed, body] of matrix) {
      for (const r of ROLES) {
        const s = (await call(method, path, body, P[r])).s;
        const ok = allowed.includes(r) ? s !== 401 && s !== 403 : s === 403;
        if (!ok) wrong.push(`${r} ${method} ${path} → ${s}`);
      }
      // رمز مدير منشأة وطلب بلا رمز: مرفوضان على كل مسارات المنصة
      for (const h of [O, {}]) {
        const s = (await call(method, path, body, h)).s;
        if (s !== 401) wrong.push(`${h === O ? 'company-owner' : 'anonymous'} ${method} ${path} → ${s}`);
      }
    }
    // النسخة الاحتياطية الكاملة للمالك فقط (لا نشغّلها هنا: تصدّر القاعدة كلها)
    for (const r of ['MANAGER', 'SUPPORT', 'SALES'] as Role[]) {
      const s = (await call('GET', '/platform/backup', undefined, P[r])).s;
      if (s !== 403) wrong.push(`${r} GET /platform/backup → ${s}`);
    }
    assert.deepEqual(wrong, []);
  });

  it('PL2: عضو موقوف أو رمز منصة لا يصلح للوحة المنشآت والعكس', async () => {
    const off = await platformUser('OWNER', 'مالك موقوف', false);
    assert.equal((await call('GET', '/platform/plans', undefined, off.h)).s, 401);
    assert.equal((await call('GET', '/admin/tenders', undefined, P.OWNER)).s, 401);
    assert.equal((await call('GET', '/support/tickets', undefined, P.OWNER)).s, 401);
    // تغيّر إصدار الجلسة (خروج من كل الأجهزة) يُبطل الرمز القديم
    const a = await platformUser('MANAGER', 'مدير بإصدار قديم');
    await c.prisma.platformAdmin.update({ where: { id: a.id }, data: { tokenVersion: { increment: 1 } } });
    assert.equal((await call('GET', '/platform/plans', undefined, a.h)).s, 401);
  });

  it('PL3: تذاكر الدعم من الجهتين: العزل، والملاحظات الداخلية، والحالات، والإغلاق', async () => {
    const t = await ticket(O);
    assert.equal(t.s, 201, JSON.stringify(t.j));
    // منشأة أخرى لا ترى التذكرة ولا ترد عليها ولا تغلقها
    const B = bearer(other.ownerToken);
    assert.equal((await call('GET', `/support/tickets/${t.j.id}`, undefined, B)).s, 404);
    assert.equal((await call('POST', `/support/tickets/${t.j.id}/reply`, { body: 'تدخّل' }, B)).s, 404);
    assert.equal((await call('POST', `/support/tickets/${t.j.id}/close`, {}, B)).s, 404);
    assert.equal((await call('GET', '/support/tickets', undefined, B)).j.length, 0);
    // موظف بلا «بيانات المنشأة» لا يرى تذاكر غيره
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `منتجات ${tag}`, permissions: ['menu.products'] } });
    const u = await c.prisma.user.create({ data: { companyId: f.companyId, roleId: role.id, name: 'موظف', email: `st.${tag}@test.local`, passwordHash: 'x' } });
    const U = bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: ['menu.products'], tv: u.tokenVersion }));
    assert.equal((await call('GET', `/support/tickets/${t.j.id}`, undefined, U)).s, 404);
    assert.equal((await call('GET', '/support/tickets', undefined, U)).j.length, 0);

    // فريق الدعم: ملاحظة داخلية لا تراها المنشأة، ورد عادي يجعلها «بانتظارك»
    assert.equal((await call('POST', `/platform/support/${t.j.id}/reply`, { body: `ملاحظة داخلية ${tag}`, internal: true }, P.SUPPORT)).s, 200);
    assert.equal((await call('POST', `/platform/support/${t.j.id}/reply`, { body: 'أعد تشغيل الجهاز من فضلك' }, P.SUPPORT)).s, 200);
    const seen = (await call('GET', `/support/tickets/${t.j.id}`, undefined, O)).j;
    assert.equal(seen.status, 'WAITING');
    assert.equal(seen.messages.some((m: { body: string }) => m.body.includes('ملاحظة داخلية')), false, 'الملاحظة الداخلية ظاهرة للمنشأة');
    assert.equal('assignedToId' in seen, false);
    assert.equal((await call('GET', '/support/badge', undefined, O)).j.waiting, 1);
    const pv = (await call('GET', `/platform/support/${t.j.id}`, undefined, P.SUPPORT)).j;
    assert.equal(pv.assignedToId, adminOf.SUPPORT, 'أول من يرد يُسند إليه');

    // رد المنشأة يعيدها لقائمة الفريق، ثم تغلقها بتقييم
    assert.equal((await call('POST', `/support/tickets/${t.j.id}/reply`, { body: 'أعدت التشغيل وما زالت' }, O)).s, 200);
    assert.equal((await call('GET', `/platform/support/${t.j.id}`, undefined, P.SUPPORT)).j.status, 'OPEN');
    assert.equal((await call('POST', `/support/tickets/${t.j.id}/close`, { rating: 6 }, O)).s, 400);
    assert.equal((await call('POST', `/support/tickets/${t.j.id}/close`, { rating: 5 }, O)).s, 200);
    // بعد الإغلاق: لا رد من المنشأة ولا رد ظاهر من الفريق، والملاحظة الداخلية مسموحة
    assert.equal((await call('POST', `/support/tickets/${t.j.id}/reply`, { body: 'سؤال آخر' }, O)).s, 400);
    assert.equal((await call('POST', `/platform/support/${t.j.id}/reply`, { body: 'رد بعد الإغلاق' }, P.MANAGER)).s, 403);
    assert.equal((await call('POST', `/platform/support/${t.j.id}/reply`, { body: 'ملاحظة بعد الإغلاق', internal: true }, P.MANAGER)).s, 200);
  });

  it('PL4: «عاجل» يحدده فريق الدعم فقط، والإسناد لعضو غير صالح يُرفض بـ 400 لا 500', async () => {
    assert.equal((await call('POST', '/support/tickets', { subject: 'مشكلة عاجلة', body: 'المبيعات متوقفة', category: 'PROBLEM', priority: 'URGENT' }, O)).s, 400);
    const t = (await ticket(O, 'تذكرة للإسناد')).j;
    const set = (body: Record<string, unknown>) => call('POST', `/platform/support/${t.id}/set`, body, P.MANAGER);
    assert.equal((await set({ priority: 'URGENT' })).s, 200);
    assert.equal((await set({ assignedToId: adminOf.SUPPORT })).s, 200);
    assert.equal((await set({ assignedToId: 'garbage' })).s, 400);
    assert.equal((await set({ assignedToId: NONE })).s, 400, 'عضو غير موجود');
    assert.equal((await set({ assignedToId: adminOf.SALES })).s, 400, 'المبيعات لا تعمل على تذاكر الدعم');
    assert.equal((await set({ assignedToId: null })).s, 200);
    assert.equal((await set({ status: 'DONE' })).s, 400);
    assert.equal((await call('POST', `/platform/support/${NONE}/set`, { status: 'OPEN' }, P.MANAGER)).s, 404);
  });

  it('PL5: حد فتح التذاكر (10 في الساعة) لا يُتجاوز بطلبات متزامنة', async () => {
    const r = await seed(c.prisma);
    extraCompanies.push(r.companyId);
    const H = bearer(r.ownerToken);
    const res = await Promise.all(Array.from({ length: 15 }, (_, i) => ticket(H, `تذكرة متزامنة ${i + 1}`)));
    const created = await c.prisma.supportTicket.count({ where: { companyId: r.companyId } });
    assert.ok(created <= 10, `أُنشئت ${created} تذكرة (الحد 10): ${res.map((x) => x.s).join(',')}`);
    assert.equal((await ticket(H, 'بعد الحد')).s, 400);
  });

  it('PL6: نموذج التواصل العام: الروبوتات والتحقق وتوحيد الجوال والحد لكل شبكة', async () => {
    assert.equal((await contact({ website: 'http://spam', message: `روبوت ${tag}` })).s, 400, 'الحقل المخفي');
    assert.equal((await contact({ openedAt: Date.now(), message: `سريع ${tag}` })).s, 400, 'أُرسل خلال أقل من 3 ثوانٍ');
    assert.equal((await contact({ openedAt: undefined, message: `بلا وقت ${tag}` })).s, 400);
    assert.equal((await contact({ phone: '', email: '', message: `بلا تواصل ${tag}` })).s, 400);
    assert.equal((await contact({ phone: '12345', message: `جوال خاطئ ${tag}` })).s, 400);
    assert.equal((await contact({ message: 'قص' })).s, 400);

    assert.equal((await contact({ phone: '+966 50 123 4567'.replace(/ /g, ''), email: 'Lead@Example.COM', message: `رسالة صحيحة ${tag}` })).s, 200);
    const m = await c.prisma.contactMessage.findFirstOrThrow({ where: { message: `رسالة صحيحة ${tag}` } });
    assert.equal(m.phone, '0501234567');
    assert.equal(m.email, 'lead@example.com');
    for (let i = 2; i <= 5; i++) assert.equal((await contact({ message: `رسالة ${i} ${tag}` })).s, 200);
    assert.equal((await contact({ message: `السادسة ${tag}` })).s, 429);

    // متابعة المبيعات: الحالة وتاريخ الرد مرة واحدة، والمسؤول يجب أن يكون عضوًا صالحًا
    const put = (body: Record<string, unknown>) => call('PUT', `/platform/contact/${m.id}`, body, P.SALES);
    assert.equal((await put({ status: 'REPLIED', adminNotes: 'اتصلت به' })).s, 200);
    const first = (await c.prisma.contactMessage.findUniqueOrThrow({ where: { id: m.id } })).repliedAt;
    assert.ok(first);
    assert.equal((await put({ status: 'REPLIED' })).s, 200);
    assert.equal(+(await c.prisma.contactMessage.findUniqueOrThrow({ where: { id: m.id } })).repliedAt!, +first!);
    assert.equal((await put({ ownerAdminId: adminOf.SALES })).s, 200);
    assert.equal((await put({ ownerAdminId: 'garbage' })).s, 400);
    assert.equal((await put({ ownerAdminId: NONE })).s, 400);
    assert.equal((await put({ status: 'SPAM' })).s, 400);
  });

  it('PL7: تسجيل الديمو: الموافقة، والبريد المستخدم (بأي حالة أحرف)، وتسجيلان متزامنان بالبريد نفسه', async () => {
    assert.equal((await demo({ consent: false })).s, 400);
    assert.equal((await demo({ password: 'short' })).s, 400);
    assert.equal((await demo({ email: f.ownerEmail })).s, 400);
    assert.equal((await demo({ email: f.ownerEmail.toUpperCase() })).s, 400);
    // تسجيلان في اللحظة نفسها بالبريد نفسه: حساب واحد فقط
    const email = `race.${tag}@test.local`;
    const res = await Promise.all([demo({ email, companyName: `سباق أ ${tag}` }), demo({ email, companyName: `سباق ب ${tag}` })]);
    const users = await c.prisma.user.findMany({ where: { email }, select: { companyId: true } });
    extraCompanies.push(...users.map((u) => u.companyId));
    assert.equal(users.length, 1, `بريد واحد في ${users.length} منشأة (${res.map((r) => r.s).join(',')}): الدخول يصبح ملتبسًا`);
  });

  it('PL8: تمديد التجربة: يعيد فتح ديمو منتهٍ، ولا يمدّ اشتراك منشأة مشتركة', async () => {
    const mk = async (isDemo: boolean, endsAt: Date) => {
      const co = await c.prisma.company.create({ data: { name: `تمديد ${isDemo ? 'ديمو' : 'مشترك'} ${tag}`, vatNumber: '300000000000003', isDemo, subscriptionEndsAt: endsAt } });
      extraCompanies.push(co.id);
      const d = await c.prisma.demoRequest.create({ data: { companyName: co.name, fullName: 'م', phone: '0500000000', email: `ext.${randomUUID().slice(0, 6)}@test.local`, companyId: co.id, seedState: 'READY' } });
      return { co, d };
    };
    const expired = await mk(true, new Date(Date.now() - 2 * 86400_000));
    const r = await call('POST', `/platform/demo/${expired.d.id}/extend`, { days: 7 }, P.SALES);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const left = (+new Date(r.j.trialEndsAt) - Date.now()) / 86400_000;
    assert.ok(left > 6.9 && left <= 7, `يبدأ من اليوم لا من تاريخ الانتهاء: ${left}`);
    assert.equal((await call('POST', `/platform/demo/${expired.d.id}/extend`, { days: 91 }, P.SALES)).s, 400);
    assert.equal((await call('POST', `/platform/demo/${expired.d.id}/extend`, { days: 0 }, P.SALES)).s, 400);

    // طلب ديمو تحوّل لمنشأة مشتركة (لم تعد تجريبية): التمديد من المبيعات يمنح اشتراكًا مجانيًا
    const paid = await mk(false, new Date(Date.now() + 5 * 86400_000));
    const p = await call('POST', `/platform/demo/${paid.d.id}/extend`, { days: 90 }, P.SALES);
    assert.equal(p.s, 400, `تمديد اشتراك منشأة مشتركة: ${p.s} ${JSON.stringify(p.j)}`);
    const after = await c.prisma.company.findUniqueOrThrow({ where: { id: paid.co.id } });
    assert.equal(+after.subscriptionEndsAt!, +paid.co.subscriptionEndsAt!);

    // متابعة الطلب: المسؤول عضو صالح فقط
    const put = (body: Record<string, unknown>) => call('PUT', `/platform/demo/${expired.d.id}`, body, P.SALES);
    assert.equal((await put({ contactedNow: true })).s, 200);
    assert.equal((await c.prisma.demoRequest.findUniqueOrThrow({ where: { id: expired.d.id } })).status, 'CONTACTED');
    assert.equal((await put({ ownerAdminId: 'garbage' })).s, 400);
    assert.equal((await put({ ownerAdminId: NONE })).s, 400);
  });

  it('PL9: الباقات: الرمز والخصائص، والاسم يصل للشركات، وتطبيق الحدود', async () => {
    const save = (code: string, body: Record<string, unknown>, h = P.MANAGER) => call('PUT', `/platform/plans/${code}`, body, h);
    assert.equal((await save('QA_Bad', { name: 'باقة', features: [] })).s, 400);
    assert.equal((await save(planCode, { name: 'باقة', features: ['flying'] })).s, 400);
    assert.equal((await save(planCode, { name: 'باقة', features: ['zatca', 'zatca'] })).s, 400);
    assert.equal((await save(planCode, { name: 'باقة QA', features: ['zatca'], maxBranches: 1, maxUsers: 3 })).s, 200);
    await c.prisma.company.update({ where: { id: f.companyId }, data: { planCode, plan: 'باقة QA', maxBranches: 50 } });
    assert.equal((await save(planCode, { name: 'باقة QA المعدّلة', features: ['zatca'], maxBranches: 2, maxUsers: 3 })).s, 200);
    assert.equal((await c.prisma.company.findUniqueOrThrow({ where: { id: f.companyId } })).plan, 'باقة QA المعدّلة');
    const ap = await call('POST', `/platform/plans/${planCode}/apply-limits`, undefined, P.OWNER);
    assert.equal(ap.j.changed, 1);
    assert.equal((await c.prisma.company.findUniqueOrThrow({ where: { id: f.companyId } })).maxBranches, 2);
    const list = (await call('GET', '/platform/plans', undefined, P.SALES)).j;
    assert.equal(list.plans.find((p: { code: string }) => p.code === planCode).companies, 1);
  });

  it('PL10: خصائص المنشأة: الاستثناءات تُفحص، وتُغلق وتفتح الشاشات فعلًا، وتُسجَّل في تدقيق المنشأة', async () => {
    // الباقة من PL9: الفوترة فقط
    const inv = () => call('GET', '/admin/inventory/items', undefined, O);
    assert.equal((await inv()).s, 403, 'المخزون ليس في الباقة');
    const put = (overrides: unknown[]) => call('PUT', `/platform/companies/${f.companyId}/features`, { overrides }, P.MANAGER);
    assert.equal((await put([{ feature: 'zatca', mode: 'ADD' }])).s, 400, 'ضمن الباقة أصلًا');
    assert.equal((await put([{ feature: 'inventory', mode: 'REMOVE' }])).s, 400, 'ليست في الباقة');
    assert.equal((await put([{ feature: 'inventory', mode: 'ADD' }, { feature: 'inventory', mode: 'ADD' }])).s, 400);
    assert.equal((await put([{ feature: 'inventory', mode: 'ADD', expiresAt: '2020-01-01T00:00:00Z' }])).s, 400);
    const ok = await put([{ feature: 'inventory', mode: 'ADD', note: 'تجربة شهر' }, { feature: 'zatca', mode: 'REMOVE' }]);
    assert.equal(ok.s, 200, JSON.stringify(ok.j));
    assert.deepEqual(ok.j.effective, ['inventory']);
    assert.equal((await inv()).s, 200, 'المخزون صار متاحًا فورًا');
    assert.equal((await call('GET', '/admin/zatca/settings', undefined, O)).s, 403, 'الفوترة أوقفت');
    const a = (await call('GET', '/admin/audit?action=platform.features', undefined, O)).j.rows;
    assert.equal(a.length, 1);
    assert.equal(a[0].userName, 'عضو MANAGER (فريق المنصة)');
    // إرجاع كل شيء حسب الباقة
    assert.deepEqual((await put([])).j.effective, ['zatca']);
    assert.equal((await inv()).s, 403);
  });

  it('PL11: الأخطاء المرصودة: تقارير المتصفح تُنسب للمنشأة وتُحد، وحل خطأ غير موجود 404', async () => {
    const send = (h: Record<string, string>, message: string) => call('POST', '/client-errors', { message, page: '/reports', stack: 'at x' }, h);
    assert.equal((await send(O, `خطأ لوحة ${tag}`)).j.ok, true);
    const e = await c.prisma.errorLog.findFirstOrThrow({ where: { message: `خطأ لوحة ${tag}` } });
    assert.equal(e.companyId, f.companyId);
    assert.equal(e.source, 'DASHBOARD');
    assert.equal((await send({}, '')).j.ok, false);
    // رمز مزوّر لا يُنسب لأي منشأة
    await send(bearer(`${f.ownerToken.slice(0, -4)}AAAA`), `مزوّر ${tag}`);
    assert.equal((await c.prisma.errorLog.findFirstOrThrow({ where: { message: `مزوّر ${tag}` } })).companyId, null);
    const res: boolean[] = [];
    for (let i = 0; i < 20; i++) res.push((await send({}, `دفعة ${i} ${tag}`)).j.ok);
    assert.equal(res.at(-1), false, 'أكثر من 20 في الدقيقة');

    assert.equal((await call('POST', `/platform/errors/${e.id}/resolve`, undefined, P.SUPPORT)).s, 200);
    assert.ok((await c.prisma.errorLog.findUniqueOrThrow({ where: { id: e.id } })).resolvedAt);
    assert.equal((await call('POST', `/platform/errors/${NONE}/resolve`, undefined, P.SUPPORT)).s, 404);
  });

  it('PL12: تصدير بيانات المنشأة (ZIP) يُسجَّل، والحذف للشركات التجريبية فقط وبالاسم', async () => {
    const r = await fetch(`${c.base}/platform/companies/${f.companyId}/export`, { headers: P.OWNER });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type') ?? '', /zip/);
    const buf = Buffer.from(await r.arrayBuffer());
    assert.equal(buf.subarray(0, 2).toString(), 'PK');
    const info = (await call('GET', `/platform/companies/${f.companyId}/export-info`, undefined, P.MANAGER)).j;
    assert.equal(info.last.by, 'عضو OWNER (فريق المنصة)');
    // المنشأة ترى أن فريق المنصة صدّر بياناتها
    assert.equal((await call('GET', '/admin/audit?action=platform.export', undefined, O)).j.rows.length, 1);
    assert.equal((await call('GET', `/platform/companies/${NONE}/export`, undefined, P.OWNER)).s, 404);

    const purge = (id: string, confirmName: string) => call('POST', `/platform/companies/${id}/purge-demo`, { confirmName }, P.MANAGER);
    const real = await c.prisma.company.findUniqueOrThrow({ where: { id: f.companyId } });
    assert.equal((await purge(f.companyId, real.name)).s, 400, 'منشأة مشتركة لا تُحذف');
    const d = await c.prisma.company.create({ data: { name: `ديمو للحذف ${tag}`, vatNumber: '300000000000003', isDemo: true } });
    extraCompanies.push(d.id);
    assert.equal((await purge(d.id, 'اسم آخر')).s, 400);
    const p = await purge(d.id, `  ديمو للحذف ${tag} `);
    assert.equal(p.s, 200, JSON.stringify(p.j));
    let state = '';
    for (let i = 0; i < 60 && state !== 'done'; i++) {
      state = (await call('GET', `/platform/companies/${d.id}/purge-status`, undefined, P.MANAGER)).j.state;
      if (state !== 'done') await new Promise((ok) => setTimeout(ok, 500));
    }
    assert.equal(state, 'done');
    assert.equal(await c.prisma.company.count({ where: { id: d.id } }), 0);
  });
});
