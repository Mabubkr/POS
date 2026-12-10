/**
 * طرق الدفع (admin/tenders) — حواف لم يغطها admin-tenders: الاسم من مسافات، التعديل الجزئي لا يغيّر
 * الحالة والترتيب، العزل بين الشركات، الصلاحيات، تكرار الكود بحالات مختلفة، وآخر طريقة مفعّلة.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { signJwt } from '../src/auth/crypto';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';

describe('طرق الدفع — حواف', () => {
  let c: Ctx;
  let a: Fixture;
  let b: Fixture;
  let call: ReturnType<typeof client>;
  let A: Record<string, string>;
  let B: Record<string, string>;
  const mk = (over: Record<string, unknown> = {}) => ({ code: 'AMEX', name: 'أمريكان', kind: 'CARD', ...over });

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

  const list = async (h: Record<string, string>) => (await call('GET', '/admin/tenders', undefined, h)).j as { id: string; code: string; isActive: boolean; requiresRef: boolean; sortOrder: number; name: string }[];

  it('T1 الاسم من مسافات فقط مرفوض في الإنشاء والتعديل ولا يُحفظ فارغًا', async () => {
    const r = await call('POST', '/admin/tenders', mk({ code: 'BLANK', name: '   ' }), A);
    assert.equal(r.s, 400, `حُفظت طريقة باسم فارغ: ${JSON.stringify(r.j)}`);
    const ok = await call('POST', '/admin/tenders', mk({ code: 'NAMED', name: ' مسمّاة ' }), A);
    assert.equal(ok.s, 201, JSON.stringify(ok.j));
    assert.equal(ok.j.name, 'مسمّاة', 'الاسم لم يُقصّ');
    const u = await call('PUT', `/admin/tenders/${ok.j.id}`, mk({ code: 'NAMED', name: '  ' }), A);
    assert.equal(u.s, 400);
    assert.equal((await list(A)).find((t) => t.code === 'NAMED')!.name, 'مسمّاة');
    assert.equal((await list(A)).some((t) => t.code === 'BLANK'), false);
  });

  it('T2 التعديل بلا isActive لا يعيد تفعيل طريقة موقوفة (باقي الحقول استبدال كامل كما في admin-tenders T5)', async () => {
    const t = await call('POST', '/admin/tenders', mk({ code: 'KEEP', requiresRef: true, sortOrder: 7, isActive: true }), A);
    assert.equal(t.s, 201);
    await call('PUT', `/admin/tenders/${t.j.id}`, mk({ code: 'KEEP', requiresRef: true, sortOrder: 7, isActive: false }), A);
    const e = await call('PUT', `/admin/tenders/${t.j.id}`, mk({ code: 'KEEP', name: 'بعد التعديل' }), A);
    assert.equal(e.s, 200, JSON.stringify(e.j));
    assert.equal(e.j.isActive, false, 'التعديل أعاد تفعيل طريقة موقوفة');
    assert.equal(e.j.name, 'بعد التعديل');
    // والإنشاء بلا isActive يبقى مفعّلًا
    const n = await call('POST', '/admin/tenders', mk({ code: 'FRESH' }), A);
    assert.equal(n.j.isActive, true);
  });

  it('T3 عزل الشركات: لا قراءة ولا تعديل لطريقة شركة أخرى، ونفس الكود يصلح لشركتين', async () => {
    const mine = await call('POST', '/admin/tenders', mk({ code: 'ISO' }), A);
    const theirs = await call('POST', '/admin/tenders', mk({ code: 'ISO' }), B);
    assert.equal(mine.s, 201);
    assert.equal(theirs.s, 201, 'نفس الكود في شركة أخرى يجب أن يُقبل');
    assert.ok(!(await list(A)).some((t) => t.id === theirs.j.id), 'طريقة شركة أخرى ظهرت');
    assert.equal((await call('PUT', `/admin/tenders/${theirs.j.id}`, mk({ code: 'ISO', name: 'اختراق' }), A)).s, 404);
    assert.equal((await list(B)).find((t) => t.id === theirs.j.id)!.name, 'أمريكان');
  });

  it('T4 الأكواد: مكرر بحالة مختلفة مرفوض، والتعديل بحالة مختلفة للكود نفسه مقبول، وحواف الصيغة', async () => {
    assert.equal((await call('POST', '/admin/tenders', mk({ code: 'DUP' }), A)).s, 201);
    assert.equal((await call('POST', '/admin/tenders', mk({ code: 'dup' }), A)).s, 400, 'كود مكرر بحرف صغير');
    for (const bad of ['', '-X', '_X', 'A B', 'مدى', 'X'.repeat(21), 'A.B']) {
      assert.equal((await call('POST', '/admin/tenders', mk({ code: bad }), A)).s, 400, `كود غير صالح: "${bad}"`);
    }
    assert.equal((await call('POST', '/admin/tenders', mk({ code: 'X'.repeat(20) }), A)).s, 201, '20 خانة مسموحة');
    const t = (await list(A)).find((x) => x.code === 'DUP')!;
    assert.equal((await call('PUT', `/admin/tenders/${t.id}`, mk({ code: 'dup' }), A)).s, 200, 'نفس الكود بحرف صغير');
    assert.equal((await call('PUT', `/admin/tenders/${t.id}`, mk({ code: 'OTHER' }), A)).s, 400, 'تغيير الكود');
  });

  it('T5 الصلاحيات: القراءة لأي مستخدم مسجّل، والكتابة تحتاج org.settings', async () => {
    const tag = `${a.tag}${Math.floor(Math.random() * 1e6)}`;
    const role = await c.prisma.role.create({ data: { companyId: a.companyId, name: `دور ${tag}`, permissions: ['reports.view'] } });
    const u = await c.prisma.user.create({ data: { companyId: a.companyId, roleId: role.id, name: `م ${tag}`, email: `u.${tag}@test.local`, passwordHash: 'x' } });
    const L = bearer(signJwt({ sub: u.id, companyId: a.companyId, permissions: ['reports.view'], tv: u.tokenVersion }));
    assert.equal((await call('GET', '/admin/tenders', undefined, L)).s, 200);
    assert.equal((await call('POST', '/admin/tenders', mk({ code: 'NOPE' }), L)).s, 403);
    const some = (await list(A))[0];
    assert.equal((await call('PUT', `/admin/tenders/${some.id}`, mk({ code: some.code }), L)).s, 403);
    assert.equal((await call('GET', '/admin/tenders')).s, 401);
    assert.equal((await call('PUT', `/admin/tenders/${randomUUID()}`, mk(), A)).s, 404);
    assert.equal((await call('PUT', '/admin/tenders/ليس-معرفًا', mk(), A)).s, 400);
  });

  it('T6 آخر طريقة مفعّلة لا تُوقَف', async () => {
    const all = await list(B);
    for (const t of all.slice(1)) {
      await call('PUT', `/admin/tenders/${t.id}`, mk({ code: t.code, kind: (t as unknown as { kind: string }).kind, isActive: false }), B);
    }
    const left = (await list(B)).filter((t) => t.isActive);
    assert.equal(left.length, 1, 'يجب أن تبقى طريقة مفعّلة واحدة');
    const r = await call('PUT', `/admin/tenders/${left[0].id}`, mk({ code: left[0].code, kind: (left[0] as unknown as { kind: string }).kind, isActive: false }), B);
    assert.equal(r.s, 400, 'أُوقفت آخر طريقة مفعّلة');
    assert.equal((await list(B)).filter((t) => t.isActive).length, 1);
  });
});
