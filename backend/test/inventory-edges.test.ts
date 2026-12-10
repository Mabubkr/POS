/**
 * الموردون والأصناف (admin/inventory/suppliers|items): الاسم من مسافات، تعديل صنف موقوف بلا isActive،
 * العزل بين الشركات، والصلاحيات.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { signJwt } from '../src/auth/crypto';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';

describe('المخزون — موردون وأصناف: حواف', () => {
  let c: Ctx;
  let a: Fixture;
  let b: Fixture;
  let call: ReturnType<typeof client>;
  let A: Record<string, string>;
  let B: Record<string, string>;
  const item = (over: Record<string, unknown> = {}) => ({ name: 'صنف اختبار', type: 'RAW', baseUnit: 'جم', ...over });

  before(async () => {
    c = await startApp();
    a = await seed(c.prisma);
    b = await seed(c.prisma);
    call = client(c.base);
    A = bearer(a.ownerToken);
    B = bearer(b.ownerToken);
  });
  after(async () => {
    await cleanup(c.prisma, a);
    await cleanup(c.prisma, b);
    await c.close();
  });

  it('I1 المورد: الاسم من مسافات مرفوض (إنشاء وتعديل) والاسم يُقصّ', async () => {
    assert.equal((await call('POST', '/admin/inventory/suppliers', { name: '   ' }, A)).s, 400, 'مورد باسم فارغ');
    const ok = await call('POST', '/admin/inventory/suppliers', { name: '  مورد  ' }, A);
    assert.equal(ok.s, 201, JSON.stringify(ok.j));
    assert.equal(ok.j.name, 'مورد');
    assert.equal((await call('PUT', `/admin/inventory/suppliers/${ok.j.id}`, { name: '  ' }, A)).s, 400);
    const e = await call('PUT', `/admin/inventory/suppliers/${ok.j.id}`, { name: ' مورد 2 ', phone: '0500000000' }, A);
    assert.equal(e.s, 200);
    assert.equal(e.j.name, 'مورد 2');
    assert.equal(e.j.phone, '0500000000');
  });

  it('I2 الصنف: الاسم أو الوحدة الأساسية من مسافات مرفوض', async () => {
    assert.equal((await call('POST', '/admin/inventory/items', item({ name: '   ' }), A)).s, 400, 'صنف باسم فارغ');
    assert.equal((await call('POST', '/admin/inventory/items', item({ baseUnit: '  ' }), A)).s, 400, 'صنف بوحدة فارغة');
    const ok = await call('POST', '/admin/inventory/items', item({ name: ' جبن ', baseUnit: ' كجم ' }), A);
    assert.equal(ok.s, 201, JSON.stringify(ok.j));
    assert.equal(ok.j.name, 'جبن');
    assert.equal(ok.j.baseUnit, 'كجم');
    assert.equal(ok.j.isActive, true, 'الإنشاء بلا isActive يكون مفعّلًا');
    assert.equal((await call('PUT', `/admin/inventory/items/${ok.j.id}`, item({ name: ' ', baseUnit: 'كجم' }), A)).s, 400);
  });

  it('I3 تعديل صنف موقوف بلا isActive لا يعيد تفعيله', async () => {
    const it0 = await call('POST', '/admin/inventory/items', item({ name: 'صنف موقوف' }), A);
    assert.equal(it0.s, 201);
    const off = await call('PUT', `/admin/inventory/items/${it0.j.id}`, item({ name: 'صنف موقوف', isActive: false }), A);
    assert.equal(off.j.isActive, false);
    const e = await call('PUT', `/admin/inventory/items/${it0.j.id}`, item({ name: 'صنف موقوف معدّل' }), A);
    assert.equal(e.s, 200, JSON.stringify(e.j));
    assert.equal(e.j.isActive, false, 'التعديل أعاد تفعيل صنف موقوف');
    assert.equal(e.j.name, 'صنف موقوف معدّل');
    const on = await call('PUT', `/admin/inventory/items/${it0.j.id}`, item({ name: 'صنف موقوف معدّل', isActive: true }), A);
    assert.equal(on.j.isActive, true, 'التفعيل الصريح يعمل');
  });

  it('I4 عزل الشركات: مورد وصنف شركة أخرى لا يظهران ولا يُعدَّلان', async () => {
    const sup = await call('POST', '/admin/inventory/suppliers', { name: 'مورد ب' }, B);
    const it1 = await call('POST', '/admin/inventory/items', item({ name: 'صنف ب' }), B);
    assert.equal(sup.s, 201);
    assert.equal(it1.s, 201);
    const listA = JSON.stringify((await call('GET', '/admin/inventory/suppliers', undefined, A)).j);
    assert.ok(!listA.includes(sup.j.id), 'مورد شركة أخرى ظهر');
    const itemsA = JSON.stringify((await call('GET', '/admin/inventory/items', undefined, A)).j);
    assert.ok(!itemsA.includes(it1.j.id), 'صنف شركة أخرى ظهر');
    assert.equal((await call('PUT', `/admin/inventory/suppliers/${sup.j.id}`, { name: 'اختراق' }, A)).s, 404);
    assert.equal((await call('PUT', `/admin/inventory/items/${it1.j.id}`, item({ name: 'اختراق' }), A)).s, 404);
    assert.equal((await c.prisma.supplier.findUnique({ where: { id: sup.j.id } }))!.name, 'مورد ب');
    assert.equal((await call('GET', `/admin/inventory/suppliers/${sup.j.id}/statement`, undefined, A)).s === 200, false, 'كشف حساب مورد شركة أخرى');
  });

  it('I5 الصلاحيات: بلا inventory.suppliers لا قراءة ولا كتابة للموردين', async () => {
    const tag = `${a.tag}${Math.floor(Math.random() * 1e6)}`;
    const role = await c.prisma.role.create({ data: { companyId: a.companyId, name: `دور ${tag}`, permissions: ['reports.view'] } });
    const u = await c.prisma.user.create({ data: { companyId: a.companyId, roleId: role.id, name: `م ${tag}`, email: `u.${tag}@test.local`, passwordHash: 'x' } });
    const L = bearer(signJwt({ sub: u.id, companyId: a.companyId, permissions: ['reports.view'], tv: u.tokenVersion }));
    assert.equal((await call('GET', '/admin/inventory/suppliers', undefined, L)).s, 403);
    assert.equal((await call('POST', '/admin/inventory/suppliers', { name: 'ممنوع' }, L)).s, 403);
    assert.equal((await call('GET', '/admin/inventory/suppliers')).s, 401);
  });
});
