/**
 * ت-01 / ت-02 / ن-05: تطابق الأرقام بين الكاشير والخادم والتقارير.
 *
 * العيّنة الثابتة (400 طلب) يولّدها اختبار الكاشير بحساباته نفسها
 * (cashier_app/test/money_property_test.dart → test/fixtures/random_orders.json).
 * هنا تُرسل عبر المزامنة كما يرسلها الجهاز، ويُشترط:
 *   • لا يُرفض أي طلب (الخادم والكاشير متفقان على كل معادلة)،
 *   • المحفوظ = المُرسل لآخر هللة،
 *   • تقارير الملخص والفواتير والأصناف وطرق الدفع والكاشير = مجاميع العيّنة.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { rollupDays } from '../src/reports/rollup';
import { bearer, cleanup, client, Ctx, Fixture, sameBusinessDayAgo, seed, shift, startApp } from './helpers';

interface Line { productId: string; quantity: number; unitPrice: number; lineTotal: number; taxRateBp: number; modifiers: { id: string }[] }
interface Pay { method: string; tenderId?: string; amount: number; tendered?: number }
interface Order {
  id?: string;
  orderNumber: number; type: string; subtotal: number; discount: number; vatAmount: number; total: number;
  discountById?: string; items: Line[]; payments: Pay[]; [k: string]: unknown;
}
const fixture = JSON.parse(readFileSync(join(__dirname, '..', '..', 'cashier_app', 'test', 'fixtures', 'random_orders.json'), 'utf8')) as {
  catalog: { id: string; name: string; price: number; taxRateBp: number; sizeName?: string }[];
  modifiers: { id: string; name: string; price: number }[];
  tenders: { id: string; code: string; kind: string }[];
  orders: Order[];
};

const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);

describe('تطابق الأرقام: عيّنة الكاشير ← المزامنة ← التقارير', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  const sent: Order[] = [];
  const productMap = new Map<string, string>();

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);

    // المنيو نفسه بمعرّفات المنشأة
    for (const p of fixture.catalog) {
      const row = await c.prisma.product.create({ data: { companyId: f.companyId, categoryId: f.categoryId, name: p.name, price: p.price, taxRateBp: p.taxRateBp, sizeName: p.sizeName } });
      productMap.set(p.id, row.id);
    }
    const group = await c.prisma.modifierGroup.create({ data: { companyId: f.companyId, name: 'إضافات', maxSelect: 4 } });
    const modMap = new Map<string, string>();
    for (const m of fixture.modifiers) modMap.set(m.id, (await c.prisma.modifier.create({ data: { groupId: group.id, name: m.name, price: m.price } })).id);

    const s = shift(f, sameBusinessDayAgo(3 * 3600_000));
    const first = await call('POST', '/sync/push', { shifts: [s], orders: [] }, f.deviceHeaders);
    assert.ok(first.s < 300, JSON.stringify(first.j));
    const tenders = await c.prisma.tender.findMany({ where: { companyId: f.companyId } });
    const tenderOf = (id?: string) => {
      const code = fixture.tenders.find((t) => t.id === id)?.code;
      return tenders.find((t) => t.code === code)?.id;
    };

    // معرّفات جديدة لكل تشغيل، والأوقات في يوم العمل الحالي
    for (const o of fixture.orders) {
      const at = sameBusinessDayAgo(Math.floor(Math.random() * 2 * 3600_000));
      sent.push({
        ...o,
        id: randomUUID(), shiftId: s.id, userId: f.ownerId, createdAt: at, paidAt: at,
        ...(o.discountById ? { discountById: f.ownerId } : {}),
        items: o.items.map((i) => ({
          ...i, id: randomUUID(), productId: productMap.get(i.productId)!,
          modifiers: i.modifiers.map((m) => ({ ...m, id: modMap.get(m.id)! })),
        })),
        payments: o.payments.map((p) => {
          const tenderId = tenderOf(p.tenderId);
          const { name: _n, ...rest } = p as Pay & { name?: string };
          return { ...rest, id: randomUUID(), createdAt: at, ...(tenderId ? { tenderId } : { tenderId: undefined }) };
        }),
      });
    }
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('الـ400 طلب تُقبل كلها، والمحفوظ يطابق المرسل لآخر هللة', async () => {
    const rejected: string[] = [];
    for (let i = 0; i < sent.length; i += 100) {
      const r = await call('POST', '/sync/push', { shifts: [], orders: sent.slice(i, i + 100) }, f.deviceHeaders);
      assert.ok(r.s < 300, JSON.stringify(r.j).slice(0, 500));
      for (const x of r.j.orders as { id: string; result: string; reason?: string }[]) {
        if (x.result !== 'accepted') rejected.push(`${x.id}: ${x.result} ${x.reason ?? ''}`);
      }
    }
    assert.deepEqual(rejected, [], 'الكاشير والخادم مختلفان في معادلة');

    const rows = await c.prisma.order.findMany({ where: { branchId: f.branchId, id: { in: sent.map((o) => o.id!) } }, include: { payments: true, items: true } });
    assert.equal(rows.length, sent.length);
    for (const o of sent) {
      const r = rows.find((x) => x.id === o.id)!;
      assert.deepEqual([r.subtotal, r.discount, r.vatAmount, r.total], [o.subtotal, o.discount, o.vatAmount, o.total], `طلب ${o.orderNumber}`);
      assert.equal(sum(r.payments, (p) => p.amount), o.total);
      assert.equal(sum(r.items, (i) => i.lineTotal), sum(o.items, (i) => i.lineTotal));
    }
  });

  it('تقرير الملخص (01) والتفاصيل (11) = مجاميع العيّنة', async () => {
    const want = {
      invoices: sent.length,
      discount: sum(sent, (o) => o.discount),
      net: sum(sent, (o) => o.subtotal),
      vat: sum(sent, (o) => o.vatAmount),
      total: sum(sent, (o) => o.total),
    };
    const r = await call('GET', `/admin/report-center/01?branchId=${f.branchId}`, undefined, O);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const t = r.j.totals ?? r.j.rows[0];
    assert.deepEqual({ invoices: t.invoices, discount: t.discount, net: t.net, vat: t.vat, total: t.total }, want);
    assert.equal(t.gross, want.net + want.discount, 'قبل الخصم = الصافي + الخصم');
  });

  it('تقرير الأصناف (13): الكميات لكل صنف، ومجموع صافي الأصناف بعد الخصم = صافي الفواتير', async () => {
    const r = await call('GET', `/admin/report-center/13?branchId=${f.branchId}`, undefined, O);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const rows = r.j.rows as Record<string, number | string>[];
    const qtyKey = r.j.columns.find((col: { key: string }) => /qty|quantity/i.test(col.key))?.key ?? 'qty';
    const totalQty = sum(rows, (x) => Number(x[qtyKey] ?? 0));
    assert.equal(totalQty, sum(sent, (o) => sum(o.items, (i) => i.quantity)), 'مجموع الكميات');
    const netKey = r.j.columns.find((col: { key: string }) => col.key === 'net')?.key;
    if (netKey) {
      const itemsNet = sum(rows, (x) => Number(x[netKey] ?? 0));
      // صافي الأسطر بعد توزيع الخصم وضريبتها = الفواتير بالضبط (المالية تقارن التقريرين)
      assert.equal(itemsNet, sum(sent, (o) => o.subtotal), 'صافي الأصناف = صافي الفواتير');
      const vatKey = r.j.columns.find((col: { key: string }) => col.key === 'vat')?.key;
      if (vatKey) assert.equal(sum(rows, (x) => Number(x[vatKey] ?? 0)), sum(sent, (o) => o.vatAmount), 'ضريبة الأصناف = ضريبة الفواتير');
    }
  });

  it('طرق الدفع (25) والكاشير (28) = المدفوع فعلًا', async () => {
    const r = await call('GET', `/admin/report-center/25?branchId=${f.branchId}`, undefined, O);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const byKind = new Map<string, number>();
    for (const o of sent) for (const p of o.payments) byKind.set(p.method, (byKind.get(p.method) ?? 0) + p.amount);
    const reported = sum(r.j.rows as { amount: number }[], (x) => x.amount);
    assert.equal(reported, sum(sent, (o) => o.total), 'مجموع طرق الدفع = إجمالي الفواتير');
    assert.equal(r.j.rows.length, byKind.size, 'كل طريقة في سطر');

    const k = await call('GET', `/admin/report-center/28?branchId=${f.branchId}`, undefined, O);
    assert.equal(k.s, 200, JSON.stringify(k.j));
    const kt = (k.j.totals ?? k.j.rows[0]) as Record<string, number>;
    const totalKey = Object.keys(kt).find((x) => x === 'total') ?? 'total';
    assert.equal(kt[totalKey], sum(sent, (o) => o.total));
  });

  it('اليوم بعد إقفاله يُقرأ من التجميعات: التقارير نفسها بالأرقام نفسها', async () => {
    const reports = ['01', '13', '25', '28'];
    const before = new Map<string, unknown>();
    for (const id of reports) before.set(id, (await call('GET', `/admin/report-center/${id}?branchId=${f.branchId}`, undefined, O)).j);

    const one = await c.prisma.order.findFirstOrThrow({ where: { id: sent[0].id } });
    const day = await c.prisma.businessDay.upsert({
      where: { branchId_date: { branchId: f.branchId, date: one.businessDate } },
      create: { companyId: f.companyId, branchId: f.branchId, date: one.businessDate, status: 'CLOSED', closedAt: new Date() },
      update: { status: 'CLOSED', closedAt: new Date() },
    });
    await rollupDays(c.prisma, [{ id: day.id, branchId: f.branchId, date: day.date }]);
    await c.prisma.businessDay.update({ where: { id: day.id }, data: { rolledAt: new Date() } });

    for (const id of reports) {
      const now = (await call('GET', `/admin/report-center/${id}?branchId=${f.branchId}&from=${day.date.toISOString().slice(0, 10)}&to=${day.date.toISOString().slice(0, 10)}`, undefined, O)).j;
      const was = before.get(id) as { totals?: Record<string, number>; rows: Record<string, unknown>[] };
      assert.deepEqual(now.totals, was.totals, `تقرير ${id}: الإجماليات من التجميعات = من الطلبات`);
      assert.equal(now.rows.length, was.rows.length, `تقرير ${id}: عدد الأسطر`);
    }
  });
});
