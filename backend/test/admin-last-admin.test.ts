/**
 * حماية آخر مدير + مطابقة الموظفين بالكود في الاستيراد (specs/coverage-map.md، P2).
 * القاعدة: يبقى في المنشأة مدير نشط واحد على الأقل دوره «*» وعنده كلمة مرور.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';
import { forgetUser } from '../src/auth/access';

type Result = { created: number; updated: number; errors: { row: number; message?: string }[] };

describe('آخر مدير + كود الموظف', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let tag: string;
  let branchName = '';
  let ownerRoleName = '';
  let ownerName = '';

  const tokenOf = (u: { id: string; tokenVersion: number }, perms: string[]) =>
    bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: perms, tv: u.tokenVersion }));
  const mkRole = (perms: string[], name: string) => c.prisma.role.create({ data: { companyId: f.companyId, name: `${name} ${tag}`, permissions: perms } });
  const mkUser = (roleId: string, name: string, extra: Record<string, unknown> = {}) =>
    c.prisma.user.create({ data: { companyId: f.companyId, roleId, name: `${name} ${tag}`, email: `${name}.${tag}@test.local`.replace(/\s/g, ''), ...extra } });
  const putUser = (id: string, u: { name: string; email: string | null }, roleId: string, isActive: boolean, h: Record<string, string>) =>
    call('PUT', `/admin/users/${id}`, { name: u.name, email: u.email, roleId, branchIds: [f.branchId], isActive }, h);
  const imp = async (kind: string, rows: unknown, h = O) => {
    const r = await call('POST', `/admin/import/${kind}`, { rows }, h);
    return r.j as Result;
  };
  const errs = (r: Result) => (r.errors ? r.errors.map((e) => `${e.row}:${e.message}`).join(' | ') : '') || JSON.stringify(r);
  const adminsLeft = () => c.prisma.user.count({ where: { companyId: f.companyId, isSystem: false, isActive: true, passwordHash: { not: null }, role: { permissions: { has: '*' } } } });

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    tag = f.tag;
    ownerRoleName = (await c.prisma.role.findUniqueOrThrow({ where: { id: f.ownerRoleId } })).name;
    ownerName = (await c.prisma.user.findUniqueOrThrow({ where: { id: f.ownerId } })).name;
    branchName = (await c.prisma.branch.findUniqueOrThrow({ where: { id: f.branchId } })).name;
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('G1: لا تُسحب «الكل» من الدور الوحيد لآخر مدير، وتُسمح لو بقي مدير آخر', async () => {
    assert.equal(await adminsLeft(), 1);
    const role = await c.prisma.role.findUniqueOrThrow({ where: { id: f.ownerRoleId } });
    const body = (perms: string[], name = role.name) => ({ name, permissions: perms });
    // تغيير الاسم مع بقاء «الكل» مسموح
    assert.equal((await call('PUT', `/admin/roles/${role.id}`, body(['*'], `${role.name} م`), O)).s, 200);
    // سحب «الكل» من المدير الوحيد مرفوض والدور كما هو
    const bad = await call('PUT', `/admin/roles/${role.id}`, body(['orders.create'], `${role.name} م`), O);
    assert.equal(bad.s, 400);
    assert.match(JSON.stringify(bad.j), /مدير نشط/);
    assert.deepEqual((await c.prisma.role.findUniqueOrThrow({ where: { id: role.id } })).permissions, ['*']);
    // مدير ثاني بكلمة مرور في دور آخر → السحب مسموح
    const r2 = await mkRole(['*'], 'مدراء');
    await mkUser(r2.id, 'مدير2', { passwordHash: 'x' });
    assert.equal((await call('PUT', `/admin/roles/${role.id}`, body(['orders.create'], `${role.name} م`), O)).s, 200);
    assert.equal(await adminsLeft(), 1, 'بقي المدير الثاني');
    await c.prisma.role.update({ where: { id: role.id }, data: { permissions: ['*'], name: role.name } }); // إعادة للحالة الأولى
    forgetUser(f.ownerId);
    await c.prisma.user.deleteMany({ where: { roleId: r2.id } });
    await c.prisma.role.delete({ where: { id: r2.id } });
  });

  it('G2: المدير بلا كلمة مرور لا يُحسب، فلا يُوقَف أو يُنقَل الوحيد الحقيقي', async () => {
    const ghostRole = await mkRole(['*'], 'مدير-شبح');
    const ghost = await mkUser(ghostRole.id, 'شبح'); // صلاحيات كاملة لكن بلا دخول للوحة
    const gh = tokenOf(ghost, ['*']);
    const plain = await mkRole(['orders.create'], 'عادي');
    const owner = await c.prisma.user.findUniqueOrThrow({ where: { id: f.ownerId } });
    // الإيقاف
    const off = await putUser(f.ownerId, owner, f.ownerRoleId, false, gh);
    assert.equal(off.s, 400, JSON.stringify(off.j));
    // النقل لدور بلا «الكل»
    const move = await putUser(f.ownerId, owner, plain.id, true, gh);
    assert.equal(move.s, 400, JSON.stringify(move.j));
    const after = await c.prisma.user.findUniqueOrThrow({ where: { id: f.ownerId } });
    assert.equal(after.isActive, true);
    assert.equal(after.roleId, f.ownerRoleId);
    // تعديل لا يمس الصلاحيات (اسم) مسموح
    assert.equal((await putUser(f.ownerId, { name: `${owner.name}`, email: owner.email }, f.ownerRoleId, true, gh)).s, 200);
    // بوجود مدير ثاني حقيقي يصبح الإيقاف مسموحًا
    const real = await mkUser(f.ownerRoleId, 'حقيقي', { passwordHash: 'x' });
    assert.equal((await putUser(f.ownerId, owner, f.ownerRoleId, false, gh)).s, 200);
    assert.equal(await adminsLeft(), 1);
    await c.prisma.user.update({ where: { id: f.ownerId }, data: { isActive: true, tokenVersion: owner.tokenVersion } }); // الإيقاف ألغى جلسته
    forgetUser(f.ownerId);
    await c.prisma.user.delete({ where: { id: real.id } });
    await c.prisma.user.delete({ where: { id: ghost.id } });
    await c.prisma.role.deleteMany({ where: { id: { in: [ghostRole.id, plain.id] } } });
  });

  it('G3: الاستيراد يخضع للحماية نفسها (أدوار وموظفون)', async () => {
    const ghostRole = await mkRole(['*'], 'مدير-شبح3');
    const ghost = await mkUser(ghostRole.id, 'شبح3');
    const gh = tokenOf(ghost, ['*']);
    const plain = await mkRole(['orders.create'], 'عادي3');
    const owner = await c.prisma.user.findUniqueOrThrow({ where: { id: f.ownerId } });
    const roles = await imp('roles', [{ name: ownerRoleName, permissions: 'orders.create' }], gh);
    assert.equal(roles.updated, 0, errs(roles));
    assert.match(errs(roles), /مدير نشط/);
    assert.deepEqual((await c.prisma.role.findUniqueOrThrow({ where: { id: f.ownerRoleId } })).permissions, ['*']);
    const base = { name: ownerName, email: owner.email, branches: branchName };
    const demote = await imp('users', [{ ...base, role: plain.name }], gh);
    assert.equal(demote.updated, 0, errs(demote));
    const off = await imp('users', [{ ...base, role: ownerRoleName, isActive: 'لا' }], gh);
    assert.equal(off.updated, 0, errs(off));
    assert.match(errs(off), /مدير نشط/);
    const u = await c.prisma.user.findUniqueOrThrow({ where: { id: f.ownerId } });
    assert.equal(u.isActive, true);
    assert.equal(u.roleId, f.ownerRoleId);
    // طلب سليم يمر
    const ok = await imp('users', [{ ...base, role: ownerRoleName }], gh);
    assert.equal(ok.updated, 1, errs(ok));
    await c.prisma.user.delete({ where: { id: ghost.id } });
    await c.prisma.role.deleteMany({ where: { id: { in: [ghostRole.id, plain.id] } } });
  });

  it('G4: طلبان متزامنان لا يزيلان المديرين معًا', async () => {
    const r1 = f.ownerRoleId;
    const r2 = (await mkRole(['*'], 'مدراء4')).id;
    const second = await mkUser(r2, 'مدير4', { passwordHash: 'x' });
    const h2 = tokenOf(second, ['*']);
    const name1 = (await c.prisma.role.findUniqueOrThrow({ where: { id: r1 } })).name;
    const name2 = (await c.prisma.role.findUniqueOrThrow({ where: { id: r2 } })).name;
    // كل مدير يسحب «الكل» من دور الآخر في اللحظة نفسها
    const [x, y] = await Promise.all([
      call('PUT', `/admin/roles/${r2}`, { name: name2, permissions: ['orders.create'] }, O),
      call('PUT', `/admin/roles/${r1}`, { name: name1, permissions: ['orders.create'] }, h2),
    ]);
    assert.deepEqual([x.s, y.s].sort(), [200, 400], `${x.s}/${y.s}`);
    assert.equal(await adminsLeft(), 1);
    await c.prisma.role.update({ where: { id: r1 }, data: { permissions: ['*'] } });
    await c.prisma.user.delete({ where: { id: second.id } });
    await c.prisma.role.delete({ where: { id: r2 } });
  });

  it('G5: الكاشير بنفس الاسم: المطابقة بالاسم وحده مرفوضة، وبالكود تعدّل الصحيح', async () => {
    const role = await mkRole(['orders.create'], 'كاشير5');
    const a = await mkUser(role.id, 'كاشير', { email: null, code: 'EMP-9001' });
    const b = await mkUser(role.id, 'كاشير', { email: null, code: 'EMP-9002' });
    const name = a.name;
    const row = { name, role: role.name, branches: branchName };
    const amb = await imp('users', [{ ...row, pin: '4826' }]);
    assert.equal(amb.updated + amb.created, 0, errs(amb));
    assert.match(errs(amb), /أكثر من موظف/);
    // بالكود: يعدّل الثاني فقط
    const ok = await imp('users', [{ ...row, code: 'emp-9002', pin: '4826' }]);
    assert.equal(ok.updated, 1, errs(ok));
    assert.ok((await c.prisma.user.findUniqueOrThrow({ where: { id: b.id } })).pinHash || (await c.prisma.user.findUniqueOrThrow({ where: { id: b.id } })).pinSealed);
    const aa = await c.prisma.user.findUniqueOrThrow({ where: { id: a.id } });
    assert.ok(!aa.pinHash && !aa.pinSealed, 'الأول لم يتغير');
    // كود غير موجود وبلا بريد → موظف جديد بهذا الكود، لا مطابقة بالاسم
    const fresh = await imp('users', [{ ...row, code: 'EMP-9003', pin: '5937' }]);
    assert.equal(fresh.created, 1, errs(fresh));
    assert.equal((await c.prisma.user.findFirstOrThrow({ where: { companyId: f.companyId, code: 'EMP-9003' } })).name, name);
    assert.equal(await c.prisma.user.count({ where: { companyId: f.companyId, name } }), 3);
  });

  it('G6: التحقق من كود الموظف: الصيغة والتكرار وثبات الكود وتوليد تلقائي', async () => {
    const role = await mkRole(['orders.create'], 'كاشير6');
    const row = { role: role.name, branches: branchName };
    const r = await imp('users', [
      { ...row, name: `ك6 ${tag} 1`, code: 'XYZ-1', pin: '1357' }, // بادئة خطأ
      { ...row, name: `ك6 ${tag} 2`, code: 'EMP-9001', pin: '2468' }, // الكود يخص موظفًا موجودًا: هو المفتاح فيُحدَّث ذلك الموظف
      { ...row, name: `ك6 ${tag} 3`, pin: '3579' }, // بلا كود: يُولَّد
    ]);
    assert.equal(r.created, 1, errs(r));
    assert.equal(r.updated, 1, errs(r));
    assert.deepEqual(r.errors.map((e) => e.row), [2]);
    assert.equal((await c.prisma.user.findFirstOrThrow({ where: { companyId: f.companyId, code: 'EMP-9001' } })).name, `ك6 ${tag} 2`);
    const gen = await c.prisma.user.findFirstOrThrow({ where: { companyId: f.companyId, name: `ك6 ${tag} 3` } });
    assert.match(gen.code ?? '', /^EMP-\d{4}$/);
    // الكود ثابت: لا يتغير لموظف له كود
    const change = await imp('users', [{ ...row, name: gen.name, code: 'EMP-9100', email: undefined }]);
    assert.equal(change.updated, 0, errs(change));
  });
});
