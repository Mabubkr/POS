/**
 * الهيكل التنظيمي (specs/coverage-map.md، P1): المناطق (التسلسل بلا حلقات، الكود الثابت، النطاق) وشركات الامتياز
 * (التحقق، الرقم الضريبي بعد ربط الأجهزة، الفروع التابعة)، والصلاحيات والعزل بين المنشآت.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';

const NIL = '00000000-0000-4000-8000-000000000000';
type Region = { id: string; code: string; name: string; nameEn: string | null; parentId: string | null; level: string; sortOrder: number; isActive: boolean; branchCount: number };

describe('الهيكل التنظيمي', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let tag: string;

  const region = (body: Record<string, unknown>, h = O) => call('POST', '/admin/regions', body, h);
  const putRegion = (id: string, body: Record<string, unknown>, h = O) => call('PUT', `/admin/regions/${id}`, body, h);
  const regions = async (h = O) => (await call('GET', '/admin/regions', undefined, h)).j as Region[];
  const franchisee = (body: Record<string, unknown>, h = O) => call('POST', '/admin/franchisees', body, h);
  const putFr = (id: string, body: Record<string, unknown>, h = O) => call('PUT', `/admin/franchisees/${id}`, body, h);
  const mk = async (perms: string[], name: string, branchIds?: string[]) => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `${name} ${f.tag}`, permissions: perms } });
    const u = await c.prisma.user.create({
      data: { companyId: f.companyId, roleId: role.id, name, email: `${name}.${f.tag}@test.local`, passwordHash: 'x', ...(branchIds ? { dataScope: 'BRANCHES' as const } : {}) },
    });
    for (const b of branchIds ?? []) await c.prisma.userBranch.create({ data: { userId: u.id, branchId: b } });
    return bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: perms, tv: u.tokenVersion }));
  };

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    tag = f.tag.slice(-6).toUpperCase();
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('R1: المناطق: الإنشاء بالقيم الافتراضية وتنظيف النصوص والتحقق', async () => {
    const r = await region({ code: `r-${tag}`, name: '  المنطقة الوسطى  ', nameEn: '   ' });
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal(r.j.code, `R-${tag}`);
    assert.equal(r.j.name, 'المنطقة الوسطى');
    assert.equal(r.j.nameEn, null);
    assert.equal(r.j.level, 'REGION');
    assert.equal(r.j.isActive, true);
    assert.equal(r.j.sortOrder, 0);
    assert.equal(r.j.companyId, f.companyId);
    for (const bad of [
      { code: '', name: 'س' }, { code: 'مركز', name: 'س' }, { code: 'A B', name: 'س' }, { code: '-A', name: 'س' }, { code: 'X'.repeat(21), name: 'س' },
      { code: 'OK1', name: '' }, { code: 'OK2', name: 'س', level: 'COUNTRY' }, { code: 'OK3', name: 'س', parentId: 'x' }, { code: 'OK4', name: 'س', parentId: '' },
      { code: 'OK5', name: 'س', sortOrder: 1.5 }, { code: 'OK6' },
    ]) assert.equal((await region(bad)).s, 400, JSON.stringify(bad));
    const city = await region({ code: `c-${tag}`, name: 'الرياض', level: 'CITY', parentId: r.j.id, sortOrder: 2 });
    assert.equal(city.s, 201, JSON.stringify(city.j));
    assert.equal(city.j.parentId, r.j.id);
    assert.equal(city.j.level, 'CITY');
  });

  it('R2: المناطق: كود مكرر، كود ثابت، التعديل، وعزل المنشآت', async () => {
    const [root] = (await regions()).filter((x) => x.code === `R-${tag}`);
    const dup = await region({ code: `r-${tag}`, name: 'مكرر' });
    assert.equal(dup.s, 400, JSON.stringify(dup.j));
    // نفس الكود مسموح في منشأة أخرى
    assert.equal((await region({ code: `r-${tag}`, name: 'عندهم' }, bearer(other.ownerToken))).s, 201);
    const up = await putRegion(root.id, { code: `R-${tag.toLowerCase()}`, name: ' الوسطى ', nameEn: 'Central', isActive: false, sortOrder: 5 });
    assert.equal(up.s, 200, JSON.stringify(up.j));
    assert.equal(up.j.name, 'الوسطى');
    assert.equal(up.j.nameEn, 'Central');
    assert.equal(up.j.isActive, false);
    assert.equal(up.j.sortOrder, 5);
    assert.equal(up.j.code, `R-${tag}`);
    assert.equal((await putRegion(root.id, { code: 'NEWCODE', name: 'x' })).s, 400, 'الكود ثابت');
    assert.equal((await putRegion(NIL, { code: 'X', name: 'x' })).s, 404);
    assert.equal((await putRegion('bad', { code: 'X', name: 'x' })).s, 400);
    const H = bearer(other.ownerToken);
    assert.equal((await putRegion(root.id, { code: root.code, name: 'اختراق' }, H)).s, 404);
    assert.equal((await regions(H)).some((x) => x.id === root.id), false);
    await putRegion(root.id, { code: root.code, name: 'الوسطى', isActive: true });
  });

  it('R3: تسلسل المناطق: الأم من نفس المنشأة، ولا ذاتية ولا حلقات، ومسح الأم', async () => {
    const A = (await region({ code: `a-${tag}`, name: 'أ' })).j.id;
    const B = (await region({ code: `b-${tag}`, name: 'ب', parentId: A })).j.id;
    const C = (await region({ code: `cc-${tag}`, name: 'ج', parentId: B })).j.id;
    const code = (id: string) => regions().then((l) => l.find((x) => x.id === id)!.code);
    assert.equal((await putRegion(A, { code: await code(A), name: 'أ', parentId: A })).s, 400, 'ذاتية');
    assert.equal((await putRegion(A, { code: await code(A), name: 'أ', parentId: C })).s, 400, 'حلقة عبر الأحفاد');
    assert.equal((await putRegion(B, { code: await code(B), name: 'ب', parentId: C })).s, 400);
    assert.equal((await region({ code: `d-${tag}`, name: 'د', parentId: NIL })).s, 400, 'أم غير موجودة');
    const foreign = (await region({ code: `fr-${tag}`, name: 'غريبة' }, bearer(other.ownerToken))).j.id;
    assert.equal((await region({ code: `e-${tag}`, name: 'هـ', parentId: foreign })).s, 400, 'أم من منشأة أخرى');
    // نقل صحيح، ثم المسح بإرسال PUT بلا parentId
    assert.equal((await putRegion(C, { code: await code(C), name: 'ج', parentId: A })).j.parentId, A);
    assert.equal((await putRegion(C, { code: await code(C), name: 'ج' })).j.parentId, null);
  });

  it('R4: المناطق: عدد الفروع، والقائمة للمحصور تشمل منطقته وأصولها فقط ولا يكتب', async () => {
    const root = (await region({ code: `rt-${tag}`, name: 'جذر' })).j.id;
    const mid = (await region({ code: `md-${tag}`, name: 'وسط', parentId: root })).j.id;
    const leaf = (await region({ code: `lf-${tag}`, name: 'ورقة', parentId: mid })).j.id;
    const sibling = (await region({ code: `sb-${tag}`, name: 'شقيقة', parentId: root })).j.id;
    await c.prisma.branch.update({ where: { id: f.branchId }, data: { regionId: leaf } });
    await c.prisma.branch.update({ where: { id: f.branch2Id }, data: { regionId: leaf } });
    const all = await regions();
    assert.equal(all.find((x) => x.id === leaf)!.branchCount, 2);
    assert.equal(all.find((x) => x.id === sibling)!.branchCount, 0);

    const M = await mk(['reports.view'], 'مدير فرع', [f.branchId]);
    const mine = (await regions(M)).map((x) => x.id).sort();
    assert.deepEqual(mine, [leaf, mid, root].sort());
    const w = await region({ code: `no-${tag}`, name: 'ممنوع' }, await mk(['org.branches'], 'محصور يكتب', [f.branchId]));
    assert.equal(w.s, 403, JSON.stringify(w.j));
    const w2 = await putRegion(leaf, { code: `LF-${tag}`, name: 'ممنوع' }, await mk(['org.branches'], 'محصور يعدّل', [f.branchId]));
    assert.equal(w2.s, 403);
    await c.prisma.branch.updateMany({ where: { companyId: f.companyId }, data: { regionId: null } });
  });

  it('F1: شركات الامتياز: الإنشاء بالقيم الافتراضية وتنظيف النصوص', async () => {
    const r = await franchisee({ code: `fa-${tag}`, name: ' شركة الأمل ', notes: '   ', contactName: ' أحمد ', vatNumber: '300123456700003', royaltyBp: 500, marketingBp: 200, marketingThreshold: 10000 });
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal(r.j.code, `FA-${tag}`);
    assert.equal(r.j.name, 'شركة الأمل');
    assert.equal(r.j.notes, null);
    assert.equal(r.j.contactName, 'أحمد');
    assert.equal(r.j.royaltyBp, 500);
    const bare = await franchisee({ code: `fb-${tag}`, name: 'بلا تفاصيل' });
    assert.equal(bare.j.royaltyBp, 0);
    assert.equal(bare.j.marketingBp, 0);
    assert.equal(bare.j.marketingThreshold, null);
    assert.equal(bare.j.feePeriod, 'MONTHLY');
    assert.equal(bare.j.isActive, true);
    assert.equal((await franchisee({ code: `fc-${tag}`, name: 'ربع سنوي', feePeriod: 'QUARTERLY', marketingThreshold: null })).s, 201);
  });

  it('F2: شركات الامتياز: التحقق من الحقول', async () => {
    const base = { code: 'OKF', name: 'س' };
    for (const bad of [
      { vatNumber: '123456789012345' }, { vatNumber: '30012345670003' }, { vatNumber: '300123456700034' }, { vatNumber: '3001234567000a3' },
      { buildingNumber: '123' }, { buildingNumber: '12345' }, { postalCode: '1234' }, { postalCode: '123456' }, { email: 'not-an-email' },
      { royaltyBp: -1 }, { royaltyBp: 10001 }, { marketingBp: 10001 }, { royaltyBp: 1.5 }, { marketingThreshold: -1 }, { feePeriod: 'YEARLY' }, { isActive: 'yes' },
      { code: 'مدى' }, { code: '' }, { name: '' },
    ]) assert.equal((await franchisee({ ...base, ...bad })).s, 400, JSON.stringify(bad));
    const ok = await franchisee({ ...base, code: `ok-${tag}`, vatNumber: '399999999999993', buildingNumber: '1234', postalCode: '12345', email: 'a@b.sa', royaltyBp: 10000, marketingBp: 0 });
    assert.equal(ok.s, 201, JSON.stringify(ok.j));
  });

  it('F3: شركات الامتياز: كود مكرر وثابت، التعديل الجزئي، والعزل', async () => {
    const list = (await call('GET', '/admin/franchisees', undefined, O)).j as { id: string; code: string }[];
    const fa = list.find((x) => x.code === `FA-${tag}`)!;
    assert.equal((await franchisee({ code: `fa-${tag}`, name: 'مكرر' })).s, 400);
    assert.equal((await franchisee({ code: `fa-${tag}`, name: 'عندهم' }, bearer(other.ownerToken))).s, 201);
    const up = await putFr(fa.id, { code: `fa-${tag}`, name: 'شركة الأمل 2', royaltyBp: 700 });
    assert.equal(up.s, 200, JSON.stringify(up.j));
    assert.equal(up.j.royaltyBp, 700);
    assert.equal(up.j.marketingBp, 200, 'حقل لم يُرسل يبقى كما هو');
    assert.equal(up.j.vatNumber, '300123456700003');
    assert.equal((await putFr(fa.id, { code: 'OTHER', name: 'x' })).s, 400, 'الكود ثابت');
    assert.equal((await putFr(NIL, { code: 'X', name: 'x' })).s, 404);
    const H = bearer(other.ownerToken);
    assert.equal((await putFr(fa.id, { code: fa.code, name: 'اختراق' }, H)).s, 404);
    const theirs = (await call('GET', '/admin/franchisees', undefined, H)).j as { id: string }[];
    assert.equal(theirs.some((x) => x.id === fa.id), false);
  });

  it('F4: الرقم الضريبي لا يتغير بعد ربط أجهزة فروعها بالهيئة', async () => {
    const fa = ((await call('GET', '/admin/franchisees', undefined, O)).j as { id: string; code: string }[]).find((x) => x.code === `FA-${tag}`)!;
    await c.prisma.branch.update({ where: { id: f.branchId }, data: { ownership: 'FRANCHISE', franchiseeId: fa.id } });
    // قبل الربط: التغيير مسموح
    assert.equal((await putFr(fa.id, { code: fa.code, name: 'شركة الأمل 2', vatNumber: '300123456700013' })).s, 200);
    await c.prisma.device.update({ where: { id: f.deviceId }, data: { zatcaStatus: 'ACTIVE' } });
    const blocked = await putFr(fa.id, { code: fa.code, name: 'شركة الأمل 2', vatNumber: '300999999900003' });
    assert.equal(blocked.s, 400, JSON.stringify(blocked.j));
    // نفس الرقم أو عدم إرساله مقبول
    assert.equal((await putFr(fa.id, { code: fa.code, name: 'شركة الأمل 3', vatNumber: '300123456700013' })).s, 200);
    assert.equal((await putFr(fa.id, { code: fa.code, name: 'شركة الأمل 4' })).s, 200);
    await c.prisma.device.update({ where: { id: f.deviceId }, data: { zatcaStatus: 'NONE' } });
    assert.equal((await putFr(fa.id, { code: fa.code, name: 'شركة الأمل 4', vatNumber: '300999999900003' })).s, 200);
  });

  it('F5: قائمة الامتياز تُظهر فروعها، وللمحصور فروعه وشركتها فقط', async () => {
    const fa = ((await call('GET', '/admin/franchisees', undefined, O)).j as { id: string; code: string }[]).find((x) => x.code === `FA-${tag}`)!;
    const full = ((await call('GET', '/admin/franchisees', undefined, O)).j as { id: string; branches: { id: string; name: string; code: string; status: string }[] }[]).find((x) => x.id === fa.id)!;
    assert.deepEqual(full.branches.map((b) => b.id), [f.branchId]);
    assert.deepEqual(Object.keys(full.branches[0]).sort(), ['code', 'id', 'name', 'status']);
    await c.prisma.branch.update({ where: { id: f.branch2Id }, data: { ownership: 'FRANCHISE', franchiseeId: fa.id } });
    const M = await mk(['org.branches'], 'مدير الفرع الثاني', [f.branch2Id]);
    const mine = (await call('GET', '/admin/franchisees', undefined, M)).j as { id: string; branches: { id: string }[] }[];
    assert.deepEqual(mine.map((x) => x.id), [fa.id]);
    assert.deepEqual(mine[0].branches.map((b) => b.id), [f.branch2Id], 'لا يرى فرعًا خارج نطاقه');
    assert.equal((await franchisee({ code: `zz-${tag}`, name: 'ممنوع' }, M)).s, 403);
    assert.equal((await putFr(fa.id, { code: fa.code, name: 'ممنوع' }, M)).s, 403);
    await c.prisma.branch.updateMany({ where: { companyId: f.companyId }, data: { ownership: 'OWNED', franchiseeId: null } });
  });

  it('F6: الصلاحيات: المناطق للقراءة لأي مسجّل، والباقي يتطلب org.branches', async () => {
    assert.equal((await call('GET', '/admin/regions')).s, 401);
    assert.equal((await call('GET', '/admin/franchisees')).s, 401);
    const viewer = await mk(['orders.view'], 'عارض');
    assert.equal((await call('GET', '/admin/regions', undefined, viewer)).s, 200);
    assert.equal((await call('GET', '/admin/franchisees', undefined, viewer)).s, 403);
    assert.equal((await region({ code: `v-${tag}`, name: 'x' }, viewer)).s, 403);
    assert.equal((await franchisee({ code: `v-${tag}`, name: 'x' }, viewer)).s, 403);
    const admin = await mk(['org.branches'], 'مسؤول هيكل');
    assert.equal((await region({ code: `adm-${tag}`, name: 'عبر المسؤول' }, admin)).s, 201);
    assert.equal((await franchisee({ code: `adm-${tag}`, name: 'عبر المسؤول' }, admin)).s, 201);
  });

  it('F7: اسم من مسافات فقط يُرفض ولا يُحفظ فارغًا', async () => {
    const r = await region({ code: `ws-${tag}`, name: '     ' });
    assert.equal(r.s, 400, `قُبل اسم فارغ: ${JSON.stringify(r.j)}`);
    const fr = await franchisee({ code: `ws-${tag}`, name: '     ' });
    assert.equal(fr.s, 400, `قُبل اسم فارغ: ${JSON.stringify(fr.j)}`);
    assert.equal(await c.prisma.region.count({ where: { companyId: f.companyId, name: '' } }), 0);
    assert.equal(await c.prisma.franchisee.count({ where: { companyId: f.companyId, name: '' } }), 0);
  });
});
