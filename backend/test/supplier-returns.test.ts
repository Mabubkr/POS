/**
 * دفعات الموردين ومرتجعات المشتريات (specs/coverage-map.md، البند P0 رقم 1 و2):
 * القيود متوازنة وبالحسابات الصحيحة، كشف حساب المورد يطابق القيود، المرتجع لا يتجاوز المتبقي،
 * مجموع المرتجعات الجزئية يساوي الفاتورة بلا كسور ضائعة، والترحيل مرة واحدة حتى مع الطلب المتزامن.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';

describe('دفعات الموردين ومرتجعات المشتريات', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let item: string, supplier: string;

  const day = new Date().toISOString();
  const lines = async (refType: string, refId: string) =>
    (await c.prisma.journalLine.findMany({ where: { entry: { refType, refId } } })).map((l) => ({
      account: l.account, debit: Number(l.debit), credit: Number(l.credit),
    }));
  const net = (ls: { account: string; debit: number; credit: number }[], account: string) =>
    ls.filter((l) => l.account === account).reduce((s, l) => s + l.debit - l.credit, 0);
  const onHand = async () =>
    Number((await c.prisma.stockLevel.findFirst({ where: { branchId: f.branchId, itemId: item } }))?.quantity ?? 0);

  /** فاتورة مرحّلة: qty وحدة أساس بسعر unitPrice هللة وضريبة 15% */
  async function postedInvoice(qty: string, unitPrice = '1000') {
    const inv = await call('POST', '/admin/inventory/purchase-invoices', {
      supplierId: supplier, branchId: f.branchId, date: day,
      lines: [{ itemId: item, quantity: qty, unit: 'BASE', unitPrice, taxRateBp: 1500 }],
    }, O);
    assert.equal(inv.s, 201, JSON.stringify(inv.j));
    const p = await call('POST', `/admin/inventory/purchase-invoices/${inv.j.id}/post`, {}, O);
    assert.equal(p.s, 201, JSON.stringify(p.j));
    const full = (await call('GET', `/admin/inventory/purchase-invoices/${inv.j.id}`, undefined, O)).j;
    return full as { id: string; total: number; subtotal: number; vatAmount: number; lines: { id: string }[] };
  }
  const makeReturn = (invoiceId: string, invoiceLineId: string, baseQty: string, h = O) =>
    call('POST', `/admin/inventory/purchase-invoices/${invoiceId}/returns`, { date: day, reason: 'تالف', lines: [{ invoiceLineId, baseQty }] }, h);
  const balanceOf = async () => (await call('GET', `/admin/inventory/suppliers/${supplier}/statement`, undefined, O)).j.balance as number;

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    const it = await call('POST', '/admin/inventory/items', { name: `دقيق ${f.tag}`, type: 'RAW', baseUnit: 'جم' }, O);
    assert.equal(it.s, 201, JSON.stringify(it.j));
    item = it.j.id;
    const s = await call('POST', '/admin/inventory/suppliers', { name: `مورد ${f.tag}` }, O);
    assert.equal(s.s, 201, JSON.stringify(s.j));
    supplier = s.j.id;
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('S1: السداد قيد متوازن (مدين المورد / دائن النقدية) ويخفض رصيد المورد بالمبلغ نفسه', async () => {
    const inv = await postedInvoice('10'); // 10 × 1000 + ضريبة 15% = 11500
    assert.equal(inv.total, 11500);
    assert.equal(await balanceOf(), 11500);

    const pay = await call('POST', '/admin/inventory/supplier-payments', { supplierId: supplier, date: day, amount: 4000, method: 'BANK', reference: 'TR-1' }, O);
    assert.equal(pay.s, 201, JSON.stringify(pay.j));
    const ls = await lines('SUPPLIER_PAYMENT', pay.j.id);
    assert.equal(net(ls, '2100'), 4000, 'مدين حساب الموردين');
    assert.equal(net(ls, '1100'), -4000, 'دائن النقدية');
    assert.equal(ls.reduce((s, l) => s + l.debit, 0), ls.reduce((s, l) => s + l.credit, 0));
    assert.equal(await balanceOf(), 7500);

    const st = (await call('GET', `/admin/inventory/suppliers/${supplier}/statement`, undefined, O)).j;
    assert.deepEqual(st.lines.map((l: { type: string }) => l.type).sort(), ['INVOICE', 'PAYMENT']);
  });

  it('S2: مبلغ غير صالح يُرفض: صفر، سالب، كسر هللة، طريقة دفع مجهولة', async () => {
    for (const body of [{ amount: 0 }, { amount: -100 }, { amount: 10.5 }, { amount: 100, method: 'CHEQUE' }]) {
      const r = await call('POST', '/admin/inventory/supplier-payments', { supplierId: supplier, date: day, method: 'CASH', ...body }, O);
      assert.equal(r.s, 400, `${JSON.stringify(body)} → ${r.s} ${JSON.stringify(r.j)}`);
    }
    assert.equal(await balanceOf(), 7500, 'لا قيد من الطلبات المرفوضة');
  });

  it('S3: مورد منشأة أخرى → 404 ولا قيد في أي منشأة', async () => {
    const os = await call('POST', '/admin/inventory/suppliers', { name: `مورد غريب ${other.tag}` }, bearer(other.ownerToken));
    const r = await call('POST', '/admin/inventory/supplier-payments', { supplierId: os.j.id, date: day, amount: 1000, method: 'CASH' }, O);
    assert.equal(r.s, 404, JSON.stringify(r.j));
    const stray = await c.prisma.supplierPayment.count({ where: { supplierId: os.j.id } });
    assert.equal(stray, 0);
  });

  it('S4: السداد يحتاج inventory.payments، والترحيل يحتاج inventory.post', async () => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `مشتريات ${f.tag}`, permissions: ['inventory.purchases'] } });
    const u = await c.prisma.user.create({ data: { companyId: f.companyId, roleId: role.id, name: 'مشتريات', email: `pur.${f.tag}@test.local`, passwordHash: 'x' } });
    const P = bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: ['inventory.purchases'], tv: u.tokenVersion }));
    const pay = await call('POST', '/admin/inventory/supplier-payments', { supplierId: supplier, date: day, amount: 100, method: 'CASH' }, P);
    assert.equal(pay.s, 403);

    const inv = await call('POST', '/admin/inventory/purchase-invoices', {
      supplierId: supplier, branchId: f.branchId, date: day, lines: [{ itemId: item, quantity: '1', unit: 'BASE', unitPrice: '1000', taxRateBp: 1500 }],
    }, P);
    assert.equal(inv.s, 201, JSON.stringify(inv.j));
    assert.equal((await call('POST', `/admin/inventory/purchase-invoices/${inv.j.id}/post`, {}, P)).s, 403);
  });

  it('R1: لا مرتجع من فاتورة غير مرحّلة، ولا كمية فوق المتبقي، ولا بلا أسطر', async () => {
    const draft = await call('POST', '/admin/inventory/purchase-invoices', {
      supplierId: supplier, branchId: f.branchId, date: day, lines: [{ itemId: item, quantity: '5', unit: 'BASE', unitPrice: '1000', taxRateBp: 1500 }],
    }, O);
    const dl = (await call('GET', `/admin/inventory/purchase-invoices/${draft.j.id}`, undefined, O)).j.lines[0].id;
    assert.equal((await makeReturn(draft.j.id, dl, '1')).s, 400, 'فاتورة مسودة');

    const inv = await postedInvoice('5');
    assert.equal((await makeReturn(inv.id, inv.lines[0].id, '5.0001')).s, 400, 'فوق المشتراة');
    assert.equal((await makeReturn(inv.id, inv.lines[0].id, '0')).s, 400, 'كمية صفر');
    const empty = await call('POST', `/admin/inventory/purchase-invoices/${inv.id}/returns`, { date: day, lines: [] }, O);
    assert.equal(empty.s, 400);
  });

  it('R2: ترحيل المرتجع: قيد متوازن يعكس الفاتورة، المخزون ينقص، وكشف المورد يطابق', async () => {
    const inv = await postedInvoice('10');
    const before = await onHand();
    const balBefore = await balanceOf();
    const ret = await makeReturn(inv.id, inv.lines[0].id, '4');
    assert.equal(ret.s, 201, JSON.stringify(ret.j));
    const posted = await call('POST', `/admin/inventory/purchase-returns/${ret.j.id}/post`, {}, O);
    assert.equal(posted.s, 201, JSON.stringify(posted.j));
    assert.equal(posted.j.status, 'POSTED');

    // 4 من 10 → 4000 + ضريبة 600
    assert.equal(posted.j.subtotal, 4000);
    assert.equal(posted.j.vatAmount, 600);
    assert.equal(posted.j.total, 4600);
    const ls = await lines('PURCHASE_RETURN', ret.j.id);
    assert.equal(ls.reduce((s, l) => s + l.debit, 0), ls.reduce((s, l) => s + l.credit, 0), 'القيد متوازن');
    assert.equal(net(ls, '2100'), 4600, 'مدين المورد بالمبلغ مع الضريبة');
    assert.equal(net(ls, '1410'), -600, 'دائن ضريبة المدخلات');
    assert.equal(await onHand(), before - 4);
    assert.equal(await balanceOf(), balBefore - 4600);

    const line = await c.prisma.purchaseInvoiceLine.findUniqueOrThrow({ where: { id: inv.lines[0].id } });
    assert.equal(Number(line.returnedBaseQty), 4);
  });

  it('R3: مرتجعات جزئية متتالية مجموعها يساوي الفاتورة تمامًا (بلا كسور ضائعة)، وما بعدها مرفوض', async () => {
    const inv = await postedInvoice('3', '3333'); // قيمة لا تقبل القسمة على 3 بلا كسر
    const balBefore = await balanceOf();
    let sub = 0, vat = 0;
    for (const q of ['1', '1', '1']) {
      const ret = await makeReturn(inv.id, inv.lines[0].id, q);
      assert.equal(ret.s, 201, JSON.stringify(ret.j));
      const p = await call('POST', `/admin/inventory/purchase-returns/${ret.j.id}/post`, {}, O);
      assert.equal(p.s, 201, JSON.stringify(p.j));
      sub += p.j.subtotal;
      vat += p.j.vatAmount;
    }
    assert.equal(sub, inv.subtotal, `مجموع مبالغ المرتجعات ${sub} ≠ فاتورة ${inv.subtotal}`);
    assert.equal(vat, inv.vatAmount, `مجموع الضريبة ${vat} ≠ ${inv.vatAmount}`);
    assert.equal(await balanceOf(), balBefore - inv.total, 'رصيد المورد رجع لما قبل الفاتورة');
    assert.equal((await makeReturn(inv.id, inv.lines[0].id, '0.0001')).s, 400, 'لا متبقي');
  });

  it('R4: الترحيل مرة واحدة: الثاني 400، والطلبان المتزامنان ينجح واحد فقط ولا يتكرر القيد', async () => {
    const inv = await postedInvoice('4');
    const a = await makeReturn(inv.id, inv.lines[0].id, '2');
    const first = await call('POST', `/admin/inventory/purchase-returns/${a.j.id}/post`, {}, O);
    assert.equal(first.s, 201);
    assert.equal((await call('POST', `/admin/inventory/purchase-returns/${a.j.id}/post`, {}, O)).s, 400);

    const b = await makeReturn(inv.id, inv.lines[0].id, '2');
    const both = await Promise.all([1, 2].map(() => call('POST', `/admin/inventory/purchase-returns/${b.j.id}/post`, {}, O)));
    assert.deepEqual(both.map((r) => r.s).sort(), [201, 400], JSON.stringify(both.map((r) => r.j)));
    const entries = await c.prisma.journalEntry.count({ where: { refType: 'PURCHASE_RETURN', refId: b.j.id } });
    assert.equal(entries, 1);
  });

  it('R5: المسودة تُحذف والمرحّل لا يُحذف', async () => {
    const inv = await postedInvoice('2');
    const d = await makeReturn(inv.id, inv.lines[0].id, '1');
    assert.equal((await call('DELETE', `/admin/inventory/purchase-returns/${d.j.id}`, undefined, O)).s, 200);
    const p = await makeReturn(inv.id, inv.lines[0].id, '1');
    await call('POST', `/admin/inventory/purchase-returns/${p.j.id}/post`, {}, O);
    assert.equal((await call('DELETE', `/admin/inventory/purchase-returns/${p.j.id}`, undefined, O)).s, 400);
  });

  it('R6: مرتجع من منشأة أخرى → 404، والقائمة لا تعرض مرتجعات المنشآت الأخرى', async () => {
    const inv = await postedInvoice('2');
    const x = await makeReturn(inv.id, inv.lines[0].id, '1', bearer(other.ownerToken));
    assert.equal(x.s, 404, JSON.stringify(x.j));
    const mine = await makeReturn(inv.id, inv.lines[0].id, '1');
    assert.equal((await call('POST', `/admin/inventory/purchase-returns/${mine.j.id}/post`, {}, bearer(other.ownerToken))).s, 404);
    const theirs = (await call('GET', '/admin/inventory/purchase-returns', undefined, bearer(other.ownerToken))).j;
    assert.equal(theirs.length, 0);
  });

  it('R7: مرتجع أكبر مما بقي في المخزن بعد الاستهلاك لا يترك مخزونًا سالبًا', async () => {
    const inv = await postedInvoice('6');
    const have = await onHand();
    // استهلاك مباشر من المخزون يترك أقل من الكمية المراد إرجاعها
    await c.prisma.stockLevel.updateMany({ where: { branchId: f.branchId, itemId: item }, data: { quantity: 1 } });
    const ret = await makeReturn(inv.id, inv.lines[0].id, '5');
    assert.equal(ret.s, 201, JSON.stringify(ret.j));
    const p = await call('POST', `/admin/inventory/purchase-returns/${ret.j.id}/post`, {}, O);
    const left = await onHand();
    assert.ok(p.s >= 400 || left >= 0, `رُحّل مرتجع 5 والمتاح 1 ← الرصيد ${left} (كان ${have})`);
  });
});
