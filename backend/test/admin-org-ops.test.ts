/**
 * بند org (specs/coverage-map.md، P1): الطاولات (إنشاء/حذف/نطاق الفرع/عزل المنشآت)،
 * قائمة الصلاحيات، وشعار المنشأة (الصيغ والحجم والاستبدال والحذف).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';

const NIL = '00000000-0000-4000-8000-000000000000';
// PNG 1x1
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

describe('المنشأة: الطاولات والصلاحيات والشعار', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;

  const mk = async (perms: string[], name: string, branchIds?: string[]) => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `${name} ${f.tag}`, permissions: perms } });
    const u = await c.prisma.user.create({
      data: { companyId: f.companyId, roleId: role.id, name, email: `${name}.${f.tag}@test.local`, passwordHash: 'x', ...(branchIds ? { dataScope: 'BRANCHES' as const } : {}) },
    });
    for (const b of branchIds ?? []) await c.prisma.userBranch.create({ data: { userId: u.id, branchId: b } });
    return bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: perms, tv: u.tokenVersion }));
  };
  const addTable = (branchId: string, body: Record<string, unknown>, h = O) => call('POST', `/admin/branches/${branchId}/tables`, body, h);
  let origin = '';
  const upload = async (h: Record<string, string>, parts: { type: string; data: Buffer | string; name?: string } | null) => {
    const fd = new FormData();
    if (parts) fd.append('file', new Blob([parts.data as BlobPart], { type: parts.type }), parts.name ?? 'logo');
    const r = await fetch(`${c.base}/admin/company/logo`, { method: 'POST', headers: h, body: fd });
    return { s: r.status, j: await r.json().catch(() => ({})) };
  };

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    origin = new URL(c.base).origin;
    call = client(c.base);
    O = bearer(f.ownerToken);
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('T1: الطاولات: الإنشاء والتحقق من المدخلات والاسم المكرر', async () => {
    const ok = await addTable(f.branchId, { name: 'T1', area: 'الصالة', seats: 6 });
    assert.equal(ok.s, 201, JSON.stringify(ok.j));
    assert.equal(ok.j.seats, 6);
    for (const bad of [{}, { name: '' }, { name: 'X', seats: 0 }, { name: 'X', seats: 1.5 }, { name: 'X', seats: -3 }, { name: 'X', area: 5 }, { name: '   ' }]) {
      assert.equal((await addTable(f.branchId, bad)).s, 400, JSON.stringify(bad));
    }
    const dup = await addTable(f.branchId, { name: 'T1' });
    assert.equal(dup.s, 400, `اسم طاولة مكرر في نفس الفرع يجب أن يرفض بـ 400 لا 500: ${JSON.stringify(dup.j)}`);
    // نفس الاسم في فرع آخر مسموح
    assert.equal((await addTable(f.branch2Id, { name: 'T1' })).s, 201);
    assert.equal((await addTable(NIL, { name: 'Z' })).s, 404);
    assert.equal((await addTable('bad', { name: 'Z' })).s, 400);
    // فرع منشأة أخرى
    assert.equal((await addTable(other.branchId, { name: 'اختراق' })).s, 404);
    assert.equal(await c.prisma.diningTable.count({ where: { branchId: other.branchId } }), 0);
  });

  it('T2: حذف الطاولة: عزل المنشآت، وطاولة لها طلبات لا تُحذف', async () => {
    const t = await c.prisma.diningTable.findFirstOrThrow({ where: { branchId: f.branchId, name: 'T1' } });
    assert.equal((await call('DELETE', `/admin/tables/${t.id}`, undefined, bearer(other.ownerToken))).s, 404);
    assert.equal((await call('DELETE', `/admin/tables/bad`, undefined, O)).s, 400);
    assert.equal((await call('DELETE', `/admin/tables/${NIL}`, undefined, O)).s, 404);
    await c.prisma.order.create({
      data: {
        id: randomUUID(), companyId: f.companyId, branchId: f.branchId, deviceId: f.deviceId, userId: f.ownerId, tableId: t.id,
        orderNumber: 1, type: 'DINE_IN', subtotal: 100, vatAmount: 15, total: 115, createdAt: new Date(), businessDate: new Date(),
      },
    });
    const del = await call('DELETE', `/admin/tables/${t.id}`, undefined, O);
    assert.equal(del.s, 400, JSON.stringify(del.j));
    assert.ok(await c.prisma.diningTable.findUnique({ where: { id: t.id } }));
    const free = await addTable(f.branchId, { name: 'FREE' });
    assert.equal((await call('DELETE', `/admin/tables/${free.j.id}`, undefined, O)).s, 200);
    assert.equal((await call('DELETE', `/admin/tables/${free.j.id}`, undefined, O)).s, 404, 'الحذف مرتين');
  });

  it('T3: الصلاحيات المطلوبة للطاولات', async () => {
    const noPerm = await mk(['orders.create'], 'cashier1');
    const t = await addTable(f.branchId, { name: 'PERM' });
    assert.equal((await addTable(f.branchId, { name: 'P2' }, noPerm)).s, 403);
    assert.equal((await call('DELETE', `/admin/tables/${t.j.id}`, undefined, noPerm)).s, 403);
    assert.equal((await call('DELETE', `/admin/tables/${t.j.id}`, undefined, {})).s, 401);
    assert.ok(await c.prisma.diningTable.findUnique({ where: { id: t.j.id } }));
  });

  it('T4: مدير نطاقه فرع واحد لا يعدّل في فرع غير فرعه', async () => {
    const scoped = await mk(['org.branches', 'org.settings'], 'branchmgr', [f.branchId]);
    const foreign = await addTable(f.branch2Id, { name: 'B2T' });
    assert.equal(foreign.s, 201);
    assert.ok([403, 404].includes((await addTable(f.branch2Id, { name: 'HACK' }, scoped)).s), 'إضافة طاولة في فرع خارج النطاق');
    assert.ok([403, 404].includes((await call('DELETE', `/admin/tables/${foreign.j.id}`, undefined, scoped)).s), 'حذف طاولة فرع خارج النطاق');
    assert.ok(await c.prisma.diningTable.findUnique({ where: { id: foreign.j.id } }));
    assert.equal(await c.prisma.diningTable.count({ where: { branchId: f.branch2Id, name: 'HACK' } }), 0);
    const dev = await call('POST', '/admin/devices', { branchId: f.branch2Id, name: 'جهاز دخيل', type: 'CASHIER' }, scoped);
    assert.ok([403, 404].includes(dev.s), `جهاز في فرع خارج النطاق: ${JSON.stringify(dev.j)}`);
    const b2 = await c.prisma.branch.findUniqueOrThrow({ where: { id: f.branch2Id } });
    const put = await call('PUT', `/admin/branches/${f.branch2Id}`, { name: 'اسم مخترق', nameEn: b2.nameEn }, scoped);
    assert.ok([403, 404].includes(put.s), `تعديل فرع خارج النطاق: ${JSON.stringify(put.j)}`);
    assert.equal((await c.prisma.branch.findUniqueOrThrow({ where: { id: f.branch2Id } })).name, b2.name);
    // داخل نطاقه يعمل
    assert.equal((await addTable(f.branchId, { name: 'MINE' }, scoped)).s, 201);
  });

  it('T5: قائمة الصلاحيات: من يراها ومن لا', async () => {
    const r = await call('GET', '/admin/permissions', undefined, O);
    assert.equal(r.s, 200);
    assert.ok(Array.isArray(r.j) && r.j.length > 3);
    for (const g of r.j) {
      assert.ok(g.group && Array.isArray(g.items));
      for (const i of g.items) assert.ok(i.key && i.label);
    }
    const keys = r.j.flatMap((g: { items: { key: string }[] }) => g.items.map((i) => i.key));
    assert.equal(new Set(keys).size, keys.length, 'مفتاح صلاحية مكرر');
    assert.ok(keys.includes('org.users'));
    assert.equal((await call('GET', '/admin/permissions', undefined, await mk(['org.users'], 'hr'))).s, 200);
    assert.equal((await call('GET', '/admin/permissions', undefined, await mk(['import.data'], 'imp'))).s, 200);
    assert.equal((await call('GET', '/admin/permissions', undefined, await mk(['reports.sales'], 'rep'))).s, 403);
    assert.equal((await call('GET', '/admin/permissions', undefined, {})).s, 401);
  });

  it('T6: الشعار: الصيغ والحجم والاستبدال والحذف', async () => {
    assert.equal((await upload(O, null)).s, 400, 'بلا ملف');
    assert.equal((await upload(O, { type: 'text/html', data: '<script>alert(1)</script>', name: 'x.html' })).s, 400);
    assert.equal((await upload(O, { type: 'image/svg+xml', data: '<svg onload="alert(1)"/>', name: 'x.svg' })).s, 400);
    assert.equal((await upload(O, { type: 'image/gif', data: PNG, name: 'x.gif' })).s, 400);
    const big = await upload(O, { type: 'image/png', data: Buffer.alloc(1024 * 1024 + 10, 1), name: 'big.png' });
    assert.equal(big.s, 413, JSON.stringify(big.j));
    const first = await upload(O, { type: 'image/png', data: PNG, name: 'a.png' });
    assert.equal(first.s, 201, JSON.stringify(first.j));
    const url1 = first.j.logoUrl as string;
    assert.match(url1, new RegExp(`^/uploads/company/${f.companyId}-[0-9a-f]{8}\\.png$`));
    assert.equal((await fetch(origin + url1)).status, 200);
    const second = await upload(O, { type: 'image/jpeg', data: PNG, name: 'b.jpg' });
    assert.equal(second.s, 201);
    const url2 = second.j.logoUrl as string;
    assert.notEqual(url1, url2);
    assert.match(url2, /\.jpg$/);
    assert.equal((await fetch(origin + url1)).status, 404, 'الشعار القديم يُحذف عند الاستبدال');
    // شعار منشأة أخرى لا يتأثر
    assert.equal((await c.prisma.company.findUniqueOrThrow({ where: { id: other.companyId } })).logoUrl, null);
    assert.equal((await call('DELETE', '/admin/company/logo', undefined, O)).s, 200);
    assert.equal((await c.prisma.company.findUniqueOrThrow({ where: { id: f.companyId } })).logoUrl, null);
    assert.equal((await fetch(origin + url2)).status, 404);
    assert.equal((await call('DELETE', '/admin/company/logo', undefined, O)).s, 200, 'الحذف مرتين لا يكسر');
  });

  it('T7: الشعار يحتاج صلاحية إعدادات المنشأة', async () => {
    const noPerm = await mk(['orders.create'], 'cashier2');
    assert.equal((await upload(noPerm, { type: 'image/png', data: PNG, name: 'a.png' })).s, 403);
    assert.equal((await call('DELETE', '/admin/company/logo', undefined, noPerm)).s, 403);
    assert.equal((await upload({}, { type: 'image/png', data: PNG, name: 'a.png' })).s, 401);
  });
});
