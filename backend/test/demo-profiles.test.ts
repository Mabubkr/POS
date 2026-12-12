/** بيانات الديمو لكل نشاط: الملفات متسقة، والتجهيز يُنتج طلبات حقيقية وقيودًا متوازنة، والنشاط المختار هو ما يظهر */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PROFILES, profileFor } from '../src/demo/profiles';
import { seedDemo } from '../src/demo/seed';
import { Ctx, startApp } from './helpers';
import { purgeCompany } from '../src/platform/company-data';
import { hashPassword } from '../src/auth/crypto';

describe('ملفات نشاط الديمو (بلا قاعدة بيانات)', () => {
  it('اختيار الملف من نوع النشاط', () => {
    assert.equal(profileFor('RESTAURANT').key, 'RESTAURANT');
    assert.equal(profileFor('SWEETS').key, 'SWEETS');
    assert.equal(profileFor('RETAIL').key, 'RETAIL');
    assert.equal(profileFor('OTHER').key, 'RETAIL');
    assert.equal(profileFor(undefined).key, 'COFFEE');
    assert.equal(profileFor('???').key, 'COFFEE');
  });
  for (const P of Object.values(PROFILES)) {
    it(`${P.key}: كل ما تشير إليه الوصفات والموردون والإضافات موجود`, () => {
      const items = new Set([...P.raw.map((r) => r[0]), ...P.prep.map((p) => p[0])]);
      const raws = new Set(P.raw.map((r) => r[0]));
      assert.equal(items.size, P.raw.length + P.prep.length, 'أسماء الأصناف فريدة');
      for (const p of P.prep) for (const [n] of p[4]) assert.ok(items.has(n), `مكوّن محضّر غير معروف: ${n}`);
      const groups = new Set(P.modGroups.map((g) => g.name));
      const names = new Set<string>();
      for (const m of P.menu) {
        assert.ok(!names.has(m[0]), `منتج مكرر: ${m[0]}`);
        names.add(m[0]);
        assert.ok(m[2] > 0 && m[3] > 0);
        for (const [n] of m[4]) assert.ok(items.has(n), `${m[0]}: صنف غير معروف ${n}`);
        for (const g of m[5]) assert.ok(groups.has(g), `${m[0]}: مجموعة غير معروفة ${g}`);
      }
      for (const g of P.modGroups) for (const m of g.mods) {
        if (!m.recipe) continue;
        assert.ok(items.has(m.recipe.item), `${m.name}: ${m.recipe.item}`);
        if (m.recipe.replaces) assert.ok(items.has(m.recipe.replaces));
        else assert.ok(m.recipe.qty! > 0);
      }
      // كل مادة خام لها مورد واحد بالضبط
      const sup = new Map<string, number>();
      for (const [, its] of P.suppliers) for (const n of its) { assert.ok(raws.has(n), `مورد يورّد صنفًا غير خام: ${n}`); sup.set(n, (sup.get(n) ?? 0) + 1); }
      for (const n of raws) assert.equal(sup.get(n), 1, `المادة ${n} بلا مورد أو بأكثر من مورد`);
      for (const n of P.resale) assert.ok(raws.has(n));
      for (const n of [...P.countItems, ...P.parItems, P.wasteItem, P.draftInvoice.item, ...(P.returnItem ? [P.returnItem[0]] : [])]) assert.ok(raws.has(n), `مرجع غير خام: ${n}`);
      if (P.plannedPrep) assert.ok(P.prep.some((p) => p[0] === P.plannedPrep![0]));
      assert.ok(P.menu.length >= 8);
    });
  }
});

describe('تجهيز الديمو على قاعدة حقيقية لكل نشاط', () => {
  let c: Ctx;
  const made: string[] = [];
  before(async () => { c = await startApp(); });
  after(async () => { for (const id of made) await purgeCompany(c.prisma, id); await c.close(); });

  for (const key of Object.keys(PROFILES)) {
    it(`${key}: طلبات حقيقية بمنتجات النشاط وقيود متوازنة`, async () => {
      // شركة جديدة كما يُنشئها التسجيل: شركة ومدير بلا فروع ولا منيو
      const tag = `demo${key}${Date.now().toString(36)}`;
      const company = await c.prisma.company.create({ data: { name: `اختبار ${tag}`, vatNumber: '300000000000003' } });
      made.push(company.id);
      const role = await c.prisma.role.create({ data: { companyId: company.id, name: 'مالك', permissions: ['*'] } });
      const owner = await c.prisma.user.create({ data: { companyId: company.id, roleId: role.id, name: 'مالك', email: `${tag}@test.local`, passwordHash: hashPassword('Owner#123') } });
      const f = { companyId: company.id, ownerId: owner.id };
      const P = PROFILES[key];
      const r = await seedDemo(c.prisma, { companyId: f.companyId, adminUserId: f.ownerId, profile: P, days: 3, ordersPerDay: [6, 4] });
      assert.ok(r.orders > 0, 'أُنشئت طلبات');
      const prods = await c.prisma.product.findMany({ where: { companyId: f.companyId } });
      assert.deepEqual(prods.map((p) => p.name).sort(), P.menu.map((m) => m[0]).sort());
      const sold = await c.prisma.orderItem.findMany({ where: { order: { companyId: f.companyId } }, select: { nameSnapshot: true } });
      const menuNames = new Set(P.menu.map((m) => m[0]));
      assert.ok(sold.length > 0 && sold.every((i) => menuNames.has(i.nameSnapshot)), 'كل بنود الطلبات من منيو النشاط');
      // الإجمالي = الصافي + الضريبة في كل طلب
      const orders = await c.prisma.order.findMany({ where: { companyId: f.companyId } });
      for (const o of orders) assert.equal(o.subtotal + o.vatAmount, o.total);
      // كل قيد محاسبي متوازن
      const bad = await c.prisma.$queryRaw<{ id: string }[]>`
        SELECT e."id" FROM "JournalEntry" e JOIN "JournalLine" l ON l."entryId" = e."id"
        WHERE e."companyId" = ${f.companyId}::uuid GROUP BY e."id" HAVING SUM(l."debit") <> SUM(l."credit")`;
      assert.equal(bad.length, 0, 'قيود غير متوازنة');
      const supplies = await c.prisma.purchaseInvoice.count({ where: { companyId: f.companyId } });
      assert.ok(supplies > 0);
    });
  }
});
