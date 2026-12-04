/**
 * استيراد المبيعات التاريخية: الفواتير تُجمع برقمها، والمجاميع بمعادلة الكاشير، والصنف المجهول يُنشأ مخفيًا،
 * والأيام تُغلق وتُلخَّص للتقارير، ولا يُرسل شيء للهيئة، وإعادة الملف لا تكرر، ويوم له مبيعات فعلية يُرفض.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, paidOrder, seed, shift, startApp } from './helpers';

describe('استيراد المبيعات التاريخية', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  const branchName = 'الفرع الأول';

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    await c.prisma.branch.update({ where: { id: f.branchId }, data: { name: branchName, code: `B1${f.tag}`.slice(0, 20) } });
    await c.prisma.product.update({ where: { id: f.productId }, data: { name: 'لاتيه', sku: 'LAT-1' } });
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  const rows = [
    // فاتورة 1001: صنفان (أحدهما بالرمز) وخصم 1 ريال، شبكة
    { invoice: 'F-1001', branch: branchName, createdAt: '2026-01-10 21:15', product: 'لاتيه', quantity: '2', unitPrice: '11.50', discount: '1', payment: 'مدى', type: 'سفري' },
    { invoice: 'F-1001', branch: branchName, createdAt: '2026-01-10 21:15', product: 'كيك قديم', sku: 'OLD-9', quantity: '1', unitPrice: '23' },
    // فاتورة 1002 بعد منتصف الليل: يوم العمل السابق (القطع 4 فجرًا)
    { invoice: 'F-1002', branch: branchName, createdAt: '11/01/2026 01:30', product: 'لاتيه', quantity: '1', unitPrice: '11.50', payment: 'نقدي' },
    // فاتورة ملغاة
    { invoice: 'F-1003', branch: branchName, createdAt: '2026-01-10 22:00', product: 'لاتيه', quantity: '1', unitPrice: '11.50', status: 'ملغاة' },
    // أخطاء: فرع مجهول، وفاتورة بسطر خاطئ لا تُستورد ناقصة
    { invoice: 'F-1004', branch: 'فرع غير موجود', createdAt: '2026-01-10 10:00', product: 'لاتيه', quantity: '1', unitPrice: '11.50' },
    { invoice: 'F-1005', branch: branchName, createdAt: '2026-01-10 10:00', product: 'لاتيه', quantity: '1', unitPrice: '11.50' },
    { invoice: 'F-1005', branch: branchName, createdAt: '2026-01-10 10:00', product: 'لاتيه', quantity: '1.5', unitPrice: '11.50' },
  ];

  it('يستورد الفواتير الصحيحة بمجاميع متسقة ويرفض الخاطئة بسطرها', async () => {
    const r = await call('POST', '/admin/import/sales', { rows }, O);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal(r.j.created, 3);
    assert.deepEqual(r.j.errors.map((e: { row: number }) => e.row), [6, 7, 8]);
    assert.match(r.j.errors[0].message, /الفرع/);

    const o = await c.prisma.order.findFirstOrThrow({ where: { importRef: 'F-1001' }, include: { items: true, payments: true } });
    // 2×11.50 + 23 = 46.00، خصم 1 = 45.00 شامل؛ الضريبة 45×15/115
    assert.deepEqual([o.total, o.vatAmount, o.subtotal, o.status, o.type, o.zatcaStatus, o.importedFrom], [4500, 587, 3913, 'PAID', 'TAKEAWAY', 'REPORTED', 'FOODICS']);
    assert.equal(o.discount, Math.round(2300 / 1.15) + Math.round(2300 / 1.15) - 3913);
    assert.deepEqual(o.payments.map((p) => [p.method, p.amount]), [['CARD', 4500]]);
    assert.equal(o.items.find((i) => i.nameSnapshot === 'لاتيه')!.productId, f.productId);
    const old = await c.prisma.product.findFirstOrThrow({ where: { companyId: f.companyId, sku: 'OLD-9' } });
    assert.deepEqual([old.isActive, old.menuHidden, old.name], [false, true, 'كيك قديم']);
    assert.ok(o.postedAt, 'لا ترحيل مخزون أو قيود لاحقًا');

    const late = await c.prisma.order.findFirstOrThrow({ where: { importRef: 'F-1002' } });
    assert.equal(late.businessDate.toISOString().slice(0, 10), '2026-01-10', 'بعد منتصف الليل يتبع يوم العمل السابق');
    const voided = await c.prisma.order.findFirstOrThrow({ where: { importRef: 'F-1003' }, include: { payments: true } });
    assert.deepEqual([voided.status, voided.payments.length], ['VOIDED', 0]);
    assert.equal(await c.prisma.zatcaDocument.count({ where: { orderId: { in: [o.id, late.id] } } }), 0);
  });

  it('اليوم مغلق ومُلخّص للتقارير، وإعادة الملف لا تكرر', async () => {
    const day = await c.prisma.businessDay.findFirstOrThrow({ where: { branchId: f.branchId, date: new Date('2026-01-10T00:00:00Z') } });
    assert.equal(day.status, 'CLOSED');
    assert.ok(day.rolledAt);
    const sum = await c.prisma.salesDayOrder.aggregate({ where: { branchId: f.branchId, businessDate: new Date('2026-01-10T00:00:00Z'), s: 1 }, _sum: { total: true, cnt: true } });
    assert.deepEqual([Number(sum._sum.total), Number(sum._sum.cnt)], [4500 + 1150, 2]);

    const again = await call('POST', '/admin/import/sales', { rows: rows.slice(0, 4) }, O);
    assert.deepEqual([again.j.created, again.j.updated, again.j.errors.length], [0, 3, 0]);
    assert.equal(await c.prisma.order.count({ where: { companyId: f.companyId, importedFrom: 'FOODICS' } }), 3);
  });

  it('يوم له مبيعات فعلية في النظام الجديد يُرفض', async () => {
    const s = shift(f);
    const p = await call('POST', '/sync/push', { shifts: [s], orders: [paidOrder(f, s.id)] }, f.deviceHeaders);
    assert.equal(p.s, 200, JSON.stringify(p.j));
    const live = await c.prisma.order.findFirstOrThrow({ where: { companyId: f.companyId, importedFrom: null } });
    const at = live.businessDate.toISOString().slice(0, 10);
    const r = await call('POST', '/admin/import/sales', { rows: [{ invoice: 'F-2001', branch: branchName, createdAt: new Date(live.createdAt.getTime() + 3 * 3600_000).toISOString().slice(0, 16).replace('T', ' '), businessDate: at, product: 'لاتيه', quantity: '1', unitPrice: '11.50' }] }, O);
    assert.equal(r.j.created, 0);
    assert.match(r.j.errors[0].message, /له مبيعات في النظام الجديد/);
  });

  it('ملف «تصدير الطلبات» من فودكس: فاتورة بمجاميعها، والمرتجع يُربط بأصله، وغير المكتمل يُرفض', async () => {
    const day = '2026-02-05';
    const r = await call('POST', '/admin/import/sales', {
      rows: [
        { invoice: 'R-1', branch: 'B99', branchName: branchName, createdAt: `${day} 10:00:00`, businessDate: day, type: 'Dine In', status: 'Done', orderSubtotal: '57.50', orderDiscount: '0', orderTaxes: '7.50' },
        { invoice: 'R-2', branch: 'B99', branchName: branchName, createdAt: `${day} 11:00:00`, businessDate: day, type: 'Pickup', status: 'Returned', originalInvoice: 'R-1', orderSubtotal: '-57.50', orderTaxes: '-7.50' },
        { invoice: 'R-3', branch: 'B99', branchName: branchName, createdAt: `${day} 12:00:00`, status: 'Declined', orderSubtotal: '10' },
      ],
    }, O);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal(r.j.created, 2);
    assert.match(r.j.errors[0].message, /لم تكتمل/);
    const o = await c.prisma.order.findFirstOrThrow({ where: { importRef: 'R-1' }, include: { items: true, payments: true } });
    assert.deepEqual([o.total, o.vatAmount, o.subtotal, o.type, o.status], [5750, 750, 5000, 'DINE_IN', 'PAID']);
    assert.deepEqual(o.payments.map((p) => [p.method, p.amount]), [['OTHER', 5750]]);
    assert.equal(o.items[0].nameSnapshot, 'مبيعات النظام السابق');
    const ret = await c.prisma.order.findFirstOrThrow({ where: { importRef: 'R-2' } });
    assert.deepEqual([ret.status, ret.total, ret.refundOfId], ['REFUNDED', 5750, o.id]);
    // صافي اليوم صفر: البيع والمرتجع
    const sum = await c.prisma.salesDayOrder.findMany({ where: { branchId: f.branchId, businessDate: new Date(`${day}T00:00:00Z`) } });
    assert.equal(sum.reduce((t, x) => t + x.s * Number(x.total), 0), 0);
  });

  it('فترة مقفلة لا تُستورد فيها مبيعات، والمرتجع الذي رُفض أصله لا يُسقط الملف', async () => {
    await c.prisma.periodClose.create({ data: {
      companyId: f.companyId, branchId: f.branchId, month: '2025-11', periodStart: new Date('2025-10-31T21:00:00Z'), periodEnd: new Date('2025-11-30T21:00:00Z'),
      closedById: f.ownerId, snapshot: {},
    } });
    const r = await call('POST', '/admin/import/sales', {
      rows: [
        { invoice: 'P-1', branch: branchName, createdAt: '2025-11-10 10:00', status: 'Done', orderSubtotal: '23', orderTaxes: '3' },
        { invoice: 'P-2', branch: branchName, createdAt: '2025-12-02 10:00', status: 'Returned', originalInvoice: 'P-1', orderSubtotal: '-23', orderTaxes: '-3' },
      ],
    }, O);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal(r.j.created, 1);
    assert.match(r.j.errors[0].message, /فترة مقفلة/);
    const ret = await c.prisma.order.findFirstOrThrow({ where: { importRef: 'P-2' } });
    assert.equal(ret.refundOfId, null);
    await c.prisma.periodClose.deleteMany({ where: { branchId: f.branchId, month: '2025-11' } });
  });
});
