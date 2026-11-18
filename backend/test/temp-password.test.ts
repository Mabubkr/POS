/**
 * كلمة المرور المؤقتة: يولّدها النظام وتظهر للمدير مرة واحدة، ويُجبر الموظف على تغييرها
 * عند أول دخول قبل أي شاشة (من الخادم لا الواجهة فقط).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';

describe('كلمة المرور المؤقتة', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let A: Record<string, string>;
  let roleId: string;
  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    A = bearer(f.ownerToken);
    roleId = (await call('POST', '/admin/roles', { name: 'مدير مشتريات', permissions: ['inventory.purchases', 'inventory.suppliers', 'reports.view'] }, A)).j.id;
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  const email = () => `buyer.${f.tag}@test.local`;
  let userId: string;
  let temp: string;

  it('بلا بريد: لا كلمة مؤقتة', async () => {
    const r = await call('POST', '/admin/users', { name: 'مشتريات', roleId, passwordMode: 'TEMP', branchIds: [f.branchId] }, A);
    assert.equal(r.s, 400);
    assert.match(r.j.message, /بريد/);
  });

  it('النظام يولّد كلمة مؤقتة تظهر مرة واحدة ولا تُخزَّن صريحة', async () => {
    const r = await call('POST', '/admin/users', { name: 'مدير مشتريات', roleId, email: email(), passwordMode: 'TEMP', branchIds: [f.branchId] }, A);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    temp = r.j.tempPassword;
    userId = r.j.id;
    assert.match(temp, /^[A-Za-z2-9]{10}$/);
    const u = await c.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    assert.equal(u.mustChangePassword, true);
    assert.ok(u.passwordHash && !u.passwordHash.includes(temp));
  });

  it('أول دخول: الجلسة تقول «غيّرها»، والخادم يمنع أي شاشة حتى تُغيَّر', async () => {
    const login = await call('POST', '/auth/login', { email: email(), password: temp });
    assert.equal(login.s, 200);
    assert.equal(login.j.user.mustChangePassword, true);
    const T = bearer(login.j.token);
    assert.equal((await call('GET', '/auth/me', undefined, T)).s, 200);
    const blocked = await call('GET', '/admin/business-days', undefined, T);
    assert.equal(blocked.s, 403);
    assert.match(blocked.j.message, /مؤقتة/);

    const ch = await call('PUT', '/auth/me/password', { current: temp, next: 'Buyer#2026x' }, T);
    assert.equal(ch.s, 200, JSON.stringify(ch.j));
    const N = bearer(ch.j.token);
    assert.equal((await call('GET', '/admin/business-days', undefined, N)).s, 200);
    assert.equal((await call('GET', '/auth/me', undefined, N)).j.user.mustChangePassword, false);
    assert.equal((await call('GET', '/auth/me', undefined, T)).s, 401, 'الرمز القديم انتهى');
  });

  it('إعادة التعيين من التعديل: كلمة مؤقتة جديدة وتنتهي جلساته', async () => {
    const login = await call('POST', '/auth/login', { email: email(), password: 'Buyer#2026x' });
    const r = await call('PUT', `/admin/users/${userId}`, { name: 'مدير مشتريات', roleId, email: email(), passwordMode: 'TEMP', branchIds: [f.branchId] }, A);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.match(r.j.tempPassword, /^[A-Za-z2-9]{10}$/);
    assert.notEqual(r.j.tempPassword, temp);
    assert.equal((await call('GET', '/auth/me', undefined, bearer(login.j.token))).s, 401);
    const again = await call('POST', '/auth/login', { email: email(), password: r.j.tempPassword });
    assert.equal(again.j.user.mustChangePassword, true);
  });

  it('كلمة يكتبها المدير: يغيّرها الموظف عند أول دخول افتراضيًا، ويمكن إلغاء ذلك', async () => {
    const e1 = `set1.${f.tag}@test.local`, e2 = `set2.${f.tag}@test.local`;
    await call('POST', '/admin/users', { name: 'أ', roleId, email: e1, passwordMode: 'SET', password: 'Typed#2026', branchIds: [f.branchId] }, A);
    await call('POST', '/admin/users', { name: 'ب', roleId, email: e2, passwordMode: 'SET', password: 'Typed#2026', mustChangePassword: false, branchIds: [f.branchId] }, A);
    assert.equal((await call('POST', '/auth/login', { email: e1, password: 'Typed#2026' })).j.user.mustChangePassword, true);
    assert.equal((await call('POST', '/auth/login', { email: e2, password: 'Typed#2026' })).j.user.mustChangePassword, false);
    const short = await call('POST', '/admin/users', { name: 'ج', roleId, email: `s3.${f.tag}@test.local`, password: 'abc123', branchIds: [f.branchId] }, A);
    assert.equal(short.s, 400);
  });
});
