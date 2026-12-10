/**
 * الاستيراد من Excel (specs/coverage-map.md، P2): الفروع والتصنيفات والإضافات والموردون، مع مصفوفة صلاحيات كل المسارات.
 * المبدأ: الاستيراد لا يغيّر ما لم يُذكر في الملف (عمود ناقص ≠ قيمة صفر)، ولا يتجاوز حدود الباقة ونطاق المستخدم.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';

type Result = { created: number; updated: number; errors: { row: number; status: string; message?: string }[] };

describe('الاستيراد: الفروع والتصنيفات والإضافات والموردون', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let tag: string;

  const mk = async (perms: string[], name: string, branchIds?: string[]) => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `${name} ${f.tag}`, permissions: perms } });
    const u = await c.prisma.user.create({
      data: { companyId: f.companyId, roleId: role.id, name, email: `${name}.${f.tag}@test.local`, passwordHash: 'x', ...(branchIds ? { dataScope: 'BRANCHES' as const } : {}) },
    });
    for (const b of branchIds ?? []) await c.prisma.userBranch.create({ data: { userId: u.id, branchId: b } });
    return bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: perms, tv: u.tokenVersion }));
  };
  const imp = async (kind: string, rows: unknown, h = O) => {
    const r = await call('POST', `/admin/import/${kind}`, { rows }, h);
    return { s: r.s, j: r.j as Result };
  };

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    tag = f.tag;
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('I1: الصلاحيات: كل مسار يحتاج صلاحيته وصلاحية الاستيراد معًا', async () => {
    const routes: [string, string][] = [
      ['sales', 'import.data'], ['branches', 'org.branches'], ['categories', 'menu.categories'], ['modifiers', 'menu.modifiers'],
      ['products', 'menu.products'], ['inventoryItems', 'inventory.items'], ['recipes', 'recipes.manage'], ['parLevels', 'supply.settings'],
      ['suppliers', 'inventory.suppliers'], ['roles', 'org.users'], ['users', 'org.users'],
    ];
    for (const [kind, perm] of routes) {
      const both = await mk([perm, 'import.data'], `both-${kind}`);
      const onlyPerm = await mk(perm === 'import.data' ? ['orders.create'] : [perm], `perm-${kind}`);
      const onlyImport = await mk(['import.data'], `imp-${kind}`);
      assert.ok([200, 201].includes((await imp(kind, [], both)).s), `${kind}: الاثنان معًا`);
      assert.equal((await imp(kind, [], onlyPerm)).s, 403, `${kind}: بلا صلاحية الاستيراد`);
      if (perm !== 'import.data') assert.equal((await imp(kind, [], onlyImport)).s, 403, `${kind}: بلا صلاحية المسار`);
      assert.equal((await imp(kind, [], {})).s, 401, `${kind}: بلا دخول`);
    }
  });

  it('I2: شكل الطلب: الصفوف مصفوفة كائنات وبحد أقصى 5000', async () => {
    for (const bad of [undefined, null, 'x', {}, [1], ['a'], [null], 7]) {
      assert.equal((await imp('categories', bad)).s, 400, JSON.stringify(bad));
    }
    assert.equal((await call('POST', '/admin/import/categories', {}, O)).s, 400);
    assert.equal((await imp('categories', Array.from({ length: 5001 }, () => ({ name: 'x' })))).s, 400);
    const empty = await imp('categories', []);
    assert.deepEqual(empty.j, { created: 0, updated: 0, errors: [] });
  });

  it('I3: الفروع: إنشاء وتحديث وأرقام الأسطر وتحقق الحقول', async () => {
    const r = await imp('branches', [
      { name: `فرع ${tag} أ`, city: 'الرياض', buildingNumber: '1234', postalCode: '12345' },
      { name: '' },
      { name: `فرع ${tag} ب`, buildingNumber: '12' },
      { name: `فرع ${tag} ج`, postalCode: 'abcde' },
      { name: `فرع ${tag} د`, isActive: 'ربما' },
      { name: `فرع ${tag} أ`, city: 'جدة' }, // نفس الاسم في الملف: تحديث
      { name: `  فرع ${tag} هـ  `, isActive: 'لا' },
    ]);
        assert.equal(r.j.created, 2, JSON.stringify(r.j));
    assert.equal(r.j.updated, 1);
    assert.deepEqual(r.j.errors.map((e) => e.row), [3, 4, 5, 6], 'رقم السطر في Excel = الفهرس + 2');
    const a = await c.prisma.branch.findFirstOrThrow({ where: { companyId: f.companyId, name: `فرع ${tag} أ` } });
    assert.equal(a.city, 'جدة');
    const e = await c.prisma.branch.findFirstOrThrow({ where: { companyId: f.companyId, name: `فرع ${tag} هـ` } });
    assert.equal(e.isActive, false);
    // الفروع المستوردة ليست في منشأة أخرى
    assert.equal(await c.prisma.branch.count({ where: { companyId: other.companyId, name: { contains: tag } } }), 0);
  });

  it('I4: الفروع: ملف بلا عمود التفعيل لا يعيد تشغيل فرع مغلق', async () => {
    await c.prisma.branch.updateMany({ where: { companyId: f.companyId, name: `فرع ${tag} أ` }, data: { isActive: false, status: 'CLOSED' } });
    const r = await imp('branches', [{ name: `فرع ${tag} أ`, street: 'شارع جديد' }]);
    assert.equal(r.j.updated, 1, JSON.stringify(r.j));
    const a = await c.prisma.branch.findFirstOrThrow({ where: { companyId: f.companyId, name: `فرع ${tag} أ` } });
    assert.equal(a.street, 'شارع جديد');
    assert.equal(a.isActive, false, 'الفرع المغلق يبقى مغلقًا');
    assert.equal(a.status, 'CLOSED');
  });

  it('I5: الفروع: حد الباقة والنطاق والتاريخ المالي', async () => {
    const active = await c.prisma.branch.count({ where: { companyId: f.companyId, isActive: true } });
    await c.prisma.company.update({ where: { id: f.companyId }, data: { maxBranches: active } });
    const over = await imp('branches', [{ name: `فرع ${tag} فوق الحد` }]);
    assert.equal(over.j.created, 0, `الاستيراد لا يتجاوز حد فروع الباقة: ${JSON.stringify(over.j)}`);
    assert.equal(over.j.errors.length, 1);
    await c.prisma.company.update({ where: { id: f.companyId }, data: { maxBranches: null } });
    // فرع أنشئ بالاستيراد له سجل ملكية كالفرع العادي
    await imp('branches', [{ name: `فرع ${tag} ملكية` }]);
    const made = await c.prisma.branch.findFirstOrThrow({ where: { companyId: f.companyId, name: `فرع ${tag} ملكية` } });
    assert.ok(await c.prisma.branchOwnership.count({ where: { branchId: made.id } }), 'سجل الملكية للفرع المستورد');
    // مدير نطاقه فرع واحد لا يعدّل فرعًا آخر عبر الملف
    const b2 = await c.prisma.branch.findUniqueOrThrow({ where: { id: f.branch2Id } });
    const scoped = await mk(['org.branches', 'import.data'], 'scopedimp', [f.branchId]);
    const r = await imp('branches', [{ name: b2.name, city: 'اختراق' }], scoped);
    assert.equal(r.j.updated, 0, JSON.stringify(r.j));
    assert.equal((await c.prisma.branch.findUniqueOrThrow({ where: { id: f.branch2Id } })).city, b2.city);
  });

  it('I6: التصنيفات: التحقق، والتحديث لا يمسح الترتيب ولا التفعيل', async () => {
    const r = await imp('categories', [
      { name: `قسم ${tag}`, sortOrder: '7', color: '#0F766E' },
      { name: `قسم ${tag} ب`, color: 'أخضر' },
      { name: `قسم ${tag} ج`, sortOrder: '1.5' },
      { name: `قسم ${tag} د`, sortOrder: 'abc' },
      { name: '   ' },
      { name: `قسم ${tag} هـ`, isActive: 'no' },
    ]);
    assert.equal(r.j.created, 2, JSON.stringify(r.j));
    assert.deepEqual(r.j.errors.map((e) => e.row), [3, 4, 5, 6]);
    // تحديث باسم فقط: الترتيب واللون كما هما
    const up = await imp('categories', [{ name: `قسم ${tag}`, nameEn: 'Section' }, { name: `قسم ${tag} هـ`, nameEn: 'E' }]);
    assert.equal(up.j.updated, 2, JSON.stringify(up.j));
    const cat = await c.prisma.category.findFirstOrThrow({ where: { companyId: f.companyId, name: `قسم ${tag}` } });
    assert.equal(cat.sortOrder, 7, 'الترتيب لا يُصفَّر');
    assert.equal(cat.color, '#0F766E');
    assert.equal(cat.nameEn, 'Section');
    const off = await c.prisma.category.findFirstOrThrow({ where: { companyId: f.companyId, name: `قسم ${tag} هـ` } });
    assert.equal(off.isActive, false, 'التصنيف الموقوف يبقى موقوفًا');
    // نفس الاسم في منشأة أخرى كيان مستقل
    await imp('categories', [{ name: `قسم ${tag}`, sortOrder: '99' }], bearer(other.ownerToken));
    assert.equal((await c.prisma.category.findFirstOrThrow({ where: { companyId: f.companyId, name: `قسم ${tag}` } })).sortOrder, 7);
  });

  it('I7: الإضافات: مجموعة وخيارات، والتحديث لا يصفّر السعر ولا حدود الاختيار', async () => {
    const r = await imp('modifiers', [
      { group: `إضافات ${tag}`, option: 'شوت', price: '5.75', minSelect: '1', maxSelect: '3' },
      { group: `إضافات ${tag}`, option: 'حليب', price: '3' },
      { group: `إضافات ${tag}`, option: 'بلا سعر' },
      { group: '', option: 'x' },
      { group: `إضافات ${tag}`, option: '' },
      { group: `إضافات ${tag}`, option: 'سالب', price: '-1' },
      { group: `إضافات ${tag}`, option: 'نص', price: 'abc' },
      { group: `إضافات2 ${tag}`, option: 'x', minSelect: '3', maxSelect: '2' },
      { group: `إضافات3 ${tag}`, option: 'x', maxSelect: '0' },
    ]);
    assert.equal(r.j.created, 3, JSON.stringify(r.j));
    assert.deepEqual(r.j.errors.map((e) => e.row), [5, 6, 7, 8, 9, 10]);
    const g = await c.prisma.modifierGroup.findFirstOrThrow({ where: { companyId: f.companyId, name: `إضافات ${tag}` }, include: { modifiers: true } });
    assert.equal(g.minSelect, 1);
    assert.equal(g.maxSelect, 3);
    assert.equal(g.modifiers.find((m) => m.name === 'شوت')!.price, 575);
    // سطر تحديث بلا سعر وبلا حدود: لا يمسّ شيئًا
    const up = await imp('modifiers', [{ group: `إضافات ${tag}`, option: 'شوت', optionEn: 'Shot' }]);
    assert.equal(up.j.updated, 1, JSON.stringify(up.j));
    const after1 = await c.prisma.modifier.findFirstOrThrow({ where: { groupId: g.id, name: 'شوت' } });
    assert.equal(after1.price, 575, 'السعر لا يتصفّر عند غياب عمود السعر');
    assert.equal(after1.nameEn, 'Shot');
    // تحديد الحد الأدنى وحده لا يغيّر الحد الأقصى
    await imp('modifiers', [{ group: `إضافات ${tag}`, option: 'شوت', minSelect: '0' }]);
    const g2 = await c.prisma.modifierGroup.findUniqueOrThrow({ where: { id: g.id } });
    assert.equal(g2.minSelect, 0);
    assert.equal(g2.maxSelect, 3, 'الحد الأقصى لا يرجع إلى 1');
    // خيار موقوف يبقى موقوفًا عند التحديث بلا عمود التفعيل
    await imp('modifiers', [{ group: `إضافات ${tag}`, option: 'حليب', isActive: 'لا' }]);
    await imp('modifiers', [{ group: `إضافات ${tag}`, option: 'حليب', price: '4' }]);
    assert.equal((await c.prisma.modifier.findFirstOrThrow({ where: { groupId: g.id, name: 'حليب' } })).isActive, false);
    // مبالغ ضخمة: رسالة واضحة لا خطأ قاعدة بيانات
    const big = await imp('modifiers', [{ group: `إضافات ${tag}`, option: 'ضخم', price: '99999999999' }]);
    assert.equal(big.j.created, 0);
    assert.ok(!/خطأ غير متوقع|prisma|Invalid/i.test(big.j.errors[0]?.message ?? ''), `رسالة داخلية: ${big.j.errors[0]?.message}`);
  });

  it('I8: الموردون: التحقق، التحديث الجزئي، والعزل', async () => {
    const r = await imp('suppliers', [
      { name: `مورد ${tag}`, vatNumber: '300000000000003', email: 'a@b.com', phone: '0500000000', paymentTermsDays: '30' },
      { name: `مورد ${tag} ب`, email: 'not-an-email' },
      { name: `مورد ${tag} ج`, paymentTermsDays: '-5' },
      { name: `مورد ${tag} د`, paymentTermsDays: '1.5' },
      { name: '' },
      { name: `مورد ${tag} هـ`, isActive: 'لا' },
    ]);
    assert.equal(r.j.created, 2, JSON.stringify(r.j));
    assert.deepEqual(r.j.errors.map((e) => e.row), [3, 4, 5, 6]);
    const up = await imp('suppliers', [{ name: `مورد ${tag}`, address: 'جدة' }, { name: `مورد ${tag} هـ`, phone: '0511111111' }]);
    assert.equal(up.j.updated, 2, JSON.stringify(up.j));
    const s = await c.prisma.supplier.findFirstOrThrow({ where: { companyId: f.companyId, name: `مورد ${tag}` } });
    assert.equal(s.paymentTermsDays, 30, 'مدة السداد لا تتصفّر');
    assert.equal(s.email, 'a@b.com');
    assert.equal(s.address, 'جدة');
    assert.equal((await c.prisma.supplier.findFirstOrThrow({ where: { companyId: f.companyId, name: `مورد ${tag} هـ` } })).isActive, false, 'الموقوف يبقى موقوفًا');
    assert.equal(await c.prisma.supplier.count({ where: { companyId: other.companyId, name: { contains: tag } } }), 0);
  });

  it('I9: المنتجات وأصناف المخزون: التحديث الجزئي لا يمسح الترتيب ولا الوحدات ولا التفعيل', async () => {
    const p = await imp('products', [{ name: `منتج ${tag}`, category: `قسم م ${tag}`, price: '10', sortOrder: '5', isActive: 'لا' }]);
    assert.equal(p.j.created, 1, JSON.stringify(p.j));
    const pu = await imp('products', [{ name: `منتج ${tag}`, category: `قسم م ${tag}`, price: '12', description: 'وصف' }]);
    assert.equal(pu.j.updated, 1, JSON.stringify(pu.j));
    const prod = await c.prisma.product.findFirstOrThrow({ where: { companyId: f.companyId, name: `منتج ${tag}` } });
    assert.equal(prod.price, 1200);
    assert.equal(prod.sortOrder, 5, 'الترتيب لا يُصفَّر');
    assert.equal(prod.isActive, false, 'المنتج الموقوف يبقى موقوفًا');

    const i = await imp('inventoryItems', [{
      name: `خام ${tag}`, baseUnit: 'جم', type: 'RM', purchaseUnit: 'كرتون', purchaseFactor: '12000', storageUnit: 'كيس', storageFactor: '500',
      reorderLevel: '300', sapCode: 'S1', isActive: 'لا',
    }]);
    assert.equal(i.j.created, 1, JSON.stringify(i.j));
    const iu = await imp('inventoryItems', [{ name: `خام ${tag}`, baseUnit: 'جم', type: 'RM', nameEn: 'Raw' }]);
    assert.equal(iu.j.updated, 1, JSON.stringify(iu.j));
    const item = await c.prisma.inventoryItem.findFirstOrThrow({ where: { companyId: f.companyId, name: `خام ${tag}` } });
    assert.equal(item.nameEn, 'Raw');
    assert.equal(item.purchaseUnit, 'كرتون', 'وحدة الشراء لا تُمسح');
    assert.equal(String(item.purchaseFactor), '12000');
    assert.equal(item.storageUnit, 'كيس');
    assert.equal(String(item.reorderLevel), '300');
    assert.equal(item.sapCode, 'S1');
    assert.equal(item.isActive, false);
  });
});
