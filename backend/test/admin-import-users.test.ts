/**
 * استيراد الأدوار والموظفين من Excel (specs/coverage-map.md، P2): منع تصعيد الصلاحيات، وحماية الحسابات الأعلى،
 * وأن العمود الناقص لا يمسح ولا يعيد تفعيل أحد، وأن تغيير الدور أو الإيقاف يسري فورًا على الجلسة المفتوحة.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';

type Result = { created: number; updated: number; errors: { row: number; status: string; message?: string }[] };

describe('الاستيراد: الأدوار والموظفون', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let tag: string;
  let branchName = '';
  let ownerRoleName = '';

  const login = async (u: { id: string; tokenVersion: number }, perms: string[]) =>
    bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: perms, tv: u.tokenVersion }));
  const mk = async (perms: string[], name: string) => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `${name} ${tag}`, permissions: perms } });
    const u = await c.prisma.user.create({ data: { companyId: f.companyId, roleId: role.id, name, email: `${name}.${tag}@test.local`, passwordHash: 'x' } });
    return { role, user: u, h: await login(u, perms) };
  };
  const imp = async (kind: string, rows: unknown, h = O) => {
    const r = await call('POST', `/admin/import/${kind}`, { rows }, h);
    return { s: r.s, j: r.j as Result };
  };
  const errs = (r: { j: Result }) => r.j.errors.map((e) => `${e.row}:${e.message}`).join(' | ');

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    tag = f.tag;
    ownerRoleName = (await c.prisma.role.findUniqueOrThrow({ where: { id: f.ownerRoleId } })).name;
    branchName = (await c.prisma.branch.findUniqueOrThrow({ where: { id: f.branchId } })).name;
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('U1: الأدوار: المفتاح والاسم العربي والكل، والتحقق والعزل', async () => {
    const r = await imp('roles', [
      { name: `أدوار ${tag} أ`, permissions: 'orders.create|orders.pay' },
      { name: `أدوار ${tag} ب`, permissions: 'orders.create، orders.void' },
      { name: `أدوار ${tag} ج`, permissions: 'صلاحية-وهمية' },
      { name: '', permissions: 'orders.create' },
      { name: `أدوار ${tag} هـ`, permissions: 'الكل' },
    ]);
    assert.equal(r.j.created, 3, errs(r));
    assert.deepEqual(r.j.errors.map((e) => e.row), [4, 5]);
    const a = await c.prisma.role.findFirstOrThrow({ where: { companyId: f.companyId, name: `أدوار ${tag} أ` } });
    assert.deepEqual([...a.permissions].sort(), ['orders.create', 'orders.pay']);
    assert.deepEqual((await c.prisma.role.findFirstOrThrow({ where: { companyId: f.companyId, name: `أدوار ${tag} هـ` } })).permissions, ['*']);
    assert.equal(await c.prisma.role.count({ where: { companyId: other.companyId, name: { contains: tag } } }), 0);
  });

  it('U2: الأدوار: السطر بلا عمود الصلاحيات لا يمسح صلاحيات الدور', async () => {
    const before = await c.prisma.role.findFirstOrThrow({ where: { companyId: f.companyId, name: `أدوار ${tag} أ` } });
    const r = await imp('roles', [{ name: `أدوار ${tag} أ` }]);
    assert.equal(r.j.errors.length, 0, errs(r));
    const after = await c.prisma.role.findUniqueOrThrow({ where: { id: before.id } });
    assert.deepEqual([...after.permissions].sort(), [...before.permissions].sort(), 'الصلاحيات كما هي');
    // التحديث الصريح يعمل
    await imp('roles', [{ name: `أدوار ${tag} أ`, permissions: 'orders.create' }]);
    assert.deepEqual((await c.prisma.role.findUniqueOrThrow({ where: { id: before.id } })).permissions, ['orders.create']);
  });

  it('U3: تصعيد الصلاحيات عبر الملف مرفوض', async () => {
    const hr = await mk(['org.users', 'import.data', 'orders.create'], 'hr');
    const r = await imp('roles', [
      { name: `تصعيد ${tag} 1`, permissions: 'orders.create' }, // ضمن صلاحياته
      { name: `تصعيد ${tag} 2`, permissions: 'orders.create|menu.products' }, // زيادة
      { name: `تصعيد ${tag} 3`, permissions: 'الكل' },
      { name: ownerRoleName, permissions: 'orders.create' }, // تعديل دور المالك
    ], hr.h);
    assert.equal(r.j.created, 1, errs(r));
    assert.deepEqual(r.j.errors.map((e) => e.row), [3, 4, 5]);
    const owner = await c.prisma.role.findFirstOrThrow({ where: { companyId: f.companyId, permissions: { has: '*' } } });
    assert.deepEqual(owner.permissions, ['*'], 'دور المالك لم يتغير');
    // لا يعدّل دورًا فيه ما لا يملكه حتى بسطر اسم فقط
    await c.prisma.role.update({ where: { id: (await c.prisma.role.findFirstOrThrow({ where: { companyId: f.companyId, name: `تصعيد ${tag} 1` } })).id }, data: { permissions: ['menu.products', 'orders.create'] } });
    const again = await imp('roles', [{ name: `تصعيد ${tag} 1`, permissions: 'orders.create' }], hr.h);
    assert.equal(again.j.updated, 0, errs(again));
    assert.deepEqual((await c.prisma.role.findFirstOrThrow({ where: { companyId: f.companyId, name: `تصعيد ${tag} 1` } })).permissions.sort(), ['menu.products', 'orders.create']);
  });

  it('U4: الموظفون: الإنشاء والتحقق من الحقول', async () => {
    const roleName = `أدوار ${tag} أ`;
    const base = { role: roleName, branches: branchName };
    const r = await imp('users', [
      { ...base, name: `موظف ${tag} 1`, pin: '4821' },
      { ...base, name: `موظف ${tag} 2`, pin: '12' }, // قصير
      { ...base, name: `موظف ${tag} 3`, pin: '48a21' },
      { ...base, name: `موظف ${tag} 4` }, // بلا PIN ولا كلمة مرور
      { ...base, name: `موظف ${tag} 5`, pin: '5937', email: 'ليس-بريدًا' },
      { ...base, name: `موظف ${tag} 6`, password: 'Abcdef12' }, // كلمة مرور بلا بريد
      { ...base, name: `موظف ${tag} 7`, email: `u7.${tag}@test.local`, password: 'short' },
      { ...base, name: `موظف ${tag} 8`, pin: '6048', role: 'دور غير موجود' },
      { ...base, name: `موظف ${tag} 9`, pin: '7159', branches: 'فرع غير موجود' },
      { ...base, name: `موظف ${tag} 10`, pin: '8260', branches: '' },
      { ...base, name: `موظف ${tag} 11`, email: `U11.${tag}@Test.Local`, password: 'Abcdef123' },
      { ...base, name: `موظف ${tag} 12`, pin: '9371', branches: 'الكل' },
    ]);
    assert.equal(r.j.created, 3, errs(r));
    assert.deepEqual(r.j.errors.map((e) => e.row), [3, 4, 5, 6, 7, 8, 9, 10, 11]);
    const u11 = await c.prisma.user.findFirstOrThrow({ where: { companyId: f.companyId, name: `موظف ${tag} 11` } });
    assert.equal(u11.email, `u11.${tag}@test.local`, 'البريد بحروف صغيرة');
    assert.equal(u11.mustChangePassword, true, 'كلمة مرور مؤقتة');
    assert.notEqual(u11.passwordHash, 'Abcdef123');
    const all = await c.prisma.userBranch.count({ where: { user: { name: `موظف ${tag} 12` } } });
    assert.equal(all, await c.prisma.branch.count({ where: { companyId: f.companyId } }), 'الكل = كل الفروع');
    // رمز مكرر في نفس الفرع لموظف آخر
    const dup = await imp('users', [{ ...base, name: `موظف ${tag} 13`, pin: '4821' }]);
    assert.equal(dup.j.created, 0, `PIN مكرر في الفرع: ${errs(dup)}`);
  });

  it('U5: الموظف الموقوف لا يعود للعمل بملف بلا عمود التفعيل', async () => {
    const roleName = `أدوار ${tag} أ`;
    const base = { role: roleName, branches: branchName };
    await imp('users', [{ ...base, name: `موقوف ${tag}`, pin: '1357', isActive: 'لا' }]);
    const u = await c.prisma.user.findFirstOrThrow({ where: { companyId: f.companyId, name: `موقوف ${tag}` } });
    assert.equal(u.isActive, false);
    const r = await imp('users', [{ ...base, name: `موقوف ${tag}`, pin: '1357' }]);
    assert.equal(r.j.updated, 1, errs(r));
    assert.equal((await c.prisma.user.findUniqueOrThrow({ where: { id: u.id } })).isActive, false, 'يبقى موقوفًا');
    const on = await imp('users', [{ ...base, name: `موقوف ${tag}`, pin: '1357', isActive: 'نعم' }]);
    assert.equal(on.j.updated, 1);
    assert.equal((await c.prisma.user.findUniqueOrThrow({ where: { id: u.id } })).isActive, true, 'التفعيل الصريح يعمل');
  });

  it('U6: الحسابات الأعلى محمية، ولا يوقف المستخدم حسابه ولا يغيّر دوره', async () => {
    const hr = await mk(['org.users', 'import.data', 'orders.create'], 'hr2');
    await c.prisma.userBranch.create({ data: { userId: hr.user.id, branchId: f.branchId } });
    const base = { branches: branchName };
    const r = await imp('users', [
      { ...base, name: 'مالك', email: f.ownerEmail, role: `أدوار ${tag} ب`, pin: '2468' }, // حساب المالك
      { ...base, name: `جديد ${tag}`, role: ownerRoleName, pin: '3579' }, // إسناد دور المالك
      { ...base, name: `جديد ${tag}`, role: `أدوار ${tag} ب`, pin: '3579' }, // دور فيه صلاحيات لا يملكها (orders.void)
      { ...base, name: hr.user.name, email: hr.user.email, role: hr.role.name, pin: '4680', isActive: 'لا' }, // إيقاف نفسه
      { ...base, name: hr.user.name, email: hr.user.email, role: `أدوار ${tag} أ`, pin: '4680' }, // تغيير دور نفسه
    ], hr.h);
    assert.equal(r.j.created + r.j.updated, 0, errs(r));
    assert.equal(r.j.errors.length, 5);
    const owner = await c.prisma.user.findUniqueOrThrow({ where: { id: f.ownerId } });
    assert.equal(owner.roleId, f.ownerRoleId, 'المالك لم يتغير');
    assert.equal((await c.prisma.user.findUniqueOrThrow({ where: { id: hr.user.id } })).isActive, true);
  });

  it('U7: تغيير الدور أو الإيقاف عبر الملف يسري فورًا على الجلسة المفتوحة', async () => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `فوري ${tag}`, permissions: ['menu.products'] } });
    const u = await c.prisma.user.create({ data: { companyId: f.companyId, roleId: role.id, name: `فوري ${tag}`, email: `fawri.${tag}@test.local`, passwordHash: 'x' } });
    const h = await login(u, ['menu.products']);
    assert.equal((await call('GET', '/admin/menu-qr', undefined, h)).s, 200, 'يعمل قبل التغيير');
    // سحب الصلاحية عبر استيراد الأدوار
    assert.equal((await imp('roles', [{ name: role.name, permissions: 'orders.create' }])).j.updated, 1);
    assert.equal((await call('GET', '/admin/menu-qr', undefined, h)).s, 403, 'الصلاحية سُحبت فورًا');
    // إيقافه عبر استيراد الموظفين
    await imp('roles', [{ name: role.name, permissions: 'menu.products' }]);
    assert.equal((await call('GET', '/admin/menu-qr', undefined, h)).s, 200);
    const off = await imp('users', [{ name: u.name, email: u.email, role: role.name, branches: branchName, isActive: 'لا' }]);
    assert.equal(off.j.updated, 1, errs(off));
    assert.equal((await call('GET', '/admin/menu-qr', undefined, h)).s, 401, 'الموقوف يُطرد فورًا');
  });

  it('U8: حد مستخدمي اللوحة في الباقة ينطبق على الاستيراد', async () => {
    const used = await c.prisma.user.count({ where: { companyId: f.companyId, isActive: true, passwordHash: { not: null } } });
    await c.prisma.company.update({ where: { id: f.companyId }, data: { maxUsers: used } });
    const base = { role: `أدوار ${tag} أ`, branches: branchName };
    const over = await imp('users', [{ ...base, name: `حد ${tag}`, email: `limit.${tag}@test.local`, password: 'Abcdef123' }]);
    assert.equal(over.j.created, 0, errs(over));
    // كاشير بـ PIN فقط لا يحسب من مستخدمي اللوحة
    const cashier = await imp('users', [{ ...base, name: `حد ${tag} كاشير`, pin: '5173' }]);
    assert.equal(cashier.j.created, 1, errs(cashier));
    await c.prisma.company.update({ where: { id: f.companyId }, data: { maxUsers: null } });
  });
});
