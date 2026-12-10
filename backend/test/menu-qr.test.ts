/**
 * المنيو الإلكتروني (specs/coverage-map.md، P2): تفعيل الفرع ورمزه الثابت، الصفحة العامة (الأسعار والمقاسات والإخفاء
 * والتوقيف والخصائص)، البانرات والهوية والصور، وعزل المنشآت والصلاحيات.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';
import { forgetCompany } from '../src/auth/access';
import { forgetMenu } from '../src/menu-qr/menu-qr.controller';

const NIL = '00000000-0000-4000-8000-000000000000';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
type Menu = {
  theme: { coverUrl: string | null; color: string | null; dark: boolean };
  banners: { id: string; title: string | null; imageUrl: string }[];
  note: string | null;
  categories: { id: string; products: { id: string; name: string; price: number; takeawayPrice: number | null; sizes: { name: string; price: number }[] }[] }[];
};

describe('المنيو الإلكتروني (QR)', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let origin = '';
  let code = '';
  let parentId = '';

  const mk = async (perms: string[], name: string, branchIds?: string[]) => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `${name} ${f.tag}`, permissions: perms } });
    const u = await c.prisma.user.create({
      data: { companyId: f.companyId, roleId: role.id, name, email: `${name}.${f.tag}@test.local`, passwordHash: 'x', ...(branchIds ? { dataScope: 'BRANCHES' as const } : {}) },
    });
    for (const b of branchIds ?? []) await c.prisma.userBranch.create({ data: { userId: u.id, branchId: b } });
    return bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: perms, tv: u.tokenVersion }));
  };
  const fresh = () => { forgetMenu(); forgetCompany(); };
  const pub = async (cd = code) => { fresh(); return call('GET', `/public/menu/${cd}`); };
  const menu = async () => (await pub()).j as Menu;
  const allProducts = (m: Menu) => m.categories.flatMap((x) => x.products);
  const upload = async (path: string, h: Record<string, string>, file: { type: string; data: Buffer | string; name?: string } | null, method = 'POST') => {
    const fd = new FormData();
    if (file) fd.append('file', new Blob([file.data as BlobPart], { type: file.type }), file.name ?? 'img');
    const r = await fetch(`${c.base}${path}`, { method, headers: h, body: fd });
    return { s: r.status, j: await r.json().catch(() => ({})) };
  };
  const banner = async (h = O) => {
    const r = await upload('/admin/menu-qr/banners', h, { type: 'image/png', data: PNG, name: 'b.png' });
    assert.equal(r.s, 201, JSON.stringify(r.j));
    return r.j as { id: string; imageUrl: string };
  };

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    origin = new URL(c.base).origin;
    call = client(c.base);
    O = bearer(f.ownerToken);
    parentId = (await c.prisma.product.findUniqueOrThrow({ where: { id: f.smallId } })).parentId!;
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('M1: تفعيل الفرع: رمز ثابت لا يتغير، والإيقاف يخفي الصفحة العامة', async () => {
    assert.equal((await pub('zzzzzzzz')).s, 404);
    const on = await call('PUT', `/admin/menu-qr/branches/${f.branchId}`, { enabled: true }, O);
    assert.equal(on.s, 200, JSON.stringify(on.j));
    code = on.j.menuCode;
    assert.match(code, /^[abcdefghjkmnpqrstuvwxyz23456789]{8}$/);
    assert.equal((await pub()).s, 200);
    const off = await call('PUT', `/admin/menu-qr/branches/${f.branchId}`, { enabled: false }, O);
    assert.equal(off.j.menuCode, code, 'الرمز لا يتغير بالإيقاف');
    assert.equal((await pub()).s, 404);
    const again = await call('PUT', `/admin/menu-qr/branches/${f.branchId}`, { enabled: true }, O);
    assert.equal(again.j.menuCode, code, 'ولا بإعادة التفعيل (QR المطبوع يبقى يعمل)');
    assert.equal((await pub()).s, 200);
    for (const bad of [{}, { enabled: 'yes' }, { enabled: null }]) assert.equal((await call('PUT', `/admin/menu-qr/branches/${f.branchId}`, bad, O)).s, 400, JSON.stringify(bad));
    assert.equal((await call('PUT', `/admin/menu-qr/branches/${NIL}`, { enabled: true }, O)).s, 404);
    assert.equal((await call('PUT', '/admin/menu-qr/branches/bad', { enabled: true }, O)).s, 400);
    assert.equal((await call('PUT', `/admin/menu-qr/branches/${other.branchId}`, { enabled: true }, O)).s, 404, 'فرع منشأة أخرى');
    assert.equal((await c.prisma.branch.findUniqueOrThrow({ where: { id: other.branchId } })).menuEnabled, false);
    // الرموز فريدة بين الفروع
    const second = await call('PUT', `/admin/menu-qr/branches/${f.branch2Id}`, { enabled: true }, O);
    assert.notEqual(second.j.menuCode, code);
  });

  it('M2: رموز غير صالحة أو مجهولة: 404 بلا تسريب', async () => {
    for (const bad of ['ABC', 'x', 'a'.repeat(40), '..%2F..%2Fetc', 'UPPERCASE1', 'zzzzzzzz', `${code}x`]) {
      const r = await pub(bad);
      assert.equal(r.s, 404, bad);
      assert.ok(!JSON.stringify(r.j).includes(f.companyId));
    }
    // بلا تسجيل دخول
    assert.equal((await fetch(`${c.base}/public/menu/${code}`)).status, 200);
  });

  it('M3: الصفحة العامة: المحتوى والأسعار ولا تسريب لبيانات داخلية', async () => {
    const r = await pub();
    const m = r.j as Menu;
    const text = JSON.stringify(m);
    for (const secret of [f.companyId, f.branchId, 'costPrice', 'passwordHash', 'vatNumber']) assert.ok(!text.includes(secret), `تسريب ${secret}`);
    const item = allProducts(m).find((p) => p.id === f.productId)!;
    assert.ok(item, 'الصنف العادي ظاهر');
    assert.equal(item.price, 1150);
    // المقاسات داخل الأب لا منتجات مستقلة
    assert.ok(!allProducts(m).some((p) => p.id === f.smallId || p.id === f.largeId));
    const parent = allProducts(m).find((p) => p.id === parentId)!;
    assert.equal(parent.sizes.length, 2);
    assert.deepEqual(parent.sizes.map((s) => s.price).sort((a, b) => a - b), [1600, 2400]);
    assert.equal(parent.price, parent.sizes[0].price);
  });

  it('M4: سعر الفرع والتوفر وسعر السفري', async () => {
    await c.prisma.branchPrice.create({ data: { branchId: f.branchId, productId: f.productId, price: 1300 } });
    assert.equal(allProducts(await menu()).find((p) => p.id === f.productId)!.price, 1300, 'سعر الفرع يغلب الأساسي');
    await c.prisma.productChannelPrice.create({ data: { productId: f.productId, orderType: 'TAKEAWAY', price: 1400, providerId: null } });
    const it2 = allProducts(await menu()).find((p) => p.id === f.productId)!;
    assert.equal(it2.price, 1300);
    assert.equal(it2.takeawayPrice, 1400);
    await c.prisma.branchPrice.update({ where: { branchId_productId: { branchId: f.branchId, productId: f.productId } }, data: { isAvailable: false } });
    assert.ok(!allProducts(await menu()).some((p) => p.id === f.productId), 'غير متاح في هذا الفرع يختفي');
    // الفرع الآخر غير متأثر
    const m2 = (await pub((await c.prisma.branch.findUniqueOrThrow({ where: { id: f.branch2Id } })).menuCode!)).j as Menu;
    assert.equal(allProducts(m2).find((p) => p.id === f.productId)!.price, 1150);
    await c.prisma.branchPrice.delete({ where: { branchId_productId: { branchId: f.branchId, productId: f.productId } } });
    await c.prisma.productChannelPrice.deleteMany({ where: { productId: f.productId } });
  });

  it('M5: الإخفاء من المنيو فقط، والحساسية والشارات', async () => {
    const hide = await call('PUT', `/admin/menu-qr/products/${f.productId}`, { menuHidden: true, allergens: ['MILK', 'MILK', 'EGG'], menuTags: ['NEW', 'NEW'] }, O);
    assert.equal(hide.s, 200, JSON.stringify(hide.j));
    assert.deepEqual(hide.j.allergens.sort(), ['EGG', 'MILK']);
    assert.deepEqual(hide.j.menuTags, ['NEW']);
    assert.ok(!allProducts(await menu()).some((p) => p.id === f.productId));
    assert.equal((await c.prisma.product.findUniqueOrThrow({ where: { id: f.productId } })).isActive, true, 'لا يتأثر الكاشير');
    await call('PUT', `/admin/menu-qr/products/${f.productId}`, { menuHidden: false }, O);
    const shown = allProducts(await menu()).find((p) => p.id === f.productId) as unknown as { allergens: string[]; tags: string[] };
    assert.deepEqual(shown.allergens.sort(), ['EGG', 'MILK']);
    assert.deepEqual(shown.tags, ['NEW']);
    for (const bad of [{ allergens: ['GLUTEN', 'BOGUS'] }, { menuTags: ['FREE'] }, { allergens: 'MILK' }, { menuHidden: 'yes' }]) {
      assert.equal((await call('PUT', `/admin/menu-qr/products/${f.productId}`, bad, O)).s, 400, JSON.stringify(bad));
    }
    assert.equal((await call('PUT', `/admin/menu-qr/products/${f.productId}`, { menuHidden: true }, bearer(other.ownerToken))).s, 404);
    assert.equal((await call('PUT', `/admin/menu-qr/products/${NIL}`, { menuHidden: true }, O)).s, 404);
    // القسم المخفي بكل منتجاته
    assert.equal((await call('PUT', `/admin/menu-qr/categories/${f.categoryId}`, { menuHidden: true }, O)).s, 200);
    assert.equal((await menu()).categories.length, 0);
    assert.equal((await call('PUT', `/admin/menu-qr/categories/${f.categoryId}`, { menuHidden: false }, O)).s, 200);
    assert.ok((await menu()).categories.length > 0);
    assert.equal((await call('PUT', `/admin/menu-qr/categories/${f.categoryId}`, { menuHidden: true }, bearer(other.ownerToken))).s, 404);
    assert.equal((await call('PUT', `/admin/menu-qr/categories/${f.categoryId}`, {}, O)).s, 400);
  });

  it('M6: إيقاف المنشأة أو سحب الخاصية أو تعطيل الفرع يخفي المنيو فورًا', async () => {
    await c.prisma.company.update({ where: { id: f.companyId }, data: { status: 'SUSPENDED' } });
    assert.equal((await pub()).s, 404, 'منشأة موقوفة');
    await c.prisma.company.update({ where: { id: f.companyId }, data: { status: 'ACTIVE' } });
    assert.equal((await pub()).s, 200);
    await c.prisma.companyFeature.create({ data: { companyId: f.companyId, feature: 'qrmenu', mode: 'REMOVE', createdByName: 'test' } });
    assert.equal((await pub()).s, 404, 'الخاصية مسحوبة');
    assert.equal((await call('GET', '/admin/menu-qr', undefined, O)).s, 403, 'ولا تصل اللوحة إليها');
    await c.prisma.companyFeature.deleteMany({ where: { companyId: f.companyId } });
    fresh();
    assert.equal((await call('GET', '/admin/menu-qr', undefined, O)).s, 200);
    await c.prisma.branch.update({ where: { id: f.branchId }, data: { isActive: false } });
    assert.equal((await pub()).s, 404, 'فرع معطل');
    await c.prisma.branch.update({ where: { id: f.branchId }, data: { isActive: true } });
    assert.equal((await pub()).s, 200);
  });

  it('M7: الهوية: اللون والنمط والملاحظة والغلاف', async () => {
    for (const bad of ['red', '#12345', '#GGGGGG', '123456', '#1234567']) assert.equal((await call('PUT', '/admin/menu-qr/theme', { color: bad }, O)).s, 400, bad);
    assert.equal((await call('PUT', '/admin/menu-qr/theme', { dark: 'yes' }, O)).s, 400);
    assert.equal((await call('PUT', '/admin/menu-qr/theme', { note: 'x'.repeat(301) }, O)).s, 400);
    assert.equal((await call('PUT', '/admin/menu-qr/theme', { color: '#A1B2C3', dark: true, note: '  الأسعار شاملة الضريبة  ' }, O)).s, 200);
    let m = await menu();
    assert.equal(m.theme.color, '#A1B2C3');
    assert.equal(m.theme.dark, true);
    assert.equal(m.note, 'الأسعار شاملة الضريبة');
    assert.equal((await call('PUT', '/admin/menu-qr/theme', { color: null, dark: false, note: '   ' }, O)).s, 200);
    m = await menu();
    assert.equal(m.theme.color, null);
    assert.equal(m.note, null);
    assert.equal((await call('PUT', '/admin/menu-qr/settings', { menuNote: 'x'.repeat(301) }, O)).s, 400);
    assert.equal((await call('PUT', '/admin/menu-qr/settings', { menuNote: ' ملاحظة ' }, O)).s, 200);
    assert.equal((await menu()).note, 'ملاحظة');
    // الغلاف: صيغ وحجم واستبدال
    assert.equal((await upload('/admin/menu-qr/cover', O, null)).s, 400);
    assert.equal((await upload('/admin/menu-qr/cover', O, { type: 'image/svg+xml', data: '<svg onload="1"/>' })).s, 400);
    assert.equal((await upload('/admin/menu-qr/cover', O, { type: 'text/html', data: '<b>x</b>' })).s, 400);
    assert.equal((await upload('/admin/menu-qr/cover', O, { type: 'image/png', data: Buffer.alloc(4 * 1024 * 1024 + 10, 1) })).s, 413);
    const c1 = await upload('/admin/menu-qr/cover', O, { type: 'image/png', data: PNG });
    assert.equal(c1.s, 201, JSON.stringify(c1.j));
    assert.equal((await fetch(origin + c1.j.coverUrl)).status, 200);
    const c2 = await upload('/admin/menu-qr/cover', O, { type: 'image/webp', data: PNG });
    assert.equal(c2.s, 201);
    assert.equal((await fetch(origin + c1.j.coverUrl)).status, 404, 'الغلاف القديم يُحذف');
    assert.equal((await menu()).theme.coverUrl, c2.j.coverUrl);
    assert.equal((await call('DELETE', '/admin/menu-qr/cover', undefined, O)).s, 200);
    assert.equal((await menu()).theme.coverUrl, null);
    assert.equal((await call('DELETE', '/admin/menu-qr/cover', undefined, O)).s, 200, 'مرتين');
  });

  it('M8: البانرات: التحقق والنافذة الزمنية والفروع والترتيب والعزل', async () => {
    assert.equal((await upload('/admin/menu-qr/banners', O, null)).s, 400);
    assert.equal((await upload('/admin/menu-qr/banners', O, { type: 'image/gif', data: PNG })).s, 400);
    const b = await banner();
    const put = (id: string, body: Record<string, unknown>, h = O) => call('PUT', `/admin/menu-qr/banners/${id}`, body, h);
    const ok = await put(b.id, { title: '  عرض الصيف  ', subtitle: '', linkType: 'PRODUCT', linkId: f.productId });
    assert.equal(ok.s, 200, JSON.stringify(ok.j));
    assert.equal(ok.j.title, 'عرض الصيف');
    assert.equal(ok.j.subtitle, null);
    assert.ok((await menu()).banners.some((x) => x.id === b.id), 'بانر نشط لكل الفروع');
    for (const bad of [
      { title: 'x'.repeat(81) }, { linkType: 'OTHER' }, { linkType: 'PRODUCT', linkId: 'nope' }, { startsAt: 'غير تاريخ' },
      { startsAt: '2030-01-02', endsAt: '2030-01-01' }, { startsAt: '2030-01-01', endsAt: '2030-01-01' }, { branchIds: ['x'] }, { isActive: 'yes' },
    ]) assert.equal((await put(b.id, bad)).s, 400, JSON.stringify(bad));
    assert.equal((await put(b.id, { linkType: 'PRODUCT', linkId: other.productId })).s, 400, 'رابط لمنتج منشأة أخرى');
    assert.equal((await put(b.id, { linkType: 'CATEGORY', linkId: other.categoryId })).s, 400);
    assert.equal((await put(b.id, { branchIds: [other.branchId] })).s, 400, 'فرع منشأة أخرى');
    // نافذة زمنية
    await put(b.id, { startsAt: new Date(Date.now() + 86_400_000).toISOString() });
    assert.ok(!(await menu()).banners.some((x) => x.id === b.id), 'لم يبدأ بعد');
    await put(b.id, { startsAt: new Date(Date.now() - 2 * 86_400_000).toISOString(), endsAt: new Date(Date.now() - 86_400_000).toISOString() });
    assert.ok(!(await menu()).banners.some((x) => x.id === b.id), 'انتهى');
    await put(b.id, { startsAt: null, endsAt: null });
    assert.ok((await menu()).banners.some((x) => x.id === b.id));
    // فروع محددة
    await put(b.id, { branchIds: [f.branch2Id] });
    assert.ok(!(await menu()).banners.some((x) => x.id === b.id), 'للفرع الثاني فقط');
    await put(b.id, { branchIds: [] });
    assert.ok((await menu()).banners.some((x) => x.id === b.id));
    await put(b.id, { isActive: false });
    assert.ok(!(await menu()).banners.some((x) => x.id === b.id), 'معطل');
    await put(b.id, { isActive: true });
    // ترتيب
    const b2 = await banner();
    assert.equal((await call('PUT', '/admin/menu-qr/banners/order', { ids: [b2.id, b.id] }, O)).s, 200);
    assert.deepEqual((await menu()).banners.map((x) => x.id).slice(0, 2), [b2.id, b.id]);
    assert.equal((await call('PUT', '/admin/menu-qr/banners/order', { ids: ['x'] }, O)).s, 400);
    // عزل
    const H = bearer(other.ownerToken);
    assert.equal((await put(b.id, { title: 'اختراق' }, H)).s, 404);
    assert.equal((await call('DELETE', `/admin/menu-qr/banners/${b.id}`, undefined, H)).s, 404);
    assert.equal((await upload(`/admin/menu-qr/banners/${b.id}/image`, H, { type: 'image/png', data: PNG })).s, 404);
    await call('PUT', '/admin/menu-qr/banners/order', { ids: [b.id, b2.id] }, H);
    assert.deepEqual((await menu()).banners.map((x) => x.id).slice(0, 2), [b2.id, b.id], 'ترتيب منشأة أخرى لا يؤثر');
    // استبدال الصورة وحذف
    const img = await upload(`/admin/menu-qr/banners/${b.id}/image`, O, { type: 'image/jpeg', data: PNG });
    assert.equal(img.s, 201, JSON.stringify(img.j));
    assert.equal((await fetch(origin + b.imageUrl)).status, 404, 'الصورة القديمة تُحذف');
    assert.equal((await call('DELETE', `/admin/menu-qr/banners/${b.id}`, undefined, O)).s, 200);
    assert.equal((await fetch(origin + img.j.imageUrl)).status, 404);
    assert.equal((await call('DELETE', `/admin/menu-qr/banners/${b.id}`, undefined, O)).s, 404);
    await call('DELETE', `/admin/menu-qr/banners/${b2.id}`, undefined, O);
  });

  it('M9: صور الأقسام: الصيغ والاستبدال والحذف والعزل', async () => {
    const path = `/admin/menu-qr/categories/${f.categoryId}/image`;
    assert.equal((await upload(path, O, null)).s, 400);
    assert.equal((await upload(path, O, { type: 'application/pdf', data: 'x' })).s, 400);
    assert.equal((await upload(path, bearer(other.ownerToken), { type: 'image/png', data: PNG })).s, 404);
    assert.equal((await upload(`/admin/menu-qr/categories/${NIL}/image`, O, { type: 'image/png', data: PNG })).s, 404);
    const a = await upload(path, O, { type: 'image/png', data: PNG });
    assert.equal(a.s, 201, JSON.stringify(a.j));
    const b = await upload(path, O, { type: 'image/png', data: PNG });
    assert.equal((await fetch(origin + a.j.menuImageUrl)).status, 404);
    assert.equal((await fetch(origin + b.j.menuImageUrl)).status, 200);
    assert.equal((await menu()).categories[0] && (await pub()).j.categories.find((x: { id: string }) => x.id === f.categoryId).imageUrl, b.j.menuImageUrl);
    assert.equal((await call('DELETE', path, undefined, bearer(other.ownerToken))).s, 404);
    assert.equal((await call('DELETE', path, undefined, O)).s, 200);
    assert.equal((await fetch(origin + b.j.menuImageUrl)).status, 404);
  });

  it('M10: إضافات الصنف تظهر فقط إن كان فيها خيارات فعّالة', async () => {
    const g = await c.prisma.modifierGroup.create({
      data: {
        companyId: f.companyId, name: 'إضافات', minSelect: 1, maxSelect: 2,
        modifiers: { create: [{ name: 'شوت', price: 500 }, { name: 'موقوف', price: 100, isActive: false }] },
      },
    });
    await c.prisma.productModifierGroup.create({ data: { productId: f.productId, groupId: g.id } });
    const p = allProducts(await menu()).find((x) => x.id === f.productId) as unknown as { options: { required: boolean; max: number; choices: { name: string }[] }[] };
    assert.equal(p.options.length, 1);
    assert.equal(p.options[0].required, true);
    assert.deepEqual(p.options[0].choices.map((x) => x.name), ['شوت'], 'الخيار الموقوف لا يظهر');
    await c.prisma.modifier.updateMany({ where: { groupId: g.id }, data: { isActive: false } });
    const p2 = allProducts(await menu()).find((x) => x.id === f.productId) as unknown as { options: unknown[] };
    assert.equal(p2.options.length, 0, 'مجموعة بلا خيارات فعّالة لا تظهر');
  });

  it('M11: لوحة التحكم: القائمة والصلاحيات ونطاق الفروع', async () => {
    const list = await call('GET', '/admin/menu-qr', undefined, O);
    assert.equal(list.s, 200);
    assert.equal(list.j.branches.length, 2);
    assert.ok(list.j.products.total >= 3);
    const design = await call('GET', '/admin/menu-qr/design', undefined, O);
    assert.equal(design.s, 200);
    assert.ok(Array.isArray(design.j.catalog.allergens));
    for (const [m, p, b] of [['GET', '/admin/menu-qr', undefined], ['GET', '/admin/menu-qr/design', undefined], ['PUT', '/admin/menu-qr/theme', { dark: true }]] as const) {
      assert.equal((await call(m, p, b, await mk(['orders.create'], `c${p.length}${m}`))).s, 403, `${m} ${p}`);
      assert.equal((await call(m, p, b, {})).s, 401);
    }
    // مدير فرع واحد يرى فرعه فقط في القائمة ولا يفعّل فرعًا آخر
    const scoped = await mk(['menu.products', 'org.branches'], 'scoped', [f.branchId]);
    const sl = await call('GET', '/admin/menu-qr', undefined, scoped);
    assert.deepEqual(sl.j.branches.map((b: { id: string }) => b.id), [f.branchId]);
    const foreign = await call('PUT', `/admin/menu-qr/branches/${f.branch2Id}`, { enabled: false }, scoped);
    assert.ok([403, 404].includes(foreign.s), `تفعيل/إيقاف فرع خارج النطاق: ${foreign.s}`);
    assert.equal((await c.prisma.branch.findUniqueOrThrow({ where: { id: f.branch2Id } })).menuEnabled, true);
  });
});
