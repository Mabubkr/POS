/**
 * استيراد الوصفات ومستويات الفروع والمبيعات التاريخية (specs/coverage-map.md، P2).
 * يركّز على: التحديث الجزئي، القيم المتطرفة، عزل الفروع للمشرف المحدود، وعدم ازدواج المبيعات.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';

type Result = { created: number; updated: number; errors: { row: number; message?: string }[] };

describe('الاستيراد: الوصفات ومستويات الفروع والمبيعات', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let tag: string;
  let branchName = '';
  let branch2Name = '';
  let productName = '';
  let productSku = '';

  const imp = async (kind: string, rows: unknown, h = O, q = '') => {
    const r = await call('POST', `/admin/import/${kind}${q}`, { rows }, h);
    return { s: r.s, j: r.j as Result };
  };
  const errs = (r: { j: Result }) => (r.j.errors ? r.j.errors.map((e) => `${e.row}:${e.message}`).join(' | ') : '') || JSON.stringify(r.j);
  /** مشرف محدود بفرع واحد */
  const scoped = async (perms: string[], branchId: string, name: string) => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `${name} ${tag}`, permissions: perms } });
    const u = await c.prisma.user.create({
      data: { companyId: f.companyId, roleId: role.id, name, email: `${name}.${tag}@test.local`, passwordHash: 'x', dataScope: 'BRANCHES' },
    });
    await c.prisma.userBranch.create({ data: { userId: u.id, branchId } });
    return bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: perms, tv: u.tokenVersion }));
  };
  const item = (n: string) => ({ name: `${n} ${tag}`, sku: `RM-${n}${tag}`.toUpperCase().slice(0, 30), baseUnit: 'kg', type: 'خام', supplyMode: 'المستودع' });

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    tag = f.tag;
    branchName = (await c.prisma.branch.findUniqueOrThrow({ where: { id: f.branchId } })).name;
    branch2Name = (await c.prisma.branch.findUniqueOrThrow({ where: { id: f.branch2Id } })).name;
    const p = await c.prisma.product.findUniqueOrThrow({ where: { id: f.productId } });
    productName = p.name;
    productSku = p.sku ?? '';
    const made = await imp('inventoryItems', [item('a'), item('b'), item('c'), { ...item('d'), supplyMode: 'المورد' }]);
    assert.equal(made.j.created, 4, errs(made));
    await imp('inventoryItems', [item('a')], bearer(other.ownerToken)); // صنف بنفس الاسم في منشأة أخرى
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('R1: الوصفات: الإنشاء والتحديث الجزئي والبدائل', async () => {
    const A = item('a').name;
    const B = item('b').name;
    const C = item('c').name;
    const r = await imp('recipes', [
      { product: productName, item: A, quantity: '0.25', lossPct: '5', sub1: B, sub1Qty: '0.3' },
      { product: productName, item: C, quantity: '2' },
    ]);
    assert.equal(r.j.created, 2, errs(r));
    const line = (n: string) => c.prisma.recipeLine.findFirstOrThrow({ where: { productId: f.productId, item: { name: n } }, include: { substitutes: true } });
    let a = await line(A);
    assert.equal(Number(a.lossPct), 5);
    assert.equal(a.substitutes.length, 1);
    // تحديث الكمية بلا عمود الهدر ولا البدائل: يبقيان
    const up = await imp('recipes', [{ product: productName, item: A, quantity: '0.5' }]);
    assert.equal(up.j.updated, 1, errs(up));
    a = await line(A);
    assert.equal(Number(a.quantity), 0.5);
    assert.equal(Number(a.lossPct), 5, 'الهدر باقٍ');
    assert.equal(a.substitutes.length, 1, 'البدائل باقية');
    // سطر المكوّن C لم يرد في التحديث ويبقى
    assert.equal(Number((await line(C)).quantity), 2);
    // إعادة الملف نفسه لا تضاعف شيئًا
    const again = await imp('recipes', [{ product: productName, item: A, quantity: '0.5' }, { product: productName, item: C, quantity: '2' }]);
    assert.equal(again.j.updated, 2);
    assert.equal(await c.prisma.recipeLine.count({ where: { productId: f.productId } }), 2);
    // البدائل تُستبدل عند ذكرها
    await imp('recipes', [{ product: productName, item: A, quantity: '0.5', sub1: C }]);
    assert.deepEqual((await line(A)).substitutes.map((s) => s.itemId).length, 1);
    assert.equal((await line(A)).substitutes[0].itemId, (await line(C)).itemId);
  });

  it('R2: الوصفات: التحقق والقيم المتطرفة والعزل', async () => {
    const A = item('a').name;
    const base = { product: productName, item: A, quantity: '1' };
    const r = await imp('recipes', [
      { ...base, quantity: '0' },
      { ...base, quantity: '-1' },
      { ...base, quantity: 'abc' },
      { ...base, lossPct: '1001' },
      { ...base, lossPct: '-1' },
      { ...base, product: 'منتج غير موجود' },
      { ...base, item: 'صنف غير موجود' },
      { ...base, sub1: A },
      { ...base, sub1: item('b').name, sub2: item('b').name },
      { ...base, quantity: '1e15' },
      { ...base, quantity: '999999999999999' },
      { ...base, product: '' },
    ]);
    assert.equal(r.j.created + r.j.updated, 0, errs(r));
    assert.equal(r.j.errors.length, 12);
    const unexpected = r.j.errors.filter((e) => /غير متوقع/.test(e.message ?? ''));
    assert.equal(unexpected.length, 0, `رسائل غير مفهومة: ${unexpected.map((e) => e.row + ':' + e.message).join(' | ')}`);
    // صنف من منشأة أخرى لا يُرى
    const x = await imp('recipes', [{ product: productName, item: `a ${other.tag}`, quantity: '1' }]);
    assert.equal(x.j.created, 0, errs(x));
    // منتج مكرر الاسم → يرفض ويطلب SKU
    await c.prisma.product.create({ data: { companyId: f.companyId, categoryId: f.categoryId, name: productName, price: 500 } });
    const amb = await imp('recipes', [{ ...base, product: productName }]);
    assert.equal(amb.j.created + amb.j.updated, 0, errs(amb));
  });

  it('P1: مستويات الفروع: إنشاء وتحديث وحذف والتحقق', async () => {
    const A = item('a').name;
    const row = { branch: branchName, item: A };
    const r = await imp('parLevels', [{ ...row, minQty: '5', maxQty: '20' }, { ...row, branch: branch2Name, minQty: '1', maxQty: '2' }]);
    assert.equal(r.j.created, 2, errs(r));
    const itemId = (await c.prisma.inventoryItem.findFirstOrThrow({ where: { companyId: f.companyId, name: A } })).id;
    const lvl = (b: string) => c.prisma.parLevel.findFirst({ where: { branchId: b, itemId } });
    assert.equal(Number((await lvl(f.branchId))!.maxQty), 20);
    const up = await imp('parLevels', [{ ...row, minQty: '6', maxQty: '30' }]);
    assert.equal(up.j.updated, 1, errs(up));
    assert.equal(Number((await lvl(f.branchId))!.minQty), 6);
    assert.equal(Number((await lvl(f.branch2Id))!.maxQty), 2, 'الفرع الآخر لم يتغير');
    const bad = await imp('parLevels', [
      { ...row, minQty: '5' }, // الأعلى ناقص
      { ...row, maxQty: '5' }, // الأدنى ناقص
      { ...row, minQty: '10', maxQty: '5' },
      { ...row, minQty: '-1', maxQty: '5' },
      { ...row, minQty: '0', maxQty: '0' },
      { ...row, minQty: 'x', maxQty: '5' },
      { ...row, branch: 'فرع وهمي', minQty: '1', maxQty: '2' },
      { ...row, item: 'صنف وهمي', minQty: '1', maxQty: '2' },
      { ...row, item: item('d').name, minQty: '1', maxQty: '2' }, // يورّده المورّد
      { ...row, minQty: '1', maxQty: '1e15' },
      { ...row, minQty: '1', maxQty: '999999999999999' },
      { ...row, item: `a ${other.tag}`, minQty: '1', maxQty: '2' }, // منشأة أخرى
    ]);
    assert.equal(bad.j.created + bad.j.updated, 0, errs(bad));
    assert.equal(bad.j.errors.length, 12);
    const unexpected = bad.j.errors.filter((e) => /غير متوقع/.test(e.message ?? ''));
    assert.equal(unexpected.length, 0, `رسائل غير مفهومة: ${unexpected.map((e) => e.row + ':' + e.message).join(' | ')}`);
    assert.equal(Number((await lvl(f.branchId))!.maxQty), 30, 'لا شيء تغيّر');
    // الحدّان فارغان = حذف
    await imp('parLevels', [{ ...row }]);
    assert.equal(await lvl(f.branchId), null);
  });

  it('P2: مستويات الفروع: المشرف المحدود بفرعه لا يغيّر فرعًا آخر', async () => {
    const h = await scoped(['supply.settings', 'import.data'], f.branchId, 'مشرف-مستويات');
    const A = item('b').name;
    const r = await imp('parLevels', [
      { branch: branchName, item: A, minQty: '1', maxQty: '2' },
      { branch: branch2Name, item: A, minQty: '1', maxQty: '2' },
    ], h);
    assert.equal(r.j.created, 1, errs(r));
    assert.deepEqual(r.j.errors.map((e) => e.row), [3]);
    const iid = (await c.prisma.inventoryItem.findFirstOrThrow({ where: { companyId: f.companyId, name: A } })).id;
    assert.equal(await c.prisma.parLevel.count({ where: { branchId: f.branch2Id, itemId: iid } }), 0);
  });

  const inv = (n: string, extra: Record<string, unknown> = {}) => ({
    invoice: `${n}${tag.replace(/\D/g, '').slice(0, 4)}`, branch: branchName, product: productName, quantity: 2, unitPrice: '11.50',
    createdAt: '2026-03-14 21:05', payment: 'نقد', ...extra,
  });
  const orderOf = (ref: string) => c.prisma.order.findFirst({ where: { companyId: f.companyId, importRef: ref }, include: { items: true, payments: true } });

  it('S1: المبيعات: الفاتورة والمجاميع والإغلاق وإعادة الإرسال', async () => {
    const a = inv('1001');
    const b = inv('1002', { product: 'صنف قديم غير معروف', unitPrice: '10', quantity: 1, status: 'ملغاة' });
    const r = await imp('sales', [a, { ...a, quantity: 1, product: 'صنف قديم غير معروف', unitPrice: '5' }, b]);
    assert.equal(r.j.created, 2, errs(r));
    const o = (await orderOf(a.invoice))!;
    assert.equal(o.status, 'PAID');
    assert.equal(o.total, 2300 + 500);
    assert.equal(o.vatAmount + o.subtotal, o.total);
    assert.equal(o.payments.reduce((s, p) => s + p.amount, 0), o.total);
    assert.equal(o.importedFrom, 'FOODICS');
    const v = (await orderOf(b.invoice))!;
    assert.equal(v.status, 'VOIDED');
    assert.equal(v.payments.length, 0);
    // الصنف المجهول أُنشئ مخفيًا
    const legacy = await c.prisma.product.findFirstOrThrow({ where: { companyId: f.companyId, name: 'صنف قديم غير معروف' } });
    assert.equal(legacy.isActive, false);
    // اليوم أُقفل ولُخّص
    const day = await c.prisma.businessDay.findFirstOrThrow({ where: { branchId: f.branchId, date: o.businessDate } });
    assert.equal(day.status, 'CLOSED');
    // إعادة الملف نفسه لا تكرر
    const again = await imp('sales', [a, b]);
    assert.equal(again.j.created, 0, errs(again));
    assert.equal(again.j.updated, 2);
    assert.equal(await c.prisma.order.count({ where: { companyId: f.companyId, importRef: { in: [a.invoice, b.invoice] } } }), 2);
  });

  it('S2: المبيعات: التحقق، والفاتورة الخاطئة لا تدخل ناقصة', async () => {
    const r = await imp('sales', [
      inv('2001', { branch: 'فرع وهمي' }),
      inv('2002', { createdAt: '2999-01-01 10:00' }),
      inv('2003', { createdAt: 'ليس تاريخًا' }),
      inv('2004', { quantity: 0 }),
      inv('2005', { quantity: 1.5 }),
      inv('2006', { unitPrice: '-5' }),
      inv('2007', { discount: '999' }),
      inv('2008', { taxRate: '150' }),
      inv('2009', { status: 'معلق' }),
      inv('2010', { invoice: '' }),
      inv('2011', { product: '', sku: '' }),
      // فاتورة بسطرين، الثاني خطأ → لا يدخل أي منهما
      inv('2012'),
      { ...inv('2012'), quantity: 0 },
    ]);
    assert.equal(r.j.created, 0, errs(r));
    assert.equal(await c.prisma.order.count({ where: { companyId: f.companyId, importRef: { startsWith: '20' } } }), 0);
    const unexpected = r.j.errors.filter((e) => /غير متوقع/.test(e.message ?? ''));
    assert.equal(unexpected.length, 0, unexpected.map((e) => e.row + ':' + e.message).join(' | '));
  });

  it('S3: المبيعات: قيم ضخمة ترفضها الفاتورة بدل فشل الطلب كله', async () => {
    const ok = inv('3001', { createdAt: '2026-03-15 12:00' });
    const r = await imp('sales', [
      ok,
      inv('3002', { createdAt: '2026-03-15 12:00', unitPrice: '30000000' }), // 3e9 هللة
      inv('3003', { createdAt: '2026-03-15 12:00', unitPrice: '0', quantity: 99999999999 }),
      inv('3004', { createdAt: '2026-03-15 12:00', unitPrice: '10000000', quantity: 5 }),
    ]);
    assert.equal(r.s === 200 || r.s === 201, true, `الحالة ${r.s}: ${JSON.stringify(r.j)}`);
    assert.equal(r.j.created, 1, errs(r));
    assert.deepEqual([...new Set(r.j.errors.map((e) => e.row))].sort(), [3, 4, 5]);
    assert.ok(await orderOf(ok.invoice));
  });

  it('S4: المبيعات: لا تُستورد فوق يوم له مبيعات فعلية، ولا بعد إقفال فترة', async () => {
    await c.prisma.order.create({
      data: {
        id: randomUUID(), companyId: f.companyId, branchId: f.branchId, deviceId: f.deviceId, userId: f.ownerId, orderNumber: 1, type: 'TAKEAWAY', status: 'PAID',
        subtotal: 1000, vatAmount: 150, total: 1150, createdAt: new Date('2026-03-16T10:00:00Z'), businessDate: new Date('2026-03-16T00:00:00Z'),
      },
    });
    const r = await imp('sales', [inv('4001', { createdAt: '2026-03-16 13:00' }), inv('4002', { createdAt: '2026-03-17 13:00' })]);
    assert.equal(r.j.created, 1, errs(r));
    assert.deepEqual(r.j.errors.map((e) => e.row), [2]);
    assert.match(errs(r), /مبيعات في النظام الجديد/);
    await c.prisma.periodClose.create({
      data: { companyId: f.companyId, branchId: f.branchId, month: '2026-04', periodStart: new Date('2026-04-01T00:00:00Z'), periodEnd: new Date('2026-05-01T00:00:00Z'), closedById: f.ownerId, snapshot: {} },
    });
    const x = await imp('sales', [inv('4003', { createdAt: '2026-04-10 13:00' })]);
    assert.equal(x.j.created, 0, errs(x));
    assert.match(errs(x), /فترة مقفلة/);
  });

  it('S5: المبيعات: المشرف المحدود بفرع لا يستورد (الشاشة للإدارة المركزية)', async () => {
    const h = await scoped(['import.data'], f.branchId, 'مشرف-مبيعات');
    const r = await imp('sales', [inv('5001', { createdAt: '2026-03-20 13:00' }), inv('5002', { createdAt: '2026-03-20 13:00', branch: branch2Name })], h);
    assert.equal(r.s, 403);
    assert.equal(await c.prisma.order.count({ where: { companyId: f.companyId, importRef: { startsWith: '500' } } }), 0);
  });
});
