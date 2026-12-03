/**
 * قوائم المستندات الطويلة: الفترة والفرع والصفحات، ونطاق المستخدم المحصور في فروع،
 * وطلبات التوريد المفتوحة كاملة والمنتهية بالفترة.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';

const ago = (d: number) => new Date(Date.now() - d * 86400_000).toISOString().slice(0, 10);

describe('نافذة القوائم', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let B: Record<string, string>;
  let item: string;

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    const it = await call('POST', '/admin/inventory/items', { name: `دقيق ${f.tag}`, type: 'RAW', baseUnit: 'جم' }, O);
    item = it.j.id;
    // 5 مستندات افتتاحية: 3 للفرع الأول بتواريخ مختلفة و2 للثاني
    for (const [branchId, d] of [[f.branchId, 1], [f.branchId, 10], [f.branchId, 40], [f.branch2Id, 2], [f.branch2Id, 3]] as const) {
      const r = await call('POST', '/admin/inventory/documents', { type: 'WASTE', branchId, date: `${ago(d)}T09:00:00.000Z`, lines: [{ itemId: item, quantity: '1' }] }, O);
      assert.equal(r.s, 201, JSON.stringify(r.j));
    }
    // مستخدم محصور في الفرع الأول
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: 'مخزون فرع', permissions: ['inventory.stock'] } });
    const u = await c.prisma.user.create({ data: { companyId: f.companyId, roleId: role.id, name: 'أمين فرع', email: `b.${f.tag}@test.local`, passwordHash: 'x', dataScope: 'BRANCHES' } });
    await c.prisma.userBranch.create({ data: { userId: u.id, branchId: f.branchId } });
    B = bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: ['inventory.stock'], tv: u.tokenVersion }));
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  const docs = (q: string, h = O) => call('GET', `/admin/inventory/documents?type=WASTE&${q}`, undefined, h);

  it('بلا معاملات: كما كانت (كل المستندات حتى 300)', async () => {
    const r = await docs('');
    assert.equal(r.j.length, 5);
  });

  it('الفترة والفرع والصفحات', async () => {
    assert.equal((await docs(`from=${ago(15)}&to=${ago(0)}`)).j.length, 4, 'آخر 15 يومًا');
    assert.equal((await docs(`branchId=${f.branchId}`)).j.length, 3);
    const p1 = await docs('limit=2&offset=0');
    const p2 = await docs('limit=2&offset=2');
    const p3 = await docs('limit=2&offset=4');
    assert.deepEqual([p1.j.length, p2.j.length, p3.j.length], [2, 2, 1]);
    const ids = [...p1.j, ...p2.j, ...p3.j].map((d: { id: string }) => d.id);
    assert.equal(new Set(ids).size, 5, 'لا تكرار بين الصفحات');
    assert.equal((await docs('from=2026-13-01')).s, 400);
  });

  it('المحصور: فروعه فقط، وفرع خارج نطاقه يُرفض', async () => {
    assert.equal((await docs('', B)).j.length, 3);
    assert.equal((await docs(`branchId=${f.branch2Id}`, B)).s, 403);
  });

  it('طلبات التوريد: المفتوحة كاملة، والمنتهية بالفترة', async () => {
    await c.prisma.branch.update({ where: { id: f.branch2Id }, data: { locationType: 'WAREHOUSE' } });
    await c.prisma.branch.update({ where: { id: f.branchId }, data: { supplySourceId: f.branch2Id } });
    const mk = async () => (await call('POST', '/admin/supply/requests', { branchId: f.branchId, lines: [{ itemId: item, quantity: '10' }], submit: true }, O)).j.id as string;
    const open = await mk();
    const old = await mk();
    await call('POST', `/admin/supply/requests/${old}/reject`, { reason: 'تجربة' }, O);
    await c.prisma.supplyRequest.update({ where: { id: old }, data: { createdAt: new Date(Date.now() - 60 * 86400_000), status: 'CANCELLED' } });
    const o = await call('GET', '/admin/supply/requests?state=open', undefined, O);
    assert.deepEqual(o.j.map((r: { id: string }) => r.id), [open]);
    const recent = await call('GET', `/admin/supply/requests?state=done&from=${ago(30)}&to=${ago(0)}`, undefined, O);
    assert.equal(recent.j.length, 0);
    const all = await call('GET', `/admin/supply/requests?state=done&from=${ago(90)}&to=${ago(0)}`, undefined, O);
    assert.deepEqual(all.j.map((r: { id: string }) => r.id), [old]);
  });
});
