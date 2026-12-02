/**
 * ث4 — التحقق الثنائي (TOTP): الخوارزمية حسب RFC 6238، والدخول بخطوتين، ومنع إعادة استعمال الرمز،
 * ورموز الاسترداد، وسياسة المنشأة الإلزامية، وإعادة الضبط من المدير، وفريق المنصة (إلزامي للجميع).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { base32, stepOf, totpAt } from '../src/auth/two-factor';
import { hashPassword } from '../src/auth/crypto';

describe('خوارزمية TOTP', () => {
  it('تطابق متجهات RFC 6238 (SHA1، آخر 6 أرقام)', () => {
    const secret = base32(Buffer.from('12345678901234567890'));
    assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    assert.equal(totpAt(secret, Math.floor(59 / 30)), '287082');
    assert.equal(totpAt(secret, Math.floor(1111111109 / 30)), '081804');
    assert.equal(totpAt(secret, Math.floor(1234567890 / 30)), '005924');
    assert.equal(totpAt(secret, Math.floor(2000000000 / 30)), '279037');
  });
});

describe('التحقق الثنائي', () => {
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
    await c.prisma.platformAdmin.deleteMany({ where: { email: `tfa.${f.tag}@test.local` } });
    await cleanup(c.prisma, f);
    await c.close();
  });

  const pass = 'Acc#2026pass';
  const email = () => `acc.${f.tag}@test.local`;
  let userId: string;
  let secret: string;
  let T: Record<string, string>;
  let recovery: string[];

  it('الإعداد: سر ورابط للتطبيق، ولا يُفعَّل قبل أول رمز صحيح، ثم رموز استرداد مرة واحدة', async () => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: 'محاسب', permissions: ['reports.view'] } });
    const u = await c.prisma.user.create({ data: { companyId: f.companyId, roleId: role.id, name: 'محاسب', email: email(), passwordHash: hashPassword(pass) } });
    userId = u.id;
    const login = await call('POST', '/auth/login', { email: email(), password: pass });
    assert.equal(login.s, 200);
    assert.equal(login.j.user.twoFactor.enabled, false);
    T = bearer(login.j.token);

    const s = await call('POST', '/auth/me/2fa/setup', undefined, T);
    assert.equal(s.s, 200, JSON.stringify(s.j));
    secret = s.j.secret;
    assert.match(secret, /^[A-Z2-7]{32}$/);
    assert.match(s.j.uri, /^otpauth:\/\/totp\/.+secret=/);
    const db = await c.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    assert.ok(db.totpPending && !db.totpPending.includes(secret), 'السر مشفّر');
    assert.equal(db.totpEnabledAt, null);

    const wrong = await call('POST', '/auth/me/2fa/enable', { code: '000000' }, T);
    assert.equal(wrong.s, 400);
    const ok = await call('POST', '/auth/me/2fa/enable', { code: totpAt(secret, stepOf()) }, T);
    assert.equal(ok.s, 200, JSON.stringify(ok.j));
    recovery = ok.j.recoveryCodes;
    assert.equal(recovery.length, 8);
    assert.match(recovery[0], /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    // الجلسة القديمة انتهت، والجديدة تعمل
    assert.equal((await call('GET', '/auth/me', undefined, T)).s, 401);
    T = bearer(ok.j.token);
    assert.equal((await call('GET', '/auth/me', undefined, T)).j.user.twoFactor.enabled, true);
  });

  it('الدخول بخطوتين: كلمة المرور تعطي تذكرة لا تصلح رمز دخول، والرمز الخاطئ يُرفض', async () => {
    const step1 = await call('POST', '/auth/login', { email: email(), password: pass });
    assert.equal(step1.s, 200);
    assert.equal(step1.j.twoFactor, true);
    assert.equal(step1.j.token, undefined);
    assert.equal((await call('GET', '/auth/me', undefined, bearer(step1.j.ticket))).s, 401, 'التذكرة ليست رمز دخول');
    const bad = await call('POST', '/auth/login/2fa', { ticket: step1.j.ticket, code: '123456' });
    assert.equal(bad.s, 401);

    // الخطوة التالية مقبولة (فرق ساعة الجوال)، ولا يُقبل الرمز نفسه مرتين
    const code = totpAt(secret, stepOf() + 1);
    const good = await call('POST', '/auth/login/2fa', { ticket: step1.j.ticket, code });
    assert.equal(good.s, 200, JSON.stringify(good.j));
    assert.ok(good.j.token);
    const replay = await call('POST', '/auth/login/2fa', { ticket: step1.j.ticket, code });
    assert.equal(replay.s, 401);
  });

  it('رمز الاسترداد يُدخل مرة واحدة فقط', async () => {
    const t = (await call('POST', '/auth/login', { email: email(), password: pass })).j.ticket;
    const r1 = await call('POST', '/auth/login/2fa', { ticket: t, code: recovery[0].toLowerCase() });
    assert.equal(r1.s, 200, JSON.stringify(r1.j));
    assert.equal(r1.j.user.twoFactor.recoveryLeft, 7);
    const r2 = await call('POST', '/auth/login/2fa', { ticket: t, code: recovery[0] });
    assert.equal(r2.s, 401);
  });

  it('سياسة «المديرون»: المالك بلا تحقق لا يفتح إلا الإعداد، والموظف العادي غير ملزم', async () => {
    const company = (await call('GET', '/admin/company', undefined, A)).j;
    assert.equal((await call('PUT', '/admin/company', { name: company.name, twoFactorPolicy: 'ADMINS' }, A)).s, 200);
    const login = await call('POST', '/auth/login', { email: f.ownerEmail, password: f.ownerPassword });
    assert.equal(login.s, 200);
    assert.equal(login.j.user.twoFactor.required, true);
    const O = bearer(login.j.token);
    const blocked = await call('GET', '/admin/users', undefined, O);
    assert.equal(blocked.s, 403);
    assert.match(blocked.j.message, /التحقق الثنائي/);
    // «الخروج من كل الأجهزة» لا يُسقط القيد
    const re = await call('POST', '/auth/logout-all', undefined, O);
    assert.equal((await call('GET', '/admin/users', undefined, bearer(re.j.token))).s, 403);

    const s = await call('POST', '/auth/me/2fa/setup', undefined, bearer(re.j.token));
    const en = await call('POST', '/auth/me/2fa/enable', { code: totpAt(s.j.secret, stepOf()) }, bearer(re.j.token));
    assert.equal(en.s, 200, JSON.stringify(en.j));
    A = bearer(en.j.token);
    assert.equal((await call('GET', '/admin/users', undefined, A)).s, 200);
    // إلزامي: لا يمكن إيقافه
    const off = await call('POST', '/auth/me/2fa/disable', { password: f.ownerPassword }, A);
    assert.equal(off.s, 400);
    assert.match(off.j.message, /إلزامي/);

    // المحاسب (بلا إدارة) غير ملزم ويمكنه الإيقاف بكلمة المرور
    const acc = await call('POST', '/auth/login/2fa', { ticket: (await call('POST', '/auth/login', { email: email(), password: pass })).j.ticket, code: recovery[1] });
    assert.equal(acc.j.user.twoFactor.required, false);
    const accOff = await call('POST', '/auth/me/2fa/disable', { password: pass }, bearer(acc.j.token));
    assert.equal(accOff.s, 200, JSON.stringify(accOff.j));
    assert.equal((await call('POST', '/auth/login', { email: email(), password: pass })).j.twoFactor, undefined);
  });

  it('المدير يعيد ضبط تحقق موظف فقد جواله، وقائمة الموظفين لا تكشف السر', async () => {
    // يفعّله المحاسب من جديد
    const login = await call('POST', '/auth/login', { email: email(), password: pass });
    const L = bearer(login.j.token);
    const s = await call('POST', '/auth/me/2fa/setup', undefined, L);
    const en = await call('POST', '/auth/me/2fa/enable', { code: totpAt(s.j.secret, stepOf()) }, L);
    assert.equal(en.s, 200);

    const list = await call('GET', '/admin/users', undefined, A);
    const row = list.j.find((u: { id: string }) => u.id === userId);
    assert.equal(row.twoFactor, true);
    assert.equal(row.totpSecret, undefined);
    assert.equal(row.totpRecovery, undefined);

    const u = await c.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const r = await call('PUT', `/admin/users/${userId}`, { name: u.name, roleId: u.roleId, email: u.email, branchIds: [f.branchId], resetTwoFactor: true }, A);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.equal((await call('POST', '/auth/login', { email: email(), password: pass })).j.twoFactor, undefined);
  });

  it('فريق المنصة: الإعداد إلزامي قبل أي شاشة، ثم الدخول بخطوتين', async () => {
    const pe = `tfa.${f.tag}@test.local`;
    const pp = 'Platform#2026x';
    await c.prisma.platformAdmin.create({ data: { name: 'اختبار', email: pe, passwordHash: hashPassword(pp), role: 'OWNER' } });
    const l = await call('POST', '/platform/auth/login', { email: pe, password: pp });
    assert.equal(l.s, 200);
    assert.equal(l.j.admin.twoFactor.required, true);
    const P = bearer(l.j.token);
    assert.equal((await call('GET', '/platform/companies', undefined, P)).s, 403);
    assert.equal((await call('GET', '/platform/me', undefined, P)).s, 200);
    const s = await call('POST', '/platform/me/2fa/setup', undefined, P);
    assert.equal(s.s, 200, JSON.stringify(s.j));
    const en = await call('POST', '/platform/me/2fa/enable', { code: totpAt(s.j.secret, stepOf()) }, P);
    assert.equal(en.s, 200, JSON.stringify(en.j));
    assert.equal((await call('GET', '/platform/companies', undefined, bearer(en.j.token))).s, 200);

    const step1 = await call('POST', '/platform/auth/login', { email: pe, password: pp });
    assert.equal(step1.j.twoFactor, true);
    // تذكرة لوحة المنصة لا تصلح للوحة المنشأة والعكس
    assert.equal((await call('POST', '/auth/login/2fa', { ticket: step1.j.ticket, code: totpAt(s.j.secret, stepOf() + 1) })).s, 401);
    const ok = await call('POST', '/platform/auth/login/2fa', { ticket: step1.j.ticket, code: totpAt(s.j.secret, stepOf() + 1) });
    assert.equal(ok.s, 200, JSON.stringify(ok.j));
    assert.equal((await call('GET', '/platform/companies', undefined, bearer(ok.j.token))).s, 200);

    // صفحة الدخول الموحّدة: عضو المنصة يدخل من /auth/login بتذكرة المنصة نفسها (تحققه الثنائي باقٍ)
    const u1 = await call('POST', '/auth/login', { email: pe, password: pp });
    assert.equal(u1.s, 200, JSON.stringify(u1.j));
    assert.equal(u1.j.kind, 'platform');
    assert.equal(u1.j.twoFactor, true);
    assert.equal(u1.j.token, undefined, 'لا رمز قبل الخطوة الثانية');
    // الرمز الزمني استُعمل أعلاه، فنكمل برمز استرداد
    const rc = en.j.recoveryCodes[0];
    assert.equal((await call('POST', '/auth/login/2fa', { ticket: u1.j.ticket, code: rc })).s, 401);
    const u2 = await call('POST', '/platform/auth/login/2fa', { ticket: u1.j.ticket, code: rc });
    assert.equal(u2.s, 200, JSON.stringify(u2.j));
    assert.equal((await call('GET', '/platform/companies', undefined, bearer(u2.j.token))).s, 200);
    assert.equal((await call('POST', '/auth/login', { email: pe, password: 'Wrong#2026x' })).s, 401);
  });

  it('صفحة الدخول الموحّدة: حساب منشأة عادي يدخل كما كان، والبريد المشترك يُسأل أين يدخل', async () => {
    const own = await c.prisma.user.findUniqueOrThrow({ where: { id: f.ownerId } });
    const oe = `both.${f.tag}@test.local`;
    const op = 'Both#Pass2026';
    const u = await c.prisma.user.create({ data: { companyId: f.companyId, roleId: own.roleId, name: 'مدير ومنصة', email: oe, passwordHash: hashPassword(op) } });
    try {
      const only = await call('POST', '/auth/login', { email: oe, password: op });
      assert.equal(only.s, 200, JSON.stringify(only.j));
      assert.equal(only.j.kind, 'company');
      assert.ok(only.j.token, JSON.stringify(only.j));
    assert.equal(only.j.company.id, f.companyId);

      // نفس البريد وكلمة المرور في فريق المنصة (بلا تحقق ثنائي بعد)
      await c.prisma.platformAdmin.create({ data: { name: 'مشترك', email: oe, passwordHash: hashPassword(op), role: 'SUPPORT' } });
      const ask = await call('POST', '/auth/login', { email: oe, password: op });
      assert.equal(ask.s, 200);
      assert.equal(ask.j.choose, true);
      assert.equal(ask.j.token, undefined, 'لا رمز قبل الاختيار');
      assert.deepEqual(ask.j.options.map((o: { as: string }) => o.as), ['company', 'platform']);
      const asPlatform = await call('POST', '/auth/login', { email: oe, password: op, as: 'platform' });
      assert.equal(asPlatform.j.kind, 'platform');
      assert.equal((await call('GET', '/platform/me', undefined, bearer(asPlatform.j.token))).s, 200);
      assert.equal((await call('GET', '/auth/me', undefined, bearer(asPlatform.j.token))).s, 401, 'رمز المنصة لا يفتح لوحة المنشأة');
      const asCompany = await call('POST', '/auth/login', { email: oe, password: op, as: 'company' });
      assert.equal(asCompany.j.kind, 'company');
      assert.equal((await call('GET', '/auth/me', undefined, bearer(asCompany.j.token))).s, 200);

      // كلمة مرور تطابق حساب المنصة وحده: يدخل المنصة مباشرة بلا سؤال
      await c.prisma.platformAdmin.update({ where: { email: oe }, data: { passwordHash: hashPassword('Other#Pass2026') } });
      const p = await call('POST', '/auth/login', { email: oe, password: 'Other#Pass2026' });
      assert.equal(p.j.kind, 'platform');
    } finally {
      await c.prisma.platformAdmin.deleteMany({ where: { email: oe } });
      await c.prisma.auditLog.deleteMany({ where: { userId: u.id } });
      await c.prisma.user.delete({ where: { id: u.id } });
    }
  });
});
