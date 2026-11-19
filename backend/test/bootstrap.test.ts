/**
 * أول حسابات على خادم جديد، وكلمات المرور التي يضعها غير صاحبها:
 * - مالك المنصة في الإنتاج من PLATFORM_ADMIN_* فقط (مستقل عن أي منشأة)، وكلمته مؤقتة.
 * - مدير المنشأة الأولى من INITIAL_ADMIN_* (اختياري)، وكلمته مؤقتة.
 * - مدير منشأة ينشئه أو يعيد كلمته فريق المنصة، وعضو فريق يضيفه المالك: مؤقتة كذلك.
 */
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { purgeCompany } from '../src/platform/company-data';
import { PlatformBootstrap } from '../src/platform/platform.controller';
import { AdminBootstrap } from '../src/auth/auth.controller';
import { hashPassword, signJwt } from '../src/auth/crypto';
import { stepOf, totpAt } from '../src/auth/two-factor';

const ENV = ['NODE_ENV', 'PLATFORM_ADMIN_EMAIL', 'PLATFORM_ADMIN_PASSWORD', 'INITIAL_ADMIN_EMAIL', 'INITIAL_ADMIN_PASSWORD', 'INITIAL_COMPANY_NAME'];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const setEnv = (v: Record<string, string | undefined>) => {
  for (const k of ENV) delete process.env[k];
  for (const [k, x] of Object.entries(v)) if (x !== undefined) process.env[k] = x;
};

/** قاعدة فارغة وهمية تسجّل ما يُنشأ */
function emptyDb() {
  const created: Record<string, unknown[]> = { platformAdmin: [], user: [], company: [] };
  const db = {
    platformAdmin: { count: async () => 0, create: async ({ data }: { data: unknown }) => created.platformAdmin.push(data) },
    user: { count: async () => 0, findFirst: async () => null, create: async ({ data }: { data: unknown }) => created.user.push(data) },
    role: { findMany: async () => [], findFirst: async () => null, create: async () => ({ id: 'role-1' }) },
    company: { findFirst: async () => null, create: async ({ data }: { data: { name: string } }) => (created.company.push(data), { id: 'co-1', name: data.name }) },
    branch: { count: async () => 0, create: async () => ({}) },
  };
  return { db: db as never, created };
}

describe('التشغيل الأول على خادم جديد', () => {
  afterEach(() => setEnv(saved));

  it('الإنتاج: مالك المنصة من PLATFORM_ADMIN_* بكلمة مؤقتة، ومستقل عن المنشأة', async () => {
    setEnv({ NODE_ENV: 'production', PLATFORM_ADMIN_EMAIL: 'Owner@Zimam.sa', PLATFORM_ADMIN_PASSWORD: 'Very#Strong2026' });
    const { db, created } = emptyDb();
    await new PlatformBootstrap(db).onModuleInit();
    assert.equal(created.platformAdmin.length, 1);
    const a = created.platformAdmin[0] as { email: string; role: string; mustChangePassword: boolean };
    assert.deepEqual([a.email, a.role, a.mustChangePassword], ['owner@zimam.sa', 'OWNER', true]);
  });

  it('الإنتاج بلا PLATFORM_ADMIN_*: لا يُنسخ مدير المنشأة مالكًا للمنصة', async () => {
    setEnv({ NODE_ENV: 'production', INITIAL_ADMIN_EMAIL: 'admin@kayan.sa', INITIAL_ADMIN_PASSWORD: 'Kayan#Admin2026' });
    const { db, created } = emptyDb();
    await new PlatformBootstrap(db).onModuleInit();
    assert.equal(created.platformAdmin.length, 0);
  });

  it('كلمة مالك المنصة أقصر من 10 أحرف: لا يُنشأ', async () => {
    setEnv({ NODE_ENV: 'production', PLATFORM_ADMIN_EMAIL: 'owner@zimam.sa', PLATFORM_ADMIN_PASSWORD: 'short' });
    const { db, created } = emptyDb();
    await new PlatformBootstrap(db).onModuleInit();
    assert.equal(created.platformAdmin.length, 0);
  });

  it('مدير المنشأة الأولى من INITIAL_ADMIN_* بكلمة مؤقتة، وبدونها لا تُنشأ منشأة', async () => {
    setEnv({ NODE_ENV: 'production', INITIAL_ADMIN_EMAIL: 'admin@kayan.sa', INITIAL_ADMIN_PASSWORD: 'Kayan#Admin2026', INITIAL_COMPANY_NAME: 'قهوة كيان' });
    const one = emptyDb();
    await new AdminBootstrap(one.db).onModuleInit();
    const u = one.created.user[0] as { email: string; mustChangePassword: boolean };
    assert.deepEqual([u.email, u.mustChangePassword], ['admin@kayan.sa', true]);
    assert.equal((one.created.company[0] as { name: string }).name, 'قهوة كيان');

    setEnv({ NODE_ENV: 'production' });
    const none = emptyDb();
    await new AdminBootstrap(none.db).onModuleInit();
    assert.deepEqual([none.created.user.length, none.created.company.length], [0, 0]);
  });
});

