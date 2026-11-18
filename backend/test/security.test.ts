/** الصلاحيات وحماية الحسابات وحد محاولات الدخول (المرحلة الأولى من المراجعة) */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';

describe('الأمان والصلاحيات', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let hr: string; // رمز موظف الموارد البشرية
  let hrRoleId: string;
  let hrUserId: string;
  const hrPass = 'Secret#123';

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    const O = bearer(f.ownerToken);
    const role = await call('POST', '/admin/roles', { name: 'موارد بشرية', permissions: ['org.users', 'import.data'] }, O);
    assert.equal(role.s, 201);
    hrRoleId = role.j.id;
    const user = await call('POST', '/admin/users', { name: 'موظف HR', roleId: hrRoleId, email: `hr.${f.tag}@test.local`, password: hrPass, mustChangePassword: false, branchIds: [f.branchId] }, O);
    assert.equal(user.s, 201, JSON.stringify(user.j));
    hrUserId = user.j.id;
    const login = await call('POST', '/auth/login', { email: `hr.${f.tag}@test.local`, password: hrPass });
    assert.equal(login.s, 200);
    hr = login.j.token;
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('لا يُنشأ دور بكل الصلاحيات إلا من المالك', async () => {
    const r = await call('POST', '/admin/roles', { name: 'x', permissions: ['*'] }, bearer(hr));
    assert.equal(r.s, 403);
  });

  it('لا تُمنح صلاحية لا يملكها المانح', async () => {
    const r = await call('POST', '/admin/roles', { name: 'x', permissions: ['org.users', 'zatca.manage'] }, bearer(hr));
    assert.equal(r.s, 403);
    const ok = await call('POST', '/admin/roles', { name: 'ضمن صلاحياته', permissions: ['org.users'] }, bearer(hr));
    assert.equal(ok.s, 201);
  });

  it('لا يُعدَّل دور المالك ولا حسابه ممن هو أدنى', async () => {
    assert.equal((await call('PUT', `/admin/roles/${f.ownerRoleId}`, { name: 'مالك', permissions: ['*'] }, bearer(hr))).s, 403);
    const r = await call('PUT', `/admin/users/${f.ownerId}`, { name: 'مالك', roleId: f.ownerRoleId, email: f.ownerEmail, password: 'hacked123', branchIds: [f.branchId] }, bearer(hr));
    assert.equal(r.s, 403);
    const owner = await c.prisma.user.findUnique({ where: { id: f.ownerId } });
    const login = await call('POST', '/auth/login', { email: f.ownerEmail, password: f.ownerPassword });
    assert.equal(login.s, 200, 'كلمة مرور المالك لم تتغير');
    assert.equal(owner!.roleId, f.ownerRoleId);
  });

  it('لا يرفع المستخدم دوره بنفسه ولا يُسند دورًا أعلى منه', async () => {
    const self = await call('PUT', `/admin/users/${hrUserId}`, { name: 'موظف HR', roleId: f.ownerRoleId, email: `hr.${f.tag}@test.local`, branchIds: [f.branchId] }, bearer(hr));
    assert.equal(self.s, 403);
    const other = await call('POST', '/admin/users', { name: 'y', roleId: f.ownerRoleId, email: `y.${f.tag}@test.local`, password: hrPass, mustChangePassword: false, branchIds: [f.branchId] }, bearer(hr));
    assert.equal(other.s, 403);
  });

  it('الاستيراد من Excel يخضع للقواعد نفسها', async () => {
    const roles = await call('POST', '/admin/import/roles', { rows: [{ name: 'مستورد', permissions: 'الكل' }] }, bearer(hr));
    assert.equal(roles.j.errors.length, 1);
    const users = await call('POST', '/admin/import/users', { rows: [{ name: 'مالك', role: 'موارد بشرية', email: f.ownerEmail, password: 'hacked123', branches: 'الكل' }] }, bearer(hr));
    assert.equal(users.j.errors.length, 1);
    assert.equal((await call('POST', '/auth/login', { email: f.ownerEmail, password: f.ownerPassword })).s, 200);
  });

  it('سحب الصلاحية يسري فورًا على الجلسة القائمة', async () => {
    const before = await call('GET', '/admin/roles', undefined, bearer(hr));
    assert.equal(before.s, 200);
    await call('PUT', `/admin/roles/${hrRoleId}`, { name: 'موارد بشرية', permissions: ['reports.view'] }, bearer(f.ownerToken));
    const afterRes = await call('GET', '/admin/roles', undefined, bearer(hr));
    assert.equal(afterRes.s, 403);
  });

  it('البريد فريد على مستوى المنصة', async () => {
    const other = await c.prisma.user.findFirst({ where: { companyId: { not: f.companyId }, email: { not: null } } });
    // البريد الموجود في هذه المنشأة نفسها كافٍ للاختبار إن لم توجد منشأة أخرى
    const email = other?.email ?? f.ownerEmail;
    const r = await call('POST', '/admin/users', { name: 'z', roleId: hrRoleId, email, password: hrPass, mustChangePassword: false, branchIds: [f.branchId] }, bearer(f.ownerToken));
    assert.equal(r.s, 400);
  });

  it('مستخدم محصور في فرع لا يُنشئ عرضًا (العروض للإدارة المركزية)', async () => {
    const O = bearer(f.ownerToken);
    const role = await call('POST', '/admin/roles', { name: 'عروض', permissions: ['promotions.manage'] }, O);
    const email = `pr.${f.tag}@test.local`;
    await call('POST', '/admin/users', { name: 'مدير فرع', roleId: role.j.id, email, password: hrPass, mustChangePassword: false, branchIds: [f.branchId], dataScope: 'BRANCHES' }, O);
    const login = await call('POST', '/auth/login', { email, password: hrPass });
    const r = await call('POST', '/admin/promotions', { name: 'محاولة', kind: 'PERCENT', value: 10 }, bearer(login.j.token));
    assert.equal(r.s, 403);
  });

  it('خمس محاولات دخول خاطئة توقف البريد حتى بكلمة صحيحة', async () => {
    const email = `hr.${f.tag}@test.local`;
    for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/auth/login', { email, password: `wrong${i}` })).s, 401);
    assert.equal((await call('POST', '/auth/login', { email, password: hrPass })).s, 429);
  });

  it('ترويسات الأمان موجودة وCORS لا يفتح لموقع غريب', async () => {
    const r = await fetch(`${c.base}/health`, { headers: { origin: 'https://evil.example' } });
    assert.match(r.headers.get('content-security-policy') ?? '', /default-src 'self'/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    if (process.env.NODE_ENV === 'production') assert.equal(r.headers.get('access-control-allow-origin'), null);
  });
});
