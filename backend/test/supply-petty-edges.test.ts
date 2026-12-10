/**
 * المشتريات النقدية من الفروع (admin/supply/petty) وتقرير الامتثال (admin/supply/compliance):
 * فلاتر القائمة والتواريخ الخاطئة، الصلاحيات، النطاق الفرعي، عزل الشركات، رفع الإيصال، وفترات الامتثال.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { signJwt } from '../src/auth/crypto';
import { bearer, cleanup, client, Ctx, Fixture, seed, shift, startApp } from './helpers';

describe('المشتريات النقدية والامتثال — حواف', () => {
  let c: Ctx;
  let a: Fixture;
  let b: Fixture;
  let call: ReturnType<typeof client>;
  let A: Record<string, string>;
  let B: Record<string, string>;
  let mint: string;
  let approved: string, pending: string, pendingB: string;
  let shiftId: string, shiftB: string;

  const buy = async (F: Fixture, sid: string, amount: number, itemId: string, total = amount) => {
    const id = randomUUID();
    const r = await call('POST', '/sync/push', {
      shifts: [], orders: [],
      cashMovements: [{ id, shiftId: sid, userId: F.ownerId, type: 'OUT', reason: 'PETTY_PURCHASE', amount, createdAt: new Date().toISOString(), purchase: { vendorName: 'بقالة', lines: [{ itemId, quantity: '100', total }] } }],
    }, F.deviceHeaders);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.equal(r.j.cashMovements[0].result, 'accepted', JSON.stringify(r.j.cashMovements));
    return id;
  };
  async function userWith(permissions: string[], branchIds?: string[]) {
    const tag = `${a.tag}${Math.floor(Math.random() * 1e6)}`;
    const role = await c.prisma.role.create({ data: { companyId: a.companyId, name: `دور ${tag}`, permissions } });
    const u = await c.prisma.user.create({ data: { companyId: a.companyId, roleId: role.id, name: `م ${tag}`, email: `u.${tag}@test.local`, passwordHash: 'x', ...(branchIds ? { dataScope: 'BRANCHES' as const } : {}) } });
    for (const br of branchIds ?? []) await c.prisma.userBranch.create({ data: { userId: u.id, branchId: br } });
    return bearer(signJwt({ sub: u.id, companyId: a.companyId, permissions, tv: u.tokenVersion }));
  }
  const upload = (id: string, H: Record<string, string>, type: string, body: string) => {
    const form = new FormData();
    form.append('file', new Blob([Buffer.from(body)], { type }), 'r.bin');
    return fetch(`${c.base}/admin/supply/petty/${id}/receipt`, { method: 'POST', headers: H, body: form });
  };

  before(async () => {
    c = await startApp();
    a = await seed(c.prisma);
    b = await seed(c.prisma);
    call = client(c.base);
    A = bearer(a.ownerToken);
    B = bearer(b.ownerToken);
    const mk = async (F: Fixture, H: Record<string, string>) => {
      const r = await call('POST', '/admin/inventory/items', { name: `نعناع ${F.tag}`, type: 'RAW', baseUnit: 'جم' }, H);
      assert.equal(r.s, 201, JSON.stringify(r.j));
      return r.j.id as string;
    };
    mint = await mk(a, A);
    const mintB = await mk(b, B);
    const sa = shift(a), sb = shift(b);
    shiftId = sa.id; shiftB = sb.id;
    assert.equal((await call('POST', '/sync/push', { shifts: [sa], orders: [] }, a.deviceHeaders)).s, 200);
    assert.equal((await call('POST', '/sync/push', { shifts: [sb], orders: [] }, b.deviceHeaders)).s, 200);
    approved = await buy(a, shiftId, 1500, mint); // تحت الحد: تُعتمد فورًا
    pending = await buy(a, shiftId, 25000, mint); // فوق الحد: تنتظر
    pendingB = await buy(b, shiftB, 25000, mintB);
  });
  after(async () => {
    await cleanup(c.prisma, a);
    await cleanup(c.prisma, b);
    await c.close();
  });

  it('S1 القائمة: فلتر الحالة، وحالة غير معروفة قائمة فارغة، وعزل الشركات', async () => {
    const all = await call('GET', '/admin/supply/petty', undefined, A);
    assert.equal(all.s, 200, JSON.stringify(all.j));
    const ids = (all.j as { id: string }[]).map((x) => x.id);
    assert.ok(ids.includes(approved) && ids.includes(pending));
    assert.ok(!ids.includes(pendingB), 'ظهرت مشتريات شركة أخرى');
    const p = await call('GET', '/admin/supply/petty?status=PENDING', undefined, A);
    assert.deepEqual((p.j as { id: string }[]).map((x) => x.id), [pending]);
    const x = await call('GET', '/admin/supply/petty?status=WHATEVER', undefined, A);
    assert.equal(x.s, 200);
    assert.deepEqual(x.j, []);
  });

  it('S2 التواريخ الخاطئة في الفلتر ترجع 400 لا 500', async () => {
    for (const q of ['from=abc', 'to=not-a-date', 'from=2026-13-45', 'from=2026-01-01&to=xx']) {
      const r = await call('GET', `/admin/supply/petty?${q}`, undefined, A);
      assert.ok(r.s >= 400 && r.s < 500, `${q}: ${r.s} ${JSON.stringify(r.j)}`);
    }
  });

  it('S3 فلتر التاريخ: الفترة الشاملة تُرجع المشتريات، وفترة ماضية بعيدة لا تُرجع شيئًا', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const inRange = await call('GET', `/admin/supply/petty?from=${today}&to=${today}`, undefined, A);
    assert.ok((inRange.j as { id: string }[]).some((x) => x.id === pending), `اليوم: ${JSON.stringify(inRange.j).slice(0, 200)}`);
    const old = await call('GET', '/admin/supply/petty?from=2020-01-01&to=2020-01-31', undefined, A);
    assert.equal(old.s, 200);
    assert.deepEqual(old.j, []);
  });

  it('S4 الصلاحيات: بلا صلاحية المشتريات 403، والمستلم يقرأ ويرفع الإيصال لكن لا يعتمد', async () => {
    const none = await userWith(['supply.request']);
    assert.equal((await call('GET', '/admin/supply/petty', undefined, none)).s, 403);
    assert.equal((await call('POST', `/admin/supply/petty/${pending}/decide`, { approve: true }, none)).s, 403);
    assert.equal((await call('GET', '/admin/supply/petty')).s, 401);

    const recv = await userWith(['supply.receive']);
    assert.equal((await call('GET', '/admin/supply/petty', undefined, recv)).s, 200);
    assert.equal((await call('POST', `/admin/supply/petty/${pending}/decide`, { approve: true }, recv)).s, 403, 'المستلم لا يعتمد');
    const st = await c.prisma.pettyPurchase.findUnique({ where: { id: pending } });
    assert.equal(st?.status, 'PENDING');
  });

  it('S5 النطاق الفرعي: المحصور بفرع لا يرى مشتريات فرع آخر ولا يعتمدها ولا يرفع لها إيصالًا', async () => {
    const scoped = await userWith(['inventory.purchases', 'supply.approve'], [a.branch2Id]);
    const list = await call('GET', '/admin/supply/petty', undefined, scoped);
    assert.equal(list.s, 200);
    assert.ok(!(list.j as { id: string }[]).some((x) => x.id === pending), 'رأى فرعًا آخر');
    assert.equal((await call('GET', `/admin/supply/petty?branchId=${a.branchId}`, undefined, scoped)).s, 403);
    assert.equal((await call('POST', `/admin/supply/petty/${pending}/decide`, { approve: true }, scoped)).s, 404);
    const up = await upload(pending, scoped, 'image/png', 'x');
    assert.equal(up.status, 404);
    assert.equal((await c.prisma.pettyPurchase.findUnique({ where: { id: pending } }))?.status, 'PENDING');
  });

  it('S6 عزل الشركات: شركة أخرى لا تعتمد ولا ترفع إيصالًا لمشتريات ليست لها', async () => {
    assert.equal((await call('POST', `/admin/supply/petty/${pending}/decide`, { approve: true }, B)).s, 404);
    assert.equal((await upload(pending, B, 'image/png', 'x')).status, 404);
    assert.equal((await call('POST', `/admin/supply/petty/${randomUUID()}/decide`, { approve: true }, A)).s, 404);
    assert.equal((await c.prisma.pettyPurchase.findUnique({ where: { id: pending } }))?.status, 'PENDING');
  });

  it('S7 قرار الاعتماد: approve لازم يكون منطقيًا، وسبب الرفض لا يكون مسافات', async () => {
    assert.equal((await call('POST', `/admin/supply/petty/${pending}/decide`, {}, A)).s, 400, 'بلا approve');
    assert.equal((await call('POST', `/admin/supply/petty/${pending}/decide`, { approve: 'yes' }, A)).s, 400, 'approve نصي');
    assert.equal((await call('POST', `/admin/supply/petty/${pending}/decide`, { approve: false, note: '   ' }, A)).s, 400, 'سبب مسافات');
    assert.equal((await c.prisma.pettyPurchase.findUnique({ where: { id: pending } }))?.status, 'PENDING');
  });

  it('S8 رفع الإيصال: صيغة غير صورة وبلا ملف يُرفضان، والصورة تُحفظ وتستبدل السابقة', async () => {
    assert.equal((await upload(approved, A, 'text/plain', 'hello')).status, 400);
    assert.equal((await upload(approved, A, 'application/pdf', '%PDF')).status, 400);
    const none = await fetch(`${c.base}/admin/supply/petty/${approved}/receipt`, { method: 'POST', headers: A, body: new FormData() });
    assert.equal(none.status, 400);

    const one = await upload(approved, A, 'image/png', 'png-1');
    const t1 = await one.text();
    assert.equal(one.status, 201, t1);
    const u1 = JSON.parse(t1).receiptUrl as string;
    assert.match(u1, /^\/uploads\/petty\/.+\.png$/);
    const two = await upload(approved, A, 'image/jpeg', 'jpg-2');
    assert.equal(two.status, 201);
    const u2 = (await two.json()).receiptUrl as string;
    assert.notEqual(u1, u2);
    assert.equal((await c.prisma.pettyPurchase.findUnique({ where: { id: approved } }))?.receiptUrl, u2);
    // المعتمدة تبقى معتمدة (الإيصال لا يعيد ترحيلها)
    assert.equal((await c.prisma.pettyPurchase.findUnique({ where: { id: approved } }))?.status, 'APPROVED');
    assert.equal(await c.prisma.stockMovement.count({ where: { refId: approved } }), 1, 'ترحيل مكرر');
  });

  // ───── الامتثال ─────

  it('C1 الامتثال: فترة مقلوبة أو تاريخ خاطئ 400، وفترة صحيحة بلا فروع امتياز قائمة فارغة', async () => {
    for (const q of ['from=2026-02-01&to=2026-01-01', 'from=abc', 'to=abc', 'from=abc&to=abc']) {
      const r = await call('GET', `/admin/supply/compliance?${q}`, undefined, A);
      assert.equal(r.s, 400, `${q}: ${r.s} ${JSON.stringify(r.j)}`);
    }
    const ok = await call('GET', '/admin/supply/compliance?from=2026-01-01&to=2026-12-31', undefined, A);
    assert.equal(ok.s, 200, JSON.stringify(ok.j));
    assert.deepEqual(ok.j.branches, []);
    const dflt = await call('GET', '/admin/supply/compliance', undefined, A);
    assert.equal(dflt.s, 200);
  });

  it('C2 الامتثال: الصلاحية franchise.fees أو supply.settings فقط، وغير ذلك 403', async () => {
    assert.equal((await call('GET', '/admin/supply/compliance', undefined, await userWith(['supply.request']))).s, 403);
    assert.equal((await call('GET', '/admin/supply/compliance', undefined, await userWith(['inventory.purchases']))).s, 403);
    assert.equal((await call('GET', '/admin/supply/compliance', undefined, await userWith(['franchise.fees']))).s, 200);
    assert.equal((await call('GET', '/admin/supply/compliance', undefined, await userWith(['supply.settings']))).s, 200);
    assert.equal((await call('GET', '/admin/supply/compliance')).s, 401);
  });
});
