/**
 * ما يُسجَّل في سجل التدقيق عند التعديل (المُعترِض + registry): ما تغيّر بالضبط، إخفاء الأسرار، عدم تسجيل
 * الفاشل أو بلا تغيير، نسب تعديلات الدعم الفني لعضو الفريق، وحالات إساءة الاستخدام على رموز الدعم والمنح المتوازي.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';
import { diff, matchRoute, SECRET } from '../src/audit/audit.registry';

describe('سجل التدقيق: الفروق وإخفاء الأسرار (دوال خالصة)', () => {
  it('D1: لا فروق = لا شيء، والقوائم تُسجَّل بالمضاف والمحذوف', () => {
    assert.deepEqual(diff({ a: 1 }, { a: 1 }), []);
    assert.deepEqual(diff({ permissions: ['x', 'y'] }, { permissions: ['y', 'z'] }), [{ f: 'permissions', from: ['x'], to: ['z'] }]);
    assert.deepEqual(diff(null, { name: 'جديد' }), [{ f: 'name', from: null, to: 'جديد' }]);
    assert.deepEqual(diff({ name: 'قديم' }, null), [{ f: 'name', from: 'قديم', to: null }]);
  });

  it('D2: الحقول السرية تُذكر دون قيمها', () => {
    const d = diff({ passwordHash: 'abc', pinHash: null, apiKey: 'k1' }, { passwordHash: 'def', pinHash: 'p', apiKey: 'k2' });
    assert.deepEqual(d, [
      { f: 'passwordHash', from: '•••', to: '•••' },
      { f: 'pinHash', from: null, to: '•••' },
      { f: 'apiKey', from: '•••', to: '•••' },
    ]);
    assert.equal(JSON.stringify(d).includes('abc'), false);
  });

  it('D3: كل أسماء الحقول السرية في المخطط يلتقطها SECRET (PIN المختوم والتحقق الثنائي ورموز الاسترداد)', () => {
    for (const f of ['passwordHash', 'pinHash', 'pinSealed', 'totpSecret', 'totpPending', 'totpRecovery', 'apiTokenHash', 'privateKey', 'certificate', 'csr']) {
      assert.equal(SECRET.test(f), true, `${f} يجب أن يُخفى في السجل`);
    }
    // أسماء عادية لا تُخفى فيُفقد المعنى
    for (const f of ['name', 'email', 'permissions', 'shipping', 'isActive']) assert.equal(SECRET.test(f), false, f);
  });

  it('D4: مطابقة المسار: المعاملات، والطريقة، والمسارات غير المعروفة', () => {
    assert.equal(matchRoute('PUT', '/admin/tenders/abc')?.route.action, 'tender.update');
    assert.equal(matchRoute('PUT', '/admin/tenders/abc')?.params.id, 'abc');
    assert.equal(matchRoute('GET', '/admin/tenders/abc'), null, 'القراءة لا تُسجَّل');
    assert.equal(matchRoute('PUT', '/admin/tenders'), null);
    assert.equal(matchRoute('PUT', '/admin/tenders/abc/extra'), null);
    assert.equal(matchRoute('POST', '/admin/unknown-route'), null);
    assert.equal(matchRoute('POST', '/admin/business-days/shifts/s1/recount')?.params.shiftId, 's1');
  });
});

describe('سجل التدقيق: التعديلات الفعلية', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let supportH: Record<string, string>;
  const adminIds: string[] = [];
  let supportAdminId = '';

  type A = { id: string; action: string; entityId: string | null; entityName: string | null; userId: string | null; userName: string | null; changes: { f: string; from: unknown; to: unknown }[] | null; meta: any };
  const rows = async (q: string, h = O) => (await call('GET', `/admin/audit?${q}`, undefined, h)).j.rows as A[];
  /** التسجيل يتم بعد الرد (غير متزامن): ننتظر ظهور العدد المطلوب */
  async function waitRows(q: string, n: number, h = O): Promise<A[]> {
    for (let i = 0; i < 40; i++) {
      const r = await rows(q, h);
      if (r.length >= n) return r;
      await new Promise((ok) => setTimeout(ok, 100));
    }
    return rows(q, h);
  }
  const quiet = () => new Promise((ok) => setTimeout(ok, 600));
  const tender = (code: string, extra: Record<string, unknown> = {}) => ({ code, name: `دفع ${code}`, kind: 'OTHER', ...extra });

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    const a = await c.prisma.platformAdmin.create({ data: { name: 'سارة الدعم', email: `trail.${f.tag}@platform.local`, passwordHash: 'x', role: 'SUPPORT' } });
    adminIds.push(a.id);
    supportAdminId = a.id;
    supportH = bearer(signJwt({ sub: a.id, companyId: '', permissions: [], scope: 'platform', tv: a.tokenVersion }));
  });
  after(async () => {
    await c.prisma.platformAdmin.deleteMany({ where: { id: { in: adminIds } } });
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('T1: تعديل ناجح يُسجَّل بالفرق (من/إلى) والمنفّذ واسم الكيان', async () => {
    const created = await call('POST', '/admin/tenders', tender('TR1'), O);
    assert.equal(created.s, 201, JSON.stringify(created.j));
    const id = created.j.id;
    assert.equal((await call('PUT', `/admin/tenders/${id}`, { code: 'TR1', name: 'اسم جديد', kind: 'OTHER' }, O)).s, 200);
    const r = await waitRows(`entityId=${id}&action=tender.update`, 1);
    assert.equal(r.length, 1);
    assert.equal(r[0].userId, f.ownerId);
    assert.equal(r[0].entityName, 'اسم جديد');
    const ch = r[0].changes!.find((x) => x.f === 'name')!;
    assert.deepEqual([ch.from, ch.to], ['دفع TR1', 'اسم جديد']);
    assert.equal(r[0].changes!.length, 1, 'حقل واحد تغيّر فقط');
    assert.equal((await waitRows(`entityId=${id}&action=tender.create`, 1)).length, 1);
  });

  it('T2: حفظ دون تغيير فعلي لا يُسجَّل', async () => {
    const t = (await call('POST', '/admin/tenders', tender('TR2'), O)).j;
    assert.equal((await call('PUT', `/admin/tenders/${t.id}`, { code: 'TR2', name: t.name, kind: 'OTHER' }, O)).s, 200); // بلا تغيير
    assert.equal((await call('PUT', `/admin/tenders/${t.id}`, { code: 'TR2', name: 'تغيير حقيقي', kind: 'OTHER' }, O)).s, 200);
    const r = await waitRows(`entityId=${t.id}&action=tender.update`, 1);
    await quiet();
    assert.equal((await rows(`entityId=${t.id}&action=tender.update`)).length, 1, 'تعديل واحد فقط في السجل');
    assert.equal(r.length, 1);
  });

  it('T3: الطلب الفاشل (تحقق أو صلاحية أو بلا دخول) لا يُسجَّل', async () => {
    assert.equal((await call('POST', '/admin/tenders', { code: 'x', name: '', kind: 'BAD' }, O)).s, 400);
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `قراءة ${f.tag}`, permissions: ['reports.view'] } });
    const u = await c.prisma.user.create({ data: { companyId: f.companyId, roleId: role.id, name: 'قارئ', email: `rd.${f.tag}@test.local`, passwordHash: 'x' } });
    const H = bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: ['reports.view'], tv: u.tokenVersion }));
    assert.equal((await call('POST', '/admin/tenders', tender('NOPE'), H)).s, 403);
    assert.equal((await call('POST', '/admin/tenders', tender('NOPE2'))).s, 401);
    // طلب ناجح بعدهم يضمن أن المعالجة غير المتزامنة انتهت
    const ok = (await call('POST', '/admin/tenders', tender('OKAY'), O)).j;
    await waitRows(`entityId=${ok.id}&action=tender.create`, 1);
    const all = await rows('action=tender.create');
    assert.deepEqual(all.map((x) => x.entityName).filter((n) => n === '' || /NOPE/.test(n ?? '')), []);
    assert.equal(all.some((x) => x.entityId === ok.id), true);
  });

  it('T4: تغيير الدور يُسجَّل بالصلاحيات المضافة والمحذوفة', async () => {
    const r = (await call('POST', '/admin/roles', { name: `دور ${f.tag}`, permissions: ['menu.products'] }, O)).j;
    assert.equal((await call('PUT', `/admin/roles/${r.id}`, { name: `دور ${f.tag}`, permissions: ['reports.view'] }, O)).s, 200);
    const a = await waitRows(`entityId=${r.id}&action=role.update`, 1);
    const p = a[0].changes!.find((x) => x.f === 'permissions')!;
    assert.deepEqual(p.from, ['menu.products']);
    assert.deepEqual(p.to, ['reports.view']);
  });

  it('T5: تغيير كلمة المرور وPIN يُسجَّل دون قيمة ولا نص مشفّر', async () => {
    const created = await call('POST', '/admin/users', { name: 'موظف سري', roleId: f.ownerRoleId, email: `sec.${f.tag}@test.local`, password: 'Start#1234', pin: '482193', branchIds: [f.branchId] }, O);
    assert.equal(created.s, 201, JSON.stringify(created.j));
    const id = created.j.id;
    const before = await c.prisma.user.findUniqueOrThrow({ where: { id } });
    const upd = await call('PUT', `/admin/users/${id}`, { name: 'موظف سري', roleId: f.ownerRoleId, email: `sec.${f.tag}@test.local`, password: 'Changed#5678', pin: '739028', branchIds: [f.branchId] }, O);
    assert.equal(upd.s, 200, JSON.stringify(upd.j));
    const after = await c.prisma.user.findUniqueOrThrow({ where: { id } });
    const a = await waitRows(`entityId=${id}&action=user.update`, 1);
    assert.equal(a.length, 1);
    const raw = JSON.stringify(a[0].changes) + JSON.stringify(a[0].meta);
    for (const secret of [before.passwordHash, after.passwordHash, before.pinHash, after.pinHash, before.pinSealed, after.pinSealed, 'Changed#5678', 'Start#1234', '739028', '482193']) {
      if (secret) assert.equal(raw.includes(secret), false, `سرّ ظاهر في السجل: ${String(secret).slice(0, 8)}…`);
    }
    const pw = a[0].changes!.find((x) => x.f === 'passwordHash')!;
    assert.deepEqual([pw.from, pw.to], ['•••', '•••'], 'تغيّر كلمة المرور يظهر دون قيمتها');
  });

  it('T6: سجل التدقيق للقراءة فقط: لا إضافة ولا تعديل ولا حذف عبر الواجهة', async () => {
    const a = (await rows('action=tender.create'))[0];
    assert.equal((await call('POST', '/admin/audit', { action: 'fake', label: 'x' }, O)).s, 404);
    assert.equal((await call('PUT', `/admin/audit/${a.id}`, { label: 'عُدّل' }, O)).s, 404);
    assert.equal((await call('DELETE', `/admin/audit/${a.id}`, undefined, O)).s, 404);
    assert.equal(await c.prisma.auditLog.count({ where: { id: a.id } }), 1);
  });

  it('T7: فلتر userId بقيمة غير UUID يرجع 400 لا 500', async () => {
    assert.equal((await call('GET', '/admin/audit?userId=garbage', undefined, O)).s, 400);
  });

  it('T8: تعديل الدعم الفني (إذن تعديل) يُنسب لعضو الفريق ويحمل معرّف الإذن', async () => {
    const g = (await call('POST', '/admin/support-access', { hours: 4, mode: 'EDIT' }, O)).j;
    const s = await call('POST', `/platform/companies/${f.companyId}/support-session`, undefined, supportH);
    assert.equal(s.s, 200, JSON.stringify(s.j));
    const S = bearer(s.j.token);
    const t = await call('POST', '/admin/tenders', tender('SUPE'), S);
    assert.equal(t.s, 201, JSON.stringify(t.j));
    const a = await waitRows(`entityId=${t.j.id}&action=tender.create`, 1);
    assert.equal(a.length, 1);
    assert.equal(a[0].userName, 'سارة الدعم (الدعم الفني)');
    assert.equal(a[0].meta.supportGrantId, g.id);
    const sys = await c.prisma.user.findFirstOrThrow({ where: { companyId: f.companyId, isSystem: true } });
    assert.equal(a[0].userId, sys.id, 'تُنسب للمستخدم الداخلي للدعم لا لأي موظف');
  });

  it('T9: عند عدم وجود دور بصلاحية كاملة يُنشأ دور «الدعم الفني» مرة واحدة ويُعاد استخدامه', async () => {
    const co = await c.prisma.company.create({ data: { name: `بلا دور كامل ${f.tag}`, vatNumber: '300000000000003' } });
    const fx = { companyId: co.id } as Fixture;
    try {
      const role = await c.prisma.role.create({ data: { companyId: co.id, name: 'محدود', permissions: ['menu.products'] } });
      const u = await c.prisma.user.create({ data: { companyId: co.id, roleId: role.id, name: 'مدير', email: `lim.${f.tag}@test.local`, passwordHash: 'x' } });
      await c.prisma.supportAccess.create({ data: { companyId: co.id, mode: 'READ', grantedById: u.id, grantedByName: 'مدير', expiresAt: new Date(Date.now() + 3600_000) } });
      const url = `/platform/companies/${co.id}/support-session`;
      assert.equal((await call('POST', url, undefined, supportH)).s, 200);
      assert.equal((await call('POST', url, undefined, supportH)).s, 200);
      const roles = await c.prisma.role.findMany({ where: { companyId: co.id, name: 'الدعم الفني' } });
      assert.equal(roles.length, 1);
      assert.deepEqual(roles[0].permissions, ['*']);
      const sys = await c.prisma.user.findMany({ where: { companyId: co.id, isSystem: true } });
      assert.equal(sys.length, 1);
      assert.equal(sys[0].roleId, roles[0].id);
    } finally {
      await cleanup(c.prisma, fx);
    }
  });

  it('T10: رموز الدعم والمنصة المنتهية أو المزوّرة أو المستخدمة في غير موضعها مرفوضة', async () => {
    const g = (await call('POST', '/admin/support-access', { hours: 4, mode: 'EDIT' }, O)).j;
    const claims = { sub: f.ownerId, companyId: f.companyId, permissions: ['*'], scope: 'support' as const, sg: g.id, sa: supportAdminId, sn: 'x' };
    const good = signJwt(claims);
    assert.equal((await call('GET', '/admin/tenders', undefined, bearer(good))).s, 200);
    // منتهي
    assert.equal((await call('GET', '/admin/tenders', undefined, bearer(signJwt(claims, -1)))).s, 401);
    // توقيع معدَّل
    const [h, p, s] = good.split('.');
    assert.equal((await call('GET', '/admin/tenders', undefined, bearer(`${h}.${p}.${s.slice(0, -2)}AA`))).s, 401);
    // حمولة معدَّلة (منشأة أخرى) بالتوقيع القديم
    const forgedPayload = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url').toString()), companyId: other.companyId })).toString('base64url');
    assert.equal((await call('GET', '/admin/tenders', undefined, bearer(`${h}.${forgedPayload}.${s}`))).s, 401);
    // رمز دعم لا يصلح لواجهة المنصة، ورمز المنصة لا يصلح للوحة المنشأة
    assert.equal((await call('POST', `/platform/companies/${f.companyId}/support-session`, undefined, bearer(good))).s, 401);
    assert.equal((await call('GET', '/admin/tenders', undefined, supportH)).s, 401);
    // رمز دعم بلا إذن (sg) أو بإذن غير موجود
    assert.equal((await call('GET', '/admin/tenders', undefined, bearer(signJwt({ ...claims, sg: undefined })))).s, 401);
    assert.equal((await call('GET', '/admin/tenders', undefined, bearer(signJwt({ ...claims, sg: '00000000-0000-4000-8000-000000000000' })))).s, 401);
  });

  it('T11: منحان متوازيان لا يتركان إذنين ساريين', async () => {
    const co = (await Promise.all([
      call('POST', '/admin/support-access', { hours: 1, mode: 'READ' }, O),
      call('POST', '/admin/support-access', { hours: 24, mode: 'EDIT' }, O),
      call('POST', '/admin/support-access', { hours: 4, mode: 'READ' }, O),
    ])).map((r) => r.s);
    assert.deepEqual(co, [201, 201, 201]);
    const active = await c.prisma.supportAccess.count({ where: { companyId: f.companyId, revokedAt: null, expiresAt: { gt: new Date() } } });
    assert.equal(active, 1, `الأذونات السارية: ${active}`);
  });
});
