/**
 * فواتير المشتريات والمدفوعات ووصفات المنتجات والإضافات (admin/inventory):
 * التحقق من المدخلات، عزل الشركات، دورة حياة الفاتورة، المدفوعات، الصلاحيات والنطاق الفرعي.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { signJwt } from '../src/auth/crypto';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';

describe('المشتريات والوصفات — حواف', () => {
  let c: Ctx;
  let a: Fixture;
  let b: Fixture;
  let call: ReturnType<typeof client>;
  let A: Record<string, string>;
  let B: Record<string, string>;
  let milk: string, beans: string, foreignItem: string;
  let sup: string, sup2: string, foreignSup: string;
  const today = new Date().toISOString().slice(0, 10);

  const line = (itemId: string, over: Record<string, unknown> = {}) => ({ itemId, quantity: '10', unit: 'BASE', unitPrice: '200', ...over });
  const inv = (over: Record<string, unknown> = {}) => ({ branchId: a.branchId, supplierId: sup, date: today, lines: [line(milk)], ...over });

  before(async () => {
    c = await startApp();
    a = await seed(c.prisma);
    b = await seed(c.prisma);
    call = client(c.base);
    A = bearer(a.ownerToken);
    B = bearer(b.ownerToken);
    const mk = async (H: Record<string, string>, name: string) => {
      const r = await call('POST', '/admin/inventory/items', { name, type: 'RAW', baseUnit: 'جم', supplyMode: 'SUPPLIER' }, H);
      assert.equal(r.s, 201, JSON.stringify(r.j));
      return r.j.id as string;
    };
    milk = await mk(A, `حليب ${a.tag}`);
    beans = await mk(A, `بن ${a.tag}`);
    foreignItem = await mk(B, `صنف ب ${b.tag}`);
    const ms = async (H: Record<string, string>, name: string) => {
      const r = await call('POST', '/admin/inventory/suppliers', { name }, H);
      assert.equal(r.s, 201, JSON.stringify(r.j));
      return r.j.id as string;
    };
    sup = await ms(A, `مورد ${a.tag}`);
    sup2 = await ms(A, `مورد ثان ${a.tag}`);
    foreignSup = await ms(B, `مورد ب ${b.tag}`);
  });
  after(async () => {
    await cleanup(c.prisma, a);
    await cleanup(c.prisma, b);
    await c.close();
  });

  async function userWith(permissions: string[], branchIds?: string[]) {
    const tag = `${a.tag}${Math.floor(Math.random() * 1e6)}`;
    const role = await c.prisma.role.create({ data: { companyId: a.companyId, name: `دور ${tag}`, permissions } });
    const u = await c.prisma.user.create({ data: { companyId: a.companyId, roleId: role.id, name: `م ${tag}`, email: `u.${tag}@test.local`, passwordHash: 'x', ...(branchIds ? { dataScope: 'BRANCHES' as const } : {}) } });
    for (const br of branchIds ?? []) await c.prisma.userBranch.create({ data: { userId: u.id, branchId: br } });
    return bearer(signJwt({ sub: u.id, companyId: a.companyId, permissions, tv: u.tokenVersion }));
  }
  const count = () => c.prisma.purchaseInvoice.count({ where: { companyId: a.companyId } });

  it('Q1 المدخلات الخاطئة تُرفض 400 ولا تُنشئ فاتورة', async () => {
    const before0 = await count();
    const bad: [string, Record<string, unknown>][] = [
      ['بلا أسطر', inv({ lines: [] })],
      ['كمية صفر', inv({ lines: [line(milk, { quantity: '0' })] })],
      ['كمية سالبة', inv({ lines: [line(milk, { quantity: '-3' })] })],
      ['خصم الفاتورة أكبر من المجموع', inv({ discount: 999999 })],
      ['خصم السطر أكبر من قيمته', inv({ lines: [line(milk, { lineDiscount: 999999 })] })],
      ['خصم سالب', inv({ discount: -5 })],
      ['صنف غير موجود', inv({ lines: [line(randomUUID())] })],
      ['صنف شركة أخرى', inv({ lines: [line(foreignItem)] })],
      ['مورد شركة أخرى', inv({ supplierId: foreignSup })],
      ['فرع شركة أخرى', inv({ branchId: b.branchId })],
      ['تاريخ غير صحيح', inv({ date: 'abc' })],
      ['وحدة غير معروفة', inv({ lines: [line(milk, { unit: 'BOX' })] })],
      ['كمية نصية', inv({ lines: [line(milk, { quantity: 'abc' })] })],
    ];
    for (const [why, body] of bad) {
      const r = await call('POST', '/admin/inventory/purchase-invoices', body, A);
      assert.equal(r.s, 400, `${why}: ${r.s} ${JSON.stringify(r.j)}`);
    }
    assert.equal(await count(), before0, 'أُنشئت فاتورة رغم الرفض');
  });

  it('Q2 الأرقام الضخمة ترجع خطأ عميل لا 500', async () => {
    const r = await call('POST', '/admin/inventory/purchase-invoices', inv({ lines: [line(milk, { quantity: '9999999999', unitPrice: '9999999999' })] }), A);
    assert.ok(r.s >= 400 && r.s < 500, `فاتورة ضخمة: ${r.s} ${JSON.stringify(r.j)}`);
    const p = await call('POST', '/admin/inventory/supplier-payments', { supplierId: sup, date: today, amount: 5_000_000_000, method: 'CASH' }, A);
    assert.ok(p.s < 500, `دفعة ضخمة: ${p.s} ${JSON.stringify(p.j)}`);
  });

  it('Q3 دورة الحياة: تعديل المسودة، الترحيل مرة واحدة، المرحّلة لا تُعدّل ولا تُحذف، والمسودة تُحذف', async () => {
    const mkd = await call('POST', '/admin/inventory/purchase-invoices', inv({ supplierId: sup2 }), A);
    assert.equal(mkd.s, 201, JSON.stringify(mkd.j));
    assert.equal(mkd.j.total, 2300, 'صافي 2000 + ضريبة 15%');
    const id = mkd.j.id;

    const up = await call('PUT', `/admin/inventory/purchase-invoices/${id}`, inv({ supplierId: sup2, lines: [line(milk, { quantity: '20' })] }), A);
    assert.equal(up.s, 200, JSON.stringify(up.j));
    assert.equal(up.j.total, 4600);
    assert.equal(up.j.lines.length, 1, 'الأسطر القديمة لم تُستبدل');

    const post = await call('POST', `/admin/inventory/purchase-invoices/${id}/post`, {}, A);
    assert.equal(post.s, 201, JSON.stringify(post.j));
    assert.equal(post.j.status, 'POSTED');

    const lvl = await c.prisma.stockLevel.findUnique({ where: { itemId_branchId: { itemId: milk, branchId: a.branchId } } });
    assert.equal(Number(lvl!.quantity), 20);
    assert.equal(Math.round(Number(lvl!.value)), 4000);
    const ls = await c.prisma.journalLine.findMany({ where: { entry: { companyId: a.companyId, refType: 'PURCHASE_INVOICE', refId: id } } });
    const dr = ls.reduce((s, l) => s + Number(l.debit), 0), cr = ls.reduce((s, l) => s + Number(l.credit), 0);
    assert.equal(dr, cr, 'القيد غير متوازن');
    assert.equal(ls.filter((l) => l.account === '2100').reduce((s, l) => s + Number(l.credit), 0), 4600);

    assert.equal((await call('POST', `/admin/inventory/purchase-invoices/${id}/post`, {}, A)).s, 400, 'ترحيل مكرر');
    assert.equal((await call('PUT', `/admin/inventory/purchase-invoices/${id}`, inv({ supplierId: sup2 }), A)).s, 400, 'تعديل مرحّلة');
    assert.equal((await call('DELETE', `/admin/inventory/purchase-invoices/${id}`, undefined, A)).s, 400, 'حذف مرحّلة');
    const lvl2 = await c.prisma.stockLevel.findUnique({ where: { itemId_branchId: { itemId: milk, branchId: a.branchId } } });
    assert.equal(Number(lvl2!.quantity), 20, 'الترحيل المكرر غيّر الرصيد');

    const d = await call('POST', '/admin/inventory/purchase-invoices', inv(), A);
    assert.equal((await call('DELETE', `/admin/inventory/purchase-invoices/${d.j.id}`, undefined, A)).s, 200);
    assert.equal((await call('GET', `/admin/inventory/purchase-invoices/${d.j.id}`, undefined, A)).s, 404);
    assert.equal((await call('DELETE', `/admin/inventory/purchase-invoices/${d.j.id}`, undefined, A)).s, 404);
  });

  it('Q4 عزل الشركات: فاتورة شركة أخرى لا تُقرأ ولا تُعدّل ولا تُرحّل ولا تُحذف', async () => {
    const theirs = await call('POST', '/admin/inventory/purchase-invoices', { branchId: b.branchId, supplierId: foreignSup, date: today, lines: [line(foreignItem)] }, B);
    assert.equal(theirs.s, 201, JSON.stringify(theirs.j));
    const id = theirs.j.id;
    assert.equal((await call('GET', `/admin/inventory/purchase-invoices/${id}`, undefined, A)).s, 404);
    assert.equal((await call('PUT', `/admin/inventory/purchase-invoices/${id}`, inv(), A)).s, 404);
    assert.equal((await call('POST', `/admin/inventory/purchase-invoices/${id}/post`, {}, A)).s, 404);
    assert.equal((await call('DELETE', `/admin/inventory/purchase-invoices/${id}`, undefined, A)).s, 404);
    const list = await call('GET', '/admin/inventory/purchase-invoices', undefined, A);
    assert.ok(!(list.j as { id: string }[]).some((x) => x.id === id), 'ظهرت فاتورة شركة أخرى');
    const still = await c.prisma.purchaseInvoice.findUnique({ where: { id } });
    assert.equal(still?.status, 'DRAFT');
  });

  it('Q5 المدفوعات: مبلغ غير صحيح، مورد غريب، وسداد صحيح يخفض رصيد المورد في الكشف والقيد', async () => {
    for (const amount of [0, -5, 1.5]) {
      const r = await call('POST', '/admin/inventory/supplier-payments', { supplierId: sup2, date: today, amount, method: 'CASH' }, A);
      assert.equal(r.s, 400, `المبلغ ${amount}: ${r.s}`);
    }
    assert.equal((await call('POST', '/admin/inventory/supplier-payments', { supplierId: sup2, date: today, amount: 100, method: 'CHECK' }, A)).s, 400);
    assert.equal((await call('POST', '/admin/inventory/supplier-payments', { supplierId: foreignSup, date: today, amount: 100, method: 'CASH' }, A)).s, 404);
    assert.equal((await call('GET', `/admin/inventory/suppliers/${foreignSup}/statement`, undefined, A)).s, 404);

    const ok = await call('POST', '/admin/inventory/supplier-payments', { supplierId: sup2, date: today, amount: 500, method: 'BANK', reference: 'ح-1' }, A);
    assert.equal(ok.s, 201, JSON.stringify(ok.j));
    const st = await call('GET', `/admin/inventory/suppliers/${sup2}/statement`, undefined, A);
    assert.equal(st.s, 200, JSON.stringify(st.j));
    assert.equal(st.j.balance, 4600 - 500);
    const ls = await c.prisma.journalLine.findMany({ where: { entry: { companyId: a.companyId, refType: 'SUPPLIER_PAYMENT', refId: ok.j.id } } });
    assert.equal(ls.find((l) => l.account === '2100')?.debit.toString(), '500');
    assert.equal(ls.find((l) => l.account === '1100')?.credit.toString(), '500');
  });

  it('Q6 الصلاحيات: دور بلا inventory.purchases/post/payments ممنوع، وترحيل الفاتورة له صلاحيته', async () => {
    const buyer = await userWith(['inventory.items', 'inventory.purchases']);
    const mk = await call('POST', '/admin/inventory/purchase-invoices', inv(), buyer);
    assert.equal(mk.s, 201, JSON.stringify(mk.j));
    assert.equal((await call('POST', `/admin/inventory/purchase-invoices/${mk.j.id}/post`, {}, buyer)).s, 403, 'الترحيل بلا inventory.post');
    assert.equal((await call('POST', '/admin/inventory/supplier-payments', { supplierId: sup, date: today, amount: 100, method: 'CASH' }, buyer)).s, 403, 'الدفع بلا inventory.payments');

    const none = await userWith(['inventory.items']);
    assert.equal((await call('POST', '/admin/inventory/purchase-invoices', inv(), none)).s, 403);
    assert.equal((await call('GET', '/admin/inventory/purchase-invoices', undefined, none)).s, 403);
    assert.equal((await call('GET', '/admin/inventory/purchase-invoices', undefined, bearer(randomUUID()))).s, 401);
  });

  it('Q7 النطاق الفرعي: مستخدم محصور بفرع لا يُنشئ ولا يقرأ ولا يُرحّل فاتورة فرع آخر', async () => {
    const owner2 = await call('POST', '/admin/inventory/purchase-invoices', inv({ branchId: a.branch2Id }), A);
    assert.equal(owner2.s, 201, JSON.stringify(owner2.j));
    const scoped = await userWith(['inventory.items', 'inventory.purchases', 'inventory.post'], [a.branchId]);

    const mk = await call('POST', '/admin/inventory/purchase-invoices', inv({ branchId: a.branch2Id }), scoped);
    assert.equal(mk.s, 403, `إنشاء في فرع آخر: ${mk.s} ${JSON.stringify(mk.j)}`);
    const get = await call('GET', `/admin/inventory/purchase-invoices/${owner2.j.id}`, undefined, scoped);
    assert.ok(get.s === 403 || get.s === 404, `قراءة فاتورة فرع آخر: ${get.s}`);
    const post = await call('POST', `/admin/inventory/purchase-invoices/${owner2.j.id}/post`, {}, scoped);
    assert.ok(post.s === 403 || post.s === 404, `ترحيل فاتورة فرع آخر: ${post.s}`);
    const list = await call('GET', '/admin/inventory/purchase-invoices', undefined, scoped);
    assert.ok(!(list.j as { id: string }[]).some((x) => x.id === owner2.j.id), 'القائمة تُظهر فرعًا آخر');
    const still = await c.prisma.purchaseInvoice.findUnique({ where: { id: owner2.j.id } });
    assert.equal(still?.status, 'DRAFT');
  });

  // ───────────── الوصفات ─────────────

  const recipe = (productId: string, lines: unknown[], H = A) => call('PUT', `/admin/inventory/recipes/${productId}`, { lines }, H);

  it('R1 وصفة المنتج: المدخلات الخاطئة 400 والمنتج الغريب 404 والتنظيف والتكلفة مع الهدر', async () => {
    const q = (itemId: string, quantity = '2', extra: Record<string, unknown> = {}) => ({ itemId, quantity, ...extra });
    assert.equal((await recipe(a.productId, [q(milk), q(milk)])).s, 400, 'مكوّن مكرر');
    assert.equal((await recipe(a.productId, [q(foreignItem)])).s, 400, 'صنف شركة أخرى');
    assert.equal((await recipe(a.productId, [q(milk, '2', { substitutes: [{ itemId: milk, quantity: '1' }] })])).s, 400, 'بديل هو المكوّن');
    assert.equal((await recipe(a.productId, [q(milk, '2', { substitutes: [{ itemId: beans, quantity: '1' }, { itemId: beans, quantity: '2' }] })])).s, 400, 'بديل مكرر');
    assert.equal((await recipe(a.productId, [q(milk, '2', { lossPct: '1001' })])).s, 400);
    assert.equal((await recipe(a.productId, [q(milk, '2', { lossPct: '-1' })])).s, 400);
    assert.equal((await recipe(randomUUID(), [q(milk)])).s, 404);
    assert.equal((await recipe(b.productId, [q(milk)])).s, 404, 'منتج شركة أخرى');
    assert.equal(await c.prisma.recipeLine.count({ where: { productId: { in: [a.productId, b.productId] } } }), 0, 'حُفظ شيء رغم الرفض');

    // الكميات الصفرية/السالبة تُسقط، والتكلفة بمتوسط المخزون مع الهدر
    const buy = await call('POST', '/admin/inventory/purchase-invoices', inv({ lines: [line(beans, { quantity: '10', unitPrice: '200' })] }), A);
    assert.equal((await call('POST', `/admin/inventory/purchase-invoices/${buy.j.id}/post`, {}, A)).s, 201);
    const ok = await recipe(a.productId, [q(beans, '2.5', { lossPct: '10' }), q(milk, '0'), q(milk, '-4')]);
    assert.equal(ok.s, 200, JSON.stringify(ok.j));
    assert.equal(ok.j.lines.length, 1, 'سطر بكمية صفر/سالبة لم يُسقط');
    assert.equal(ok.j.lines[0].itemId, beans);
    assert.equal(ok.j.cost, 550, '200 × 2.5 × 1.10');

    const list = await call('GET', '/admin/inventory/recipes', undefined, A);
    assert.ok((list.j as { productId: string }[]).some((r) => r.productId === a.productId));
    assert.ok(!(list.j as { productId: string }[]).some((r) => r.productId === b.productId), 'وصفة شركة أخرى ظهرت');

    const clear = await recipe(a.productId, []);
    assert.equal(clear.s, 200);
    assert.equal(clear.j.lines.length, 0);
    assert.equal(clear.j.cost, 0);
  });

  it('R2 الصلاحية: بلا recipes.manage لا يقرأ ولا يعدّل الوصفات', async () => {
    const u = await userWith(['inventory.items']);
    assert.equal((await call('GET', '/admin/inventory/recipes', undefined, u)).s, 403);
    assert.equal((await recipe(a.productId, [], u)).s, 403);
    const m = await userWith(['inventory.items', 'recipes.manage']);
    assert.equal((await call('GET', '/admin/inventory/recipes', undefined, m)).s, 200);
  });

  it('R3 وصفة الإضافة: مكرر/استبدال نفسه/استبدال مرتين 400، وإضافة غريبة 404، والحفظ يستبدل', async () => {
    const g = await c.prisma.modifierGroup.create({ data: { companyId: a.companyId, name: `مجموعة ${a.tag}` } });
    const m = await c.prisma.modifier.create({ data: { groupId: g.id, name: 'شوت إضافي', price: 300 } });
    const gb = await c.prisma.modifierGroup.create({ data: { companyId: b.companyId, name: `مجموعة ب ${b.tag}` } });
    const mb = await c.prisma.modifier.create({ data: { groupId: gb.id, name: 'إضافة ب', price: 100 } });
    const put = (id: string, lines: unknown[], H = A) => call('PUT', `/admin/inventory/modifier-recipes/${id}`, { lines }, H);

    assert.equal((await put(m.id, [{ itemId: beans, quantity: '18' }, { itemId: beans, quantity: '5' }])).s, 400, 'صنف مكرر');
    assert.equal((await put(m.id, [{ itemId: beans, replacesItemId: beans }])).s, 400, 'استبدال نفسه');
    assert.equal((await put(m.id, [{ itemId: beans, replacesItemId: milk }, { itemId: foreignItem, replacesItemId: milk }])).s, 400, 'نفس المكوّن مستبدَل مرتين');
    assert.equal((await put(m.id, [{ itemId: foreignItem, quantity: '1' }])).s, 400, 'صنف شركة أخرى');
    assert.equal((await put(mb.id, [{ itemId: beans, quantity: '1' }])).s, 404, 'إضافة شركة أخرى');
    assert.equal((await put(randomUUID(), [])).s, 404);
    assert.equal(await c.prisma.modifierRecipeLine.count({ where: { modifierId: { in: [m.id, mb.id] } } }), 0);

    assert.equal((await put(m.id, [{ itemId: beans, quantity: '18' }])).s, 200);
    assert.equal((await put(m.id, [{ itemId: milk, quantity: '30' }, { itemId: beans, quantity: '0' }])).s, 200);
    const rows = await c.prisma.modifierRecipeLine.findMany({ where: { modifierId: m.id } });
    assert.equal(rows.length, 1, 'الحفظ يستبدل لا يضيف');
    assert.equal(rows[0].itemId, milk);

    const all = await call('GET', '/admin/inventory/modifier-recipes', undefined, A);
    assert.ok((all.j as { modifierId: string }[]).some((x) => x.modifierId === m.id));
    assert.ok(!(all.j as { modifierId: string }[]).some((x) => x.modifierId === mb.id), 'إضافة شركة أخرى ظهرت');
  });
});