describe('كلمات المرور التي يضعها فريق المنصة مؤقتة', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  const email = () => `owner.${f.tag}@test.local`;
  const pass = 'Owner#Temp2026';
  let ownerId: string;
  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    const a = await c.prisma.platformAdmin.create({ data: { name: 'مالك مؤقت', email: email(), passwordHash: hashPassword(pass), role: 'OWNER', mustChangePassword: true } });
    ownerId = a.id;
  });
  after(async () => {
    const co = await c.prisma.company.findMany({ where: { name: { startsWith: `منشأة ${f.tag}` } } });
    for (const x of co) await purgeCompany(c.prisma, x.id);
    await c.prisma.platformAdmin.deleteMany({ where: { email: { in: [email(), `member.${f.tag}@test.local`] } } });
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('مالك بكلمة مؤقتة: كلمة المرور أولًا، ثم التحقق الثنائي، ثم الشاشات', async () => {
    const l = await call('POST', '/platform/auth/login', { email: email(), password: pass });
    assert.equal(l.s, 200);
    assert.equal(l.j.admin.mustChangePassword, true);
    const T = bearer(l.j.token);
    const blocked = await call('GET', '/platform/companies', undefined, T);
    assert.equal(blocked.s, 403);
    assert.match(blocked.j.message, /مؤقتة/);
    assert.equal((await call('POST', '/platform/me/2fa/setup', undefined, T)).s, 403, 'كلمة المرور قبل التحقق الثنائي');
    assert.equal((await call('PUT', '/platform/me/password', { current: pass, next: pass }, T)).s, 400, 'لا تُعاد الكلمة نفسها');

    const ch = await call('PUT', '/platform/me/password', { current: pass, next: 'Owner#Mine2026x' }, T);
    assert.equal(ch.s, 200, JSON.stringify(ch.j));
    assert.equal(ch.j.admin.mustChangePassword, false);
    const T2 = bearer(ch.j.token);
    const tfa = await call('GET', '/platform/companies', undefined, T2);
    assert.equal(tfa.s, 403);
    assert.match(tfa.j.message, /التحقق الثنائي/);
    const s = await call('POST', '/platform/me/2fa/setup', undefined, T2);
    const en = await call('POST', '/platform/me/2fa/enable', { code: totpAt(s.j.secret, stepOf()) }, T2);
    assert.equal(en.s, 200, JSON.stringify(en.j));
    assert.equal((await call('GET', '/platform/companies', undefined, bearer(en.j.token))).s, 200);
  });

  it('منشأة ينشئها فريق المنصة: مديرها يغيّر الكلمة عند أول دخول، وكذلك بعد إعادة تعيينها', async () => {
    const a = await c.prisma.platformAdmin.findUniqueOrThrow({ where: { id: ownerId } });
    const P = bearer(signJwt({ sub: a.id, companyId: '', permissions: [], scope: 'platform', tv: a.tokenVersion }, 1));
    const adminEmail = `kayan.${f.tag}@test.local`;
    const r = await call('POST', '/platform/companies', { name: `منشأة ${f.tag}`, adminName: 'مدير كيان', adminEmail, adminPassword: 'Kayan#First2026' }, P);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    const login = await call('POST', '/auth/login', { email: adminEmail, password: 'Kayan#First2026' });
    assert.equal(login.j.user.mustChangePassword, true);

    const ch = await call('PUT', '/auth/me/password', { current: 'Kayan#First2026', next: 'Kayan#Mine2026' }, bearer(login.j.token));
    assert.equal(ch.s, 200, JSON.stringify(ch.j));
    const reset = await call('POST', `/platform/companies/${r.j.id}/reset-owner-password`, { password: 'Kayan#Reset2026' }, P);
    assert.ok(reset.s < 300, JSON.stringify(reset.j));
    const again = await call('POST', '/auth/login', { email: adminEmail, password: 'Kayan#Reset2026' });
    assert.equal(again.j.user.mustChangePassword, true);
  });

  it('عضو فريق يضيفه المالك: كلمته مؤقتة', async () => {
    const a = await c.prisma.platformAdmin.findUniqueOrThrow({ where: { id: ownerId } });
    const P = bearer(signJwt({ sub: a.id, companyId: '', permissions: [], scope: 'platform', tv: a.tokenVersion }, 1));
    const add = await call('POST', '/platform/team', { name: 'دعم', email: `member.${f.tag}@test.local`, role: 'SUPPORT', password: 'Member#Temp2026' }, P);
    assert.equal(add.s, 201, JSON.stringify(add.j));
    const l = await call('POST', '/platform/auth/login', { email: `member.${f.tag}@test.local`, password: 'Member#Temp2026' });
    assert.equal(l.j.admin.mustChangePassword, true);
  });
});
