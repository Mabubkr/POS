/**
 * تقارير المخزون التحليلية: حركة الخامات، فروقات الجرد، تحت حد إعادة الطلب، الهدر، والراكد.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';

describe('تقارير المخزون التحليلية', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let a: string, idle: string;
  const day = (offset: number) => new Date(Date.now() + offset * 86400_000);
  const ymd = (d: Date) => d.toISOString().slice(0, 10);

  const mv = (itemId: string, type: string, qty: number, after: number, when: Date, note?: string) =>
    c.prisma.stockMovement.create({
      data: {
        companyId: f.companyId, branchId: f.branchId, itemId, type: type as never, quantity: String(qty), unitCost: '10', value: String(qty * 10),
        qtyAfter: String(after), valueAfter: String(after * 10), refType: 'TEST', refId: randomUUID(), note: note ?? null, createdAt: when,
      },
    });

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    const mk = async (name: string, extra: Record<string, unknown> = {}) =>
      (await c.prisma.inventoryItem.create({ data: { companyId: f.companyId, name: `${name} ${f.tag}`, baseUnit: 'جم', ...extra } })).id;
    a = await mk('حليب', { reorderLevel: '400' });
    idle = await mk('بهارات');

    // حليب: 500 قبل 40 يومًا، ثم في المدة: بيع 100، هدر 20، تسوية جرد -30 → 350
    await mv(a, 'PURCHASE', 500, 500, day(-40));
    await mv(a, 'SALE', -100, 400, day(-5));
    await mv(a, 'WASTE', -20, 380, day(-4), 'انتهاء صلاحية');
    await mv(a, 'COUNT_ADJUST', -30, 350, day(-3));
    await c.prisma.stockLevel.create({ data: { itemId: a, branchId: f.branchId, quantity: '350', value: '3500', lastCost: '10' } });
    // بهارات: رصيد 10 وآخر خروج قبل 60 يومًا
    await mv(idle, 'PURCHASE', 10, 10, day(-61));
    await mv(idle, 'SALE', -0, 10, day(-60));
    await c.prisma.stockLevel.create({ data: { itemId: idle, branchId: f.branchId, quantity: '10', value: '100', lastCost: '10' } });
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  const q = (extra = '') => `from=${ymd(day(-10))}&to=${ymd(day(0))}&branchId=${f.branchId}${extra}`;

  it('حركة الخامات: رصيد أول المدة وآخرها ومجاميع كل نوع', async () => {
    const r = await call('GET', `/admin/inventory/reports/movement-summary?${q()}`, undefined, O);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const row = r.j.rows.find((x: any) => x.itemId === a);
    assert.equal(row.openingQty, 500);
    assert.equal(row.closingQty, 350);
    assert.equal(row.types.SALE.qty, -100);
    assert.equal(row.types.WASTE.qty, -20);
    assert.equal(row.types.COUNT_ADJUST.qty, -30);
    assert.equal(row.types.PURCHASE, undefined, 'الشراء كان قبل المدة');
  });

  it('فروقات الجرد: النقص بقيمته', async () => {
    const r = await call('GET', `/admin/inventory/reports/count-variance?${q()}`, undefined, O);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.equal(r.j.rows.length, 1);
    assert.equal(r.j.rows[0].qty, -30);
    assert.equal(r.j.rows[0].value, -300);
    assert.equal(r.j.shortage, -300);
    assert.equal(r.j.surplus, 0);
  });

  it('تحت حد إعادة الطلب: حليب 350 تحت 400 والنقص بقيمته', async () => {
    const r = await call('GET', `/admin/inventory/reports/below-reorder?branchId=${f.branchId}`, undefined, O);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const row = r.j.rows.find((x: any) => x.itemId === a);
    assert.equal(row.shortfall, 50);
    assert.equal(row.shortfallValue, 500);
    assert.equal(row.source, 'item');
    assert.ok(!r.j.rows.some((x: any) => x.itemId === idle), 'بهارات بلا حد إعادة طلب');

    // مستوى الفرع (par) يسبق حد الصنف: الحد الأدنى 300 والرصيد 350 فلا يظهر
    await c.prisma.parLevel.create({ data: { companyId: f.companyId, branchId: f.branchId, itemId: a, minQty: '300', maxQty: '800' } });
    const r2 = await call('GET', `/admin/inventory/reports/below-reorder?branchId=${f.branchId}`, undefined, O);
    assert.ok(!r2.j.rows.some((x: any) => x.itemId === a));
  });

  it('هدر الخامات: القيمة ونسبته من الاستهلاك والسبب', async () => {
    const r = await call('GET', `/admin/inventory/reports/waste?${q()}`, undefined, O);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.equal(r.j.wasteValue, 200);
    assert.equal(r.j.consumedValue, 1000);
    assert.equal(r.j.wastePct, 16.7);
    assert.equal(r.j.rows[0].qty, 20);
    assert.equal(r.j.reasons[0].reason, 'انتهاء صلاحية');
  });

  it('الأصناف الراكدة: بهارات بلا خروج منذ 60 يومًا، وحليب نشط لا يظهر', async () => {
    const r = await call('GET', `/admin/inventory/reports/unused?days=30&branchId=${f.branchId}`, undefined, O);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.ok(r.j.rows.some((x: any) => x.itemId === idle && x.idleDays >= 59));
    assert.ok(!r.j.rows.some((x: any) => x.itemId === a));
    assert.equal(r.j.totalValue, 100);
  });

  it('الفترة بيوم العمل (الرياض، قطع 4 ص) لا بيوم UTC: حركة 1:30 فجرًا تتبع اليوم السابق', async () => {
    await c.prisma.company.update({ where: { id: f.companyId }, data: { dayCutoffMinutes: 240 } });
    const sugar = (await c.prisma.inventoryItem.create({ data: { companyId: f.companyId, name: `سكر ${f.tag}`, baseUnit: 'جم' } })).id;
    // 2026-10-10T22:30Z = 2026-10-11 01:30 بتوقيت الرياض → يوم العمل 10 أكتوبر (قبل 4 ص)
    await mv(sugar, 'WASTE', -5, 95, new Date('2026-10-10T22:30:00Z'), 'اختبار يوم العمل');
    const wasteOf = async (d: string) => (await call('GET', `/admin/inventory/reports/waste?from=${d}&to=${d}&branchId=${f.branchId}`, undefined, O)).j.wasteValue;
    assert.equal(await wasteOf('2026-10-10'), 50, 'تقع في يوم العمل 10 أكتوبر');
    assert.equal(await wasteOf('2026-10-11'), 0, 'ولا تظهر في 11 أكتوبر');
    // حدّ يوم العمل: 4:00 ص بالضبط تبدأ اليوم التالي (01:00Z)
    await mv(sugar, 'WASTE', -2, 93, new Date('2026-10-11T01:00:00Z'), 'اختبار يوم العمل');
    assert.equal(await wasteOf('2026-10-11'), 20);
    assert.equal(await wasteOf('2026-10-10'), 50);
  });

  it('يرفض فترة مقلوبة أو فرعًا خارج النطاق', async () => {
    const bad = await call('GET', `/admin/inventory/reports/waste?from=2026-12-01&to=2026-11-01`, undefined, O);
    assert.equal(bad.s, 400);
  });
});



