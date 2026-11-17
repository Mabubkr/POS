/**
 * م2: رمز الكاشير بمفتاح لكل فرع (PBKDF2 بملح الفرع)، وتفرّده داخل الفرع، وقوته بحسب الدور،
 * وبقاء الرموز القديمة صالحة حتى إعادة تعيينها.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { hashPin } from '../src/auth/crypto';
import { legacyPinHash, pinKey, PIN_ITERATIONS, verifyPinAt } from '../src/auth/pin';

describe('رمز الكاشير لكل فرع', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let A: Record<string, string>;
  let cashierRole: string;

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    A = bearer(f.ownerToken);
    cashierRole = (await c.prisma.role.create({ data: { companyId: f.companyId, name: 'كاشير', permissions: ['orders.create', 'orders.pay', 'shift.open', 'shift.close'] } })).id;
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  const user = (name: string, pin: string, branchIds: string[], roleId = cashierRole) =>
    call('POST', '/admin/users', { name, roleId, pin, branchIds }, A);

  it('رموز سهلة التخمين تُرفض، والمشرف يحتاج 6 أرقام', async () => {
    for (const pin of ['1111', '1234', '4321', '9012', '000000']) {
      const r = await user('ضعيف', pin, [f.branchId]);
      assert.equal(r.s, 400, pin);
      assert.match(r.j.message, /سهل التخمين/);
    }
    const sup = await user('مشرف', '2580', [f.branchId], f.ownerRoleId);
    assert.equal(sup.s, 400);
    assert.match(sup.j.message, /6 أرقام/);
    assert.equal((await user('مشرف', '258013', [f.branchId], f.ownerRoleId)).s, 201);
  });

  let ali: string;
  it('الرمز يُخزَّن مشفّرًا، ومفتاحه في كل فرع بملح الفرع (لا تجزئة قديمة)', async () => {
    const r = await user('علي', '4826', [f.branchId, f.branch2Id]);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    ali = r.j.id;
    const u = await c.prisma.user.findUniqueOrThrow({ where: { id: ali }, include: { branches: { include: { branch: true } } } });
    assert.equal(u.pinHash, null);
    assert.ok(u.pinSealed && !u.pinSealed.includes('4826'));
    assert.equal(u.branches.length, 2);
    for (const b of u.branches) assert.equal(b.pinKey, pinKey('4826', b.branch.pinSalt));
    assert.notEqual(u.branches[0].pinKey, u.branches[1].pinKey, 'ملح مختلف لكل فرع');
  });

  it('التفرّد داخل الفرع فقط: نفس الرمز مرفوض في فرع علي، ومقبول في فرع آخر', async () => {
    const clash = await user('سالم', '4826', [f.branchId]);
    assert.equal(clash.s, 400);
    assert.match(clash.j.message, /مستخدم لموظف آخر في فرع/);
    // فرع لا يعمل فيه علي
    const b3 = await c.prisma.branch.create({ data: { companyId: f.companyId, name: `فرع ثالث ${f.tag}` } });
    const ok = await user('سالم', '4826', [b3.id]);
    assert.equal(ok.s, 201, JSON.stringify(ok.j));
  });

  it('المنيو يرسل مفتاح الفرع وملحه، لا الرمز ولا تجزئته القديمة', async () => {
    const m = await call('GET', '/sync/menu', undefined, f.deviceHeaders);
    assert.equal(m.s, 200);
    const branch = await c.prisma.branch.findUniqueOrThrow({ where: { id: f.branchId } });
    assert.deepEqual(m.j.pin, { salt: branch.pinSalt, iterations: PIN_ITERATIONS });
    const a = m.j.users.find((u: { id: string }) => u.id === ali);
    assert.equal(a.pinKey, pinKey('4826', branch.pinSalt));
    assert.equal(a.pinHash, null);
    assert.equal(JSON.stringify(m.j).includes('pinSealed'), false);
  });

  it('نقل الموظف لفرع جديد يشتق مفتاحه هناك دون إعادة إدخال الرمز', async () => {
    const b4 = await c.prisma.branch.create({ data: { companyId: f.companyId, name: `فرع رابع ${f.tag}` } });
    const r = await call('PUT', `/admin/users/${ali}`, { name: 'علي', roleId: cashierRole, branchIds: [b4.id] }, A);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const ub = await c.prisma.userBranch.findUniqueOrThrow({ where: { userId_branchId: { userId: ali, branchId: b4.id } } });
    assert.equal(ub.pinKey, pinKey('4826', b4.pinSalt));
    assert.equal(await verifyPinAt(c.prisma, ali, b4.id, '4826'), true);
    assert.equal(await verifyPinAt(c.prisma, ali, b4.id, '4827'), false);
    assert.equal(await verifyPinAt(c.prisma, ali, f.branchId, '4826'), false, 'لم يعد في الفرع');
  });

  it('الرمز القديم (SHA-256) يبقى صالحًا ويظهر «أعد تعيين الرمز» حتى يُعاد', async () => {
    await c.prisma.user.update({ where: { id: f.ownerId }, data: { pinHash: hashPin('739164') } });
    assert.equal(await verifyPinAt(c.prisma, f.ownerId, f.branchId, '739164'), true);
    const m = await call('GET', '/sync/menu', undefined, f.deviceHeaders);
    const owner = m.j.users.find((u: { id: string }) => u.id === f.ownerId);
    assert.equal(owner.pinHash, legacyPinHash('739164'));
    assert.equal(owner.pinKey, null);
    const list = await call('GET', '/admin/users', undefined, A);
    assert.equal(list.j.find((u: { id: string }) => u.id === f.ownerId).legacyPin, true);
    // رمز قديم لموظف في الفرع يمنع تكراره أيضًا
    const clash = await user('مكرر', '739164', [f.branchId]);
    assert.equal(clash.s, 400);
  });

  it('البريد المكرر (ولو بحروف مختلفة أو بضغطتين متزامنتين) رسالة واضحة لا خطأ خادم', async () => {
    const email = `dup.${f.tag}@test.local`;
    const body = { name: 'بريد', roleId: cashierRole, email, password: 'Secret#123', branchIds: [f.branchId] };
    const [a, b] = await Promise.all([call('POST', '/admin/users', body, A), call('POST', '/admin/users', body, A)]);
    assert.deepEqual([a.s, b.s].sort(), [201, 400]);
    const upper = await call('POST', '/admin/users', { ...body, email: email.toUpperCase() }, A);
    assert.equal(upper.s, 400);
    assert.match(upper.j.message, /البريد مستخدم/);
  });
});
