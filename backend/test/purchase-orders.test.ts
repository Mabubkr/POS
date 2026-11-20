/**
 * أوامر الشراء للفروع: المورّد يوصّل البيض مباشرة لكل فرع، والفرع يعدّل كميته قبل الموعد ويستلم على الآيباد،
 * ثم تصدر فاتورة المورد من المستلم فتُقفل «بضاعة بانتظار الفاتورة» دون إدخال المخزون مرتين.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';

describe('أوامر الشراء للفروع', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let eggs: string, supplier: string, po: string;

  const level = async (branchId: string) => {
    const l = await c.prisma.stockLevel.findUnique({ where: { itemId_branchId: { itemId: eggs, branchId } } });
    return { qty: Number(l?.quantity ?? 0), value: Math.round(Number(l?.value ?? 0)) };
  };
  const balance = async (acc: string) => {
    const ls = await c.prisma.journalLine.findMany({ where: { account: acc, entry: { companyId: f.companyId } } });
    return ls.reduce((s, l) => s + Number(l.debit) - Number(l.credit), 0);
  };

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    const it = await call('POST', '/admin/inventory/items', { name: `بيض ${f.tag}`, type: 'RAW', baseUnit: 'حبة', storageUnit: 'طبق', storageFactor: '30', supplyMode: 'SUPPLIER', shelfLifeDays: 14 }, O);
    assert.equal(it.s, 201, JSON.stringify(it.j));
    eggs = it.j.id;
    const s = await call('POST', '/admin/inventory/suppliers', { name: `مزرعة ${f.tag}` }, O);
    assert.equal(s.s, 201, JSON.stringify(s.j));
    supplier = s.j.id;
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('المشتريات ترسل أمرًا بأسطر لكل فرع، والكاشير يرى سطر فرعه فقط ويعدّله قبل الموعد', async () => {
    const r = await call('POST', '/admin/supply/purchase-orders', {
      supplierId: supplier, deliveryDate: new Date().toISOString().slice(0, 10), adjustUntil: new Date(Date.now() + 3600_000).toISOString(), send: true,
      lines: [
        { branchId: f.branchId, itemId: eggs, quantity: '300', unitPrice: '50' },
        { branchId: f.branch2Id, itemId: eggs, quantity: '150', unitPrice: '50' },
      ],
    }, O);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.match(r.j.number, /^PO-/);
    assert.equal(r.j.status, 'SENT');
    po = r.j.id;

    const s = await call('GET', '/sync/supply', undefined, f.deviceHeaders);
    const d = s.j.deliveries.find((x: { id: string }) => x.id === po);
    assert.equal(d.lines.length, 1, 'سطر الفرع وحده');
    assert.equal(d.canAdjust, true);
    const adj = await call('POST', `/sync/supply/deliveries/${po}/adjust`, { userId: f.ownerId, lines: [{ lineId: d.lines[0].id, quantity: '240' }] }, f.deviceHeaders);
    assert.equal(adj.s, 200, JSON.stringify(adj.j));
    assert.equal(Number(adj.j.lines[0].quantity), 240);
  });

  it('الاستلام: الفرق يحتاج سببًا، والمستلم يدخل رصيد الفرع بسعر الأمر دائنًا «بانتظار الفاتورة»', async () => {
    const d = (await call('GET', '/sync/supply', undefined, f.deviceHeaders)).j.deliveries.find((x: { id: string }) => x.id === po);
    const line = d.lines[0].id;
    const bad = await call('POST', `/sync/supply/deliveries/${po}/receive`, { userId: f.ownerId, lines: [{ lineId: line, receivedQty: '230' }] }, f.deviceHeaders);
    assert.equal(bad.s, 400);
    assert.match(bad.j.message, /سبب الفرق/);
    const ok = await call('POST', `/sync/supply/deliveries/${po}/receive`, {
      userId: f.ownerId, lines: [{ lineId: line, receivedQty: '230', shortReason: 'طبق ناقص' }],
    }, f.deviceHeaders);
    assert.equal(ok.s, 200, JSON.stringify(ok.j));
    assert.ok(ok.j.lines[0].expiryDate, 'الصلاحية من مدة الصنف');
    assert.equal(ok.j.status, 'SENT', 'الفرع الثاني لم يستلم');
    assert.deepEqual(await level(f.branchId), { qty: 230, value: 11500 });
    assert.equal(await balance('2150'), -11500);
    assert.equal((await call('POST', `/sync/supply/deliveries/${po}/adjust`, { userId: f.ownerId, lines: [{ lineId: line, quantity: '10' }] }, f.deviceHeaders)).s, 409);
  });

  it('فاتورة المورد من المستلم: تُقفل «بانتظار الفاتورة» ولا يدخل المخزون مرتين، وفرق السعر فرق تكلفة', async () => {
    const inv = await call('POST', `/admin/supply/purchase-orders/${po}/invoice`, { supplierInvoiceNo: 'F-77', date: new Date().toISOString() }, O);
    assert.equal(inv.s, 201, JSON.stringify(inv.j));
    assert.equal(inv.j.invoices.length, 1, 'الفرع المستلم وحده');
    assert.equal((await call('POST', `/admin/supply/purchase-orders/${po}/invoice`, { date: new Date().toISOString() }, O)).s, 400, 'لا تُكرر المسودة');

    const posted = await call('POST', `/admin/inventory/purchase-invoices/${inv.j.invoices[0].id}/post`, {}, O);
    assert.ok(posted.s < 300, JSON.stringify(posted.j));
    assert.deepEqual(await level(f.branchId), { qty: 230, value: 11500 }, 'لا إدخال ثانٍ');
    assert.equal(await balance('2150'), 0);
    assert.equal(await balance('2100'), -13225, 'المورد بالضريبة');

    // الفرع الثاني يستلم من اللوحة فيكتمل الأمر
    const o = await call('GET', `/admin/supply/purchase-orders/${po}`, undefined, O);
    const l2 = o.j.lines.find((l: { branchId: string }) => l.branchId === f.branch2Id);
    const r2 = await call('POST', `/admin/supply/purchase-orders/${po}/receive`, { branchId: f.branch2Id, lines: [{ lineId: l2.id, receivedQty: '150' }] }, O);
    assert.equal(r2.s, 201, JSON.stringify(r2.j));
    assert.equal(r2.j.status, 'RECEIVED');
    assert.equal((await call('POST', `/admin/supply/purchase-orders/${po}/cancel`, {}, O)).s, 409);
  });

  it('أمر دوري: نسخ مرسلة لأيام قادمة بالكميات نفسها', async () => {
    const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
    const r = await call('POST', `/admin/supply/purchase-orders/${po}/repeat`, { dates: [day(1), day(2)] }, O);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal(r.j.created.length, 2);
    const list = await call('GET', `/admin/supply/purchase-orders?from=${day(1)}&to=${day(2)}`, undefined, O);
    assert.equal(list.j.length, 2);
    assert.ok(list.j.every((x: { status: string; branches: number }) => x.status === 'SENT' && x.branches === 2));
  });
});
