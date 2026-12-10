/**
 * عرض سجل التدقيق (GET /admin/audit): البحث بنص فيه % أو _ حرفيًا، التواريخ الخاطئة، الترقيم بـ before،
 * شمول يوم «to»، الصلاحية، وعزل المنشآت (الصفوف وقائمة المستخدمين).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';

describe('عرض سجل التدقيق — حواف', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;

  type R = { id: string; entityName: string | null; createdAt: string };
  const list = (q = '', h = O) => call('GET', `/admin/audit${q ? `?${q}` : ''}`, undefined, h);
  const names = async (q: string) => ((await list(q)).j.rows as R[]).map((r) => r.entityName).sort();
  const mk = (F: Fixture, entityName: string, extra: Record<string, unknown> = {}) =>
    c.prisma.auditLog.create({
      data: { companyId: F.companyId, userId: F.ownerId, userName: `مالك ${F.tag}`, action: 'product.update', label: `تعديل ${entityName}`, entity: 'product', entityId: null, entityName, ...extra },
    });

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    for (const n of ['خصم 50%', 'خصم 500', 'صنف a_b', 'صنف axb', 'مسار c\\d', 'مسار cd']) await mk(f, n);
    await mk(other, 'سري للمنشأة الأخرى');
  });
  after(async () => {
    await c.prisma.auditLog.deleteMany({ where: { companyId: { in: [f.companyId, other.companyId] } } });
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('A1: رموز LIKE (% و _ و \\) في البحث تُعامل حرفيًا', async () => {
    assert.deepEqual(await names('q=' + encodeURIComponent('%')), ['خصم 50%']);
    assert.deepEqual(await names('q=' + encodeURIComponent('_')), ['صنف a_b']);
    assert.deepEqual(await names('q=' + encodeURIComponent('\\')), ['مسار c\\d']);
    assert.deepEqual(await names('q=' + encodeURIComponent('a_b')), ['صنف a_b']);
    // بحث عادي ما زال يعمل (الاسم غير حساس لحالة الأحرف)
    assert.deepEqual(await names('q=' + encodeURIComponent('AXB')), ['صنف axb']);
    assert.equal((await names('q=' + encodeURIComponent('خصم'))).length, 2);
  });

  it('A2: تواريخ ومعرّفات خاطئة 400 لا 500', async () => {
    for (const q of ['from=abc', 'to=2026-99-99', 'before=zzz', 'userId=not-a-uuid', 'from=2026-02-30x']) {
      const r = await list(q);
      assert.equal(r.s, 400, `${q}: ${r.s} ${JSON.stringify(r.j)}`);
    }
  });

  it('A3: يوم «to» شامل، و«from» في المستقبل فارغ', async () => {
    const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
    assert.equal(((await list(`from=${today}&to=${today}`)).j.rows as R[]).length, 6);
    assert.equal(((await list('from=2099-01-01')).j.rows as R[]).length, 0);
    assert.equal(((await list('to=2000-01-01')).j.rows as R[]).length, 0);
  });

  it('A4: الترقيم: 100 صفًا ثم الباقي بلا تكرار، وmore يطابق', async () => {
    const base = Date.now() - 3600_000;
    await c.prisma.auditLog.createMany({
      data: Array.from({ length: 104 }, (_, i) => ({
        companyId: f.companyId, userId: f.ownerId, userName: 'مالك', action: 'item.update', label: 'تعديل صنف', entity: 'item', entityName: `ترقيم ${i}`, createdAt: new Date(base - i * 1000),
      })),
    });
    const first = (await list('action=item')).j;
    assert.equal(first.rows.length, 100);
    assert.equal(first.more, true);
    const last = first.rows[99].createdAt;
    const second = (await list(`action=item&before=${encodeURIComponent(last)}`)).j;
    assert.equal(second.rows.length, 4);
    assert.equal(second.more, false);
    const ids = new Set([...first.rows, ...second.rows].map((r: R) => r.id));
    assert.equal(ids.size, 104, 'تكرار أو فقد بين الصفحتين');
  });

  it('A5: الصلاحية والعزل: لا audit.view ممنوع، ومنشأة أخرى لا ترى صفوفنا ولا مستخدمينا', async () => {
    assert.equal((await call('GET', '/admin/audit')).s, 401);
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `بلا تدقيق ${f.tag}`, permissions: ['reports.view'] } });
    const u = await c.prisma.user.create({ data: { companyId: f.companyId, roleId: role.id, name: 'قارئ', email: `na.${f.tag}@test.local`, passwordHash: 'x' } });
    const H = bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: ['reports.view'], tv: u.tokenVersion }));
    assert.equal((await list('', H)).s, 403);

    const theirs = (await list('', bearer(other.ownerToken))).j;
    assert.deepEqual((theirs.rows as R[]).map((r) => r.entityName), ['سري للمنشأة الأخرى']);
    assert.ok(!theirs.users.some((x: { id: string }) => x.id === f.ownerId), 'مستخدمونا ظهروا لهم');
    const mine = (await list()).j;
    assert.ok(!(mine.rows as R[]).some((r) => r.entityName === 'سري للمنشأة الأخرى'));
    assert.ok(!mine.users.some((x: { id: string }) => x.id === other.ownerId));
    // فلتر معرّف مستخدم منشأة أخرى لا يكشف شيئًا
    assert.equal(((await list(`userId=${other.ownerId}`)).j.rows as R[]).length, 0);
  });
});
