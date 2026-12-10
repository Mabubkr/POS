/**
 * مستحقات الامتياز — حواف لا يغطيها franchise-fees.test.ts: مدخلات خاطئة (معرّف غير UUID، سبب إلغاء مسافات)،
 * وصلاحيات النطاق: مستخدم شركة امتياز أو فرع لا يصدر ولا يلغي ولا يعدّل كشف غيره.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { hashPassword, signJwt } from '../src/auth/crypto';

const now = new Date();
const MONTH = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);

describe('مستحقات الامتياز — حواف', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let frA: string, frB: string;
  let stB: string;

  const mk = async (perms: string[], extra: Record<string, unknown>, tag: string) => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `${tag} ${f.tag}`, permissions: perms } });
    const u = await c.prisma.user.create({
      data: { companyId: f.companyId, roleId: role.id, name: tag, email: `${tag}.${f.tag}@test.local`, passwordHash: hashPassword('Fr#12345'), ...extra },
    });
    return { u, h: bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: perms, tv: u.tokenVersion })) };
  };
  const issue = (franchiseeId: unknown, month: unknown = MONTH, h = O) => call('POST', '/admin/franchise-fees/issue', { month, franchiseeId }, h);

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    frA = (await c.prisma.franchisee.create({ data: { companyId: f.companyId, code: `EA${f.tag}`.slice(0, 20), name: 'امتياز أ', royaltyBp: 500 } })).id;
    frB = (await c.prisma.franchisee.create({ data: { companyId: f.companyId, code: `EB${f.tag}`.slice(0, 20), name: 'امتياز ب', royaltyBp: 500 } })).id;
    for (const [br, fr] of [[f.branchId, frA], [f.branch2Id, frB]] as const) {
      await c.prisma.branch.update({ where: { id: br }, data: { ownership: 'FRANCHISE', franchiseeId: fr } });
      await c.prisma.branchOwnership.create({ data: { companyId: f.companyId, branchId: br, ownership: 'FRANCHISE', franchiseeId: fr, fromDate: new Date('2020-01-01T00:00:00Z') } });
    }
    const r = await issue(frB);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    stB = r.j.id;
  });
  after(async () => {
    await c.prisma.branchOwnership.deleteMany({ where: { branchId: { in: [f.branchId, f.branch2Id] } } });
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('E1 الإصدار: معرّف غير UUID أو ناقص أو شهر ناقص يرجع 400 لا 500', async () => {
    for (const body of [{ month: MONTH, franchiseeId: 'abc' }, { month: MONTH }, { franchiseeId: frA }, { month: MONTH, franchiseeId: 123 }, {}]) {
      const r = await call('POST', '/admin/franchise-fees/issue', body, O);
      assert.ok(r.s >= 400 && r.s < 500, `${JSON.stringify(body)}: ${r.s} ${JSON.stringify(r.j)}`);
    }
  });

  it('E2 القائمة: شهر خاطئ 400، وبلا شهر الافتراضي يعمل', async () => {
    for (const m of ['2026-00', '2026-1', 'x', '2026-13']) {
      assert.equal((await call('GET', `/admin/franchise-fees?month=${m}`, undefined, O)).s, 400, m);
    }
    const d = await call('GET', '/admin/franchise-fees', undefined, O);
    assert.equal(d.s, 200, JSON.stringify(d.j));
    assert.match(d.j.month, /^\d{4}-\d{2}$/);
    assert.equal((await call('GET', '/admin/franchise-fees/history/not-a-uuid', undefined, O)).s, 400);
  });

  it('E3 رقم SAP: مسافات فقط تمسحه، وأطول من 40 أو غير نص مرفوض', async () => {
    const ok = await call('PUT', `/admin/franchise-fees/${stB}/sap`, { sapInvoiceNo: 'INV-1' }, O);
    assert.equal(ok.j.sapInvoiceNo, 'INV-1');
    const blank = await call('PUT', `/admin/franchise-fees/${stB}/sap`, { sapInvoiceNo: '   ' }, O);
    assert.equal(blank.s, 200);
    assert.equal(blank.j.sapInvoiceNo, null);
    assert.equal((await call('PUT', `/admin/franchise-fees/${stB}/sap`, { sapInvoiceNo: 'x'.repeat(41) }, O)).s, 400);
    assert.equal((await call('PUT', `/admin/franchise-fees/${stB}/sap`, { sapInvoiceNo: 123 }, O)).s, 400);
    assert.equal((await call('PUT', '/admin/franchise-fees/not-a-uuid/sap', {}, O)).s, 400);
  });

  it('E4 مستخدم شركة امتياز أ لا يصدر ولا يعدّل ولا يلغي كشف شركة ب', async () => {
    const { h } = await mk(['franchise.fees'], { dataScope: 'FRANCHISEE', scopeFranchiseeId: frA }, 'fra');
    const iss = await issue(frB, MONTH, h);
    assert.ok([403, 404].includes(iss.s), `إصدار لشركة أخرى: ${iss.s} ${JSON.stringify(iss.j)}`);
    const sap = await call('PUT', `/admin/franchise-fees/${stB}/sap`, { sapInvoiceNo: 'HACK' }, h);
    assert.ok([403, 404].includes(sap.s), `SAP لشركة أخرى: ${sap.s}`);
    const del = await call('DELETE', `/admin/franchise-fees/${stB}`, { reason: 'محاولة إلغاء لشركة أخرى' }, h);
    assert.ok([403, 404].includes(del.s), `إلغاء لشركة أخرى: ${del.s}`);
    const st = await c.prisma.franchiseStatement.findUnique({ where: { id: stB } });
    assert.equal(st?.voidedAt, null, 'الكشف أُلغي رغم النطاق');
    assert.equal(st?.sapInvoiceNo, null, 'تغيّر رقم SAP رغم النطاق');
  });

  it('E5 مستخدم محصور بفرع شركة ب لا يصدر كشف شركة أ', async () => {
    const { h } = await mk(['franchise.fees'], { dataScope: 'BRANCHES' }, 'brs');
    const u = await c.prisma.user.findFirstOrThrow({ where: { email: `brs.${f.tag}@test.local` } });
    await c.prisma.userBranch.create({ data: { userId: u.id, branchId: f.branch2Id } });
    const seen = (await call('GET', `/admin/franchise-fees?month=${MONTH}`, undefined, h)).j.rows.map((r: { franchisee: { id: string } }) => r.franchisee.id);
    assert.deepEqual(seen, [frB], 'يرى شركة فرعه فقط');
    const iss = await issue(frA, MONTH, h);
    assert.ok([403, 404].includes(iss.s), `إصدار خارج النطاق: ${iss.s} ${JSON.stringify(iss.j)}`);
    assert.equal(await c.prisma.franchiseStatement.count({ where: { franchiseeId: frA } }), 0);
  });

  it('E6 سبب الإلغاء مسافات فقط مرفوض ولا يلغي', async () => {
    for (const reason of ['   ', '  ab  ']) {
      const r = await call('DELETE', `/admin/franchise-fees/${stB}`, { reason }, O);
      assert.equal(r.s, 400, `"${reason}": ${r.s} ${JSON.stringify(r.j)}`);
    }
    assert.equal((await c.prisma.franchiseStatement.findUnique({ where: { id: stB } }))?.voidedAt, null);
  });
});
