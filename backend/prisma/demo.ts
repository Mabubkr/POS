/**
 * بيانات تجريبية متكاملة في منشأة منفصلة (لا تمس بياناتك الحقيقية):
 *   موردون ← فواتير مشتريات بأسعار متغيرة ← مرتجع ← سداد
 *   ← تصنيع في المطبخ المركزي بإنتاجية فعلية ← تحويل للفرع الآخر ← هالك وجرد
 *   ← منيو بوصفات كاملة ← مبيعات 30 يومًا (محلي/سفري/توصيل/مزودين، خصومات، إلغاءات)
 * كل العمليات تمر عبر خدمات النظام نفسها، فالقيود ومتوسط التكلفة والتقارير حقيقية.
 *
 * التشغيل:  npx ts-node --transpile-only prisma/demo.ts
 * الدخول:   demo@pos.local / demo1234
 */
import { randomUUID } from 'crypto';
import { PrismaService } from '../src/prisma/prisma.service';
import { StockService } from '../src/inventory/stock.service';
import { PurchasesService } from '../src/inventory/purchases.service';
import { ProductionService } from '../src/inventory/production.service';
import { hashPassword } from '../src/auth/crypto';

const COMPANY = 'مطعم الواحة — بيانات تجريبية';
const DAYS = 30;

const prisma = new PrismaService();
const stock = new StockService(prisma);
const purchases = new PurchasesService(prisma);
const production = new ProductionService(prisma, stock);

// ── عشوائية ثابتة (نفس النتائج في كل تشغيل)
let seed = 20261107;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const pick = <T>(arr: [T, number][]): T => {
  const total = arr.reduce((s, [, w]) => s + w, 0);
  let r = rnd() * total;
  for (const [v, w] of arr) if ((r -= w) <= 0) return v;
  return arr[arr.length - 1][0];
};
const between = (a: number, b: number) => a + rnd() * (b - a);
const sar = (x: number) => Math.round(x * 100);

// ── التواريخ بتوقيت الرياض
const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const at = (d: string, h: number, m = 0) => new Date(`${d}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+03:00`);

// ── الأصناف: [الاسم، التصنيف، الوحدة الأساسية، وحدة الشراء، المعامل، سعر وحدة الشراء قبل الضريبة، حد الطلب]
type Raw = [string, string, string, string, number, number, number];
const RAW: Raw[] = [
  ['لحم بقري مفروم', 'لحوم', 'جم', 'كجم', 1000, 38, 8000],
  ['صدور دجاج', 'دواجن', 'جم', 'كجم', 1000, 22, 10000],
  ['خبز برجر', 'مخبوزات', 'حبة', 'كرتون', 48, 30, 96],
  ['خبز تورتيلا', 'مخبوزات', 'حبة', 'كيس', 12, 8, 60],
  ['جبن شيدر شرائح', 'ألبان', 'شريحة', 'علبة', 84, 45, 100],
  ['خس', 'خضار', 'جم', 'كجم', 1000, 7, 2000],
  ['طماطم', 'خضار', 'جم', 'كجم', 1000, 5, 3000],
  ['بصل', 'خضار', 'جم', 'كجم', 1000, 3, 1500],
  ['ثوم', 'خضار', 'جم', 'كجم', 1000, 14, 500],
  ['ليمون', 'خضار', 'جم', 'كجم', 1000, 8, 1000],
  ['مايونيز', 'صوصات', 'جم', 'علبة', 3000, 42, 3000],
  ['بهارات شاورما', 'بهارات', 'جم', 'كجم', 1000, 60, 300],
  ['زيت قلي', 'زيوت', 'مل', 'لتر', 1000, 9, 5000],
  ['بطاطس مجمدة', 'مجمدات', 'جم', 'كرتون', 10000, 55, 10000],
  ['بيبسي علبة', 'مشروبات', 'حبة', 'كرتون', 24, 36, 48],
  ['مياه صغيرة', 'مشروبات', 'حبة', 'كرتون', 40, 12, 40],
  ['أكياس تغليف', 'تغليف', 'حبة', 'ربطة', 100, 15, 100],
];
// الأصناف المحضّرة ووصفات تصنيعها: [الاسم، التصنيف، الوحدة، الناتج القياسي، المكونات]
type Prep = [string, string, string, number, [string, number][]];
const PREP: Prep[] = [
  ['صوص الثوم', 'صوصات', 'جم', 1000, [['مايونيز', 700], ['ثوم', 200], ['ليمون', 120]]],
  ['دجاج متبل', 'دواجن', 'جم', 1000, [['صدور دجاج', 1050], ['بهارات شاورما', 30], ['زيت قلي', 40], ['ليمون', 60]]],
  ['قطعة لحم برجر 150جم', 'لحوم', 'قطعة', 10, [['لحم بقري مفروم', 1550], ['بصل', 120]]],
];
// المنيو: [الاسم، التصنيف، السعر شامل الضريبة، الوزن في المبيعات، الوصفة]
type Menu = [string, string, number, number, [string, number][]];
const MENU: Menu[] = [
  ['برجر لحم كلاسيك', 'برجر', 28, 22, [['خبز برجر', 1], ['قطعة لحم برجر 150جم', 1], ['جبن شيدر شرائح', 1], ['خس', 20], ['طماطم', 30], ['صوص الثوم', 20]]],
  ['دبل برجر', 'برجر', 38, 10, [['خبز برجر', 1], ['قطعة لحم برجر 150جم', 2], ['جبن شيدر شرائح', 2], ['خس', 20], ['طماطم', 30], ['صوص الثوم', 25]]],
  ['ساندوتش دجاج', 'دجاج', 22, 20, [['خبز تورتيلا', 1], ['دجاج متبل', 150], ['خس', 15], ['طماطم', 20], ['صوص الثوم', 25]]],
  ['وجبة دجاج', 'دجاج', 32, 14, [['خبز تورتيلا', 1], ['دجاج متبل', 150], ['خس', 15], ['صوص الثوم', 25], ['بطاطس مجمدة', 150], ['زيت قلي', 15], ['بيبسي علبة', 1], ['أكياس تغليف', 1]]],
  ['بطاطس مقلية', 'مقبلات', 9, 18, [['بطاطس مجمدة', 180], ['زيت قلي', 15]]],
  ['بيبسي', 'مشروبات', 5, 16, [['بيبسي علبة', 1]]],
  ['مياه', 'مشروبات', 2, 9, [['مياه صغيرة', 1]]],
];
const SUPPLIERS: [string, string[]][] = [
  ['مؤسسة اللحوم الطازجة', ['لحم بقري مفروم']],
  ['شركة الدواجن الذهبية', ['صدور دجاج']],
  ['مخابز الريف', ['خبز برجر', 'خبز تورتيلا']],
  ['سوق الخضار المركزي', ['خس', 'طماطم', 'بصل', 'ثوم', 'ليمون']],
  ['توزيع المواد الغذائية', ['جبن شيدر شرائح', 'مايونيز', 'بهارات شاورما', 'زيت قلي', 'بطاطس مجمدة', 'أكياس تغليف']],
  ['شركة المشروبات', ['بيبسي علبة', 'مياه صغيرة']],
];

async function main() {
  if (await prisma.company.findFirst({ where: { name: COMPANY } })) {
    console.log(`البيانات التجريبية موجودة مسبقًا ("${COMPANY}"). الدخول: demo@pos.local / demo1234`);
    return;
  }
  if (await prisma.user.findFirst({ where: { email: 'demo@pos.local' } })) throw new Error('البريد demo@pos.local مستخدم');

  // ═════════════ الأساسيات ═════════════
  const company = await prisma.company.create({
    data: { name: COMPANY, nameEn: 'Al Waha Demo', vatNumber: '310000000000003', crNumber: '1010000000', zatcaMode: 'OFF' },
  });
  const C = company.id;
  const central = await prisma.branch.create({ data: { companyId: C, name: 'فرع العليا + المطبخ المركزي', city: 'الرياض' } });
  const second = await prisma.branch.create({ data: { companyId: C, name: 'فرع الملقا', city: 'الرياض' } });
  const adminRole = await prisma.role.create({ data: { companyId: C, name: 'مدير', permissions: ['*'] } });
  const cashierRole = await prisma.role.create({ data: { companyId: C, name: 'كاشير', permissions: ['orders.create', 'orders.pay', 'shift.open', 'shift.close'] } });
  const admin = await prisma.user.create({ data: { companyId: C, roleId: adminRole.id, name: 'مدير تجريبي', email: 'demo@pos.local', passwordHash: hashPassword('demo1234') } });
  const cashiers = await Promise.all(['سارة', 'خالد', 'نورة', 'فهد'].map((name) => prisma.user.create({ data: { companyId: C, roleId: cashierRole.id, name } })));
  const devices = await Promise.all([central, second].map((b, i) =>
    prisma.device.create({ data: { branchId: b.id, type: 'CASHIER', name: `كاشير ${i + 1}`, lastSyncAt: new Date(), lastSeenAt: new Date() } })));
  const U = admin.id;
  const providers = await Promise.all([
    prisma.deliveryProvider.create({ data: { companyId: C, name: 'هنقرستيشن', markupBp: 1500, commissionBp: 2000, sortOrder: 0 } }),
    prisma.deliveryProvider.create({ data: { companyId: C, name: 'جاهز', markupBp: 1500, commissionBp: 1800, sortOrder: 1 } }),
  ]);

  // ═════════════ المخزون ═════════════
  const catNames = Array.from(new Set([...RAW.map((r) => r[1]), ...PREP.map((p) => p[1])]));
  const cats = new Map<string, string>();
  for (const [i, name] of catNames.entries()) cats.set(name, (await prisma.inventoryCategory.create({ data: { companyId: C, name, sortOrder: i } })).id);
  const item = new Map<string, { id: string; raw?: Raw }>();
  for (const r of RAW) {
    const it = await prisma.inventoryItem.create({ data: {
      companyId: C, name: r[0], type: 'RAW', categoryId: cats.get(r[1]), group: r[1], baseUnit: r[2], purchaseUnit: r[3],
      purchaseFactor: String(r[4]), reorderLevel: String(r[6]),
    } });
    item.set(r[0], { id: it.id, raw: r });
  }
  for (const p of PREP) {
    const it = await prisma.inventoryItem.create({ data: { companyId: C, name: p[0], type: 'PREPARED', categoryId: cats.get(p[1]), group: p[1], baseUnit: p[2] } });
    item.set(p[0], { id: it.id });
    await stock.setProductionRecipe(C, it.id, String(p[3]), p[4].map(([n, q]) => ({ itemId: item.get(n)!.id, quantity: String(q) })));
  }
  const idOf = (n: string) => item.get(n)!.id;

  // ═════════════ المنيو والوصفات ═════════════
  const menuCats = new Map<string, string>();
  const colors = ['#E8590C', '#F59F00', '#2F9E44', '#1C7ED6', '#7048E8'];
  for (const [i, name] of Array.from(new Set(MENU.map((m) => m[1]))).entries()) {
    menuCats.set(name, (await prisma.category.create({ data: { companyId: C, name, sortOrder: i, color: colors[i % colors.length] } })).id);
  }
  const products: { id: string; name: string; price: number; weight: number }[] = [];
  for (const [i, m] of MENU.entries()) {
    const p = await prisma.product.create({ data: { companyId: C, categoryId: menuCats.get(m[1])!, name: m[0], price: sar(m[2]), sortOrder: i } });
    await stock.setRecipe(C, p.id, m[4].map(([n, q]) => ({ itemId: idOf(n), quantity: String(q) })));
    products.push({ id: p.id, name: m[0], price: sar(m[2]), weight: m[3] });
  }

  // ═════════════ الموردون ═════════════
  const supplierOf = new Map<string, string>();
  const supplierIds: string[] = [];
  for (const [i, [name, its]] of SUPPLIERS.entries()) {
    const s = await prisma.supplier.create({ data: { companyId: C, name, vatNumber: `3${String(100000000 + i * 7919).padStart(13, '0')}3`.slice(0, 15), paymentTermsDays: i % 2 ? 30 : 15 } });
    supplierIds.push(s.id);
    for (const n of its) supplierOf.set(n, s.id);
  }

  // ═════════════ الاستهلاك اليومي المتوقع (لتحديد كميات الشراء) ═════════════
  const totalW = products.reduce((s, p) => s + p.weight, 0);
  const AVG_ITEMS = 2.1; // متوسط عدد الأصناف في الطلب
  const usage = (ordersPerDay: number) => {
    const u = new Map<string, number>();
    const add = (n: string, q: number) => u.set(n, (u.get(n) ?? 0) + q);
    for (const m of MENU) {
      const sold = (ordersPerDay * AVG_ITEMS * m[3]) / totalW;
      for (const [n, q] of m[4]) add(n, q * sold);
    }
    // تحويل المحضّر إلى خام لحساب مشتريات المطبخ المركزي
    return u;
  };
  const ORDERS = { central: 60, second: 38 };

  // ═════════════ أدوات العمليات ═════════════
  const priceDrift = new Map<string, number>(RAW.map((r) => [r[0], 1]));
  let invoiceSeq = 5000;
  const levelOf = async (branchId: string, itemId: string) =>
    Number((await prisma.stockLevel.findUnique({ where: { itemId_branchId: { itemId, branchId } } }))?.quantity ?? 0);

  /** شراء ما يكفي لعدة أيام للأصناف التي نقص رصيدها */
  async function restock(branchId: string, day: string, daily: Map<string, number>, coverDays: number) {
    const bySupplier = new Map<string, { itemId: string; qty: number; price: number }[]>();
    for (const r of RAW) {
      const need = (daily.get(r[0]) ?? 0) * coverDays;
      if (!need) continue;
      const have = await levelOf(branchId, idOf(r[0]));
      if (have > need * 0.45) continue;
      const units = Math.max(1, Math.ceil((need - have) / r[4]));
      // تغير الأسعار تدريجيًا ±1.5% في كل شراء
      const drift = Math.min(1.15, Math.max(0.9, priceDrift.get(r[0])! * (1 + between(-0.015, 0.02))));
      priceDrift.set(r[0], drift);
      const list = bySupplier.get(supplierOf.get(r[0])!) ?? [];
      list.push({ itemId: idOf(r[0]), qty: units, price: +(r[5] * drift).toFixed(2) });
      bySupplier.set(supplierOf.get(r[0])!, list);
    }
    const posted: string[] = [];
    for (const [supplierId, lines] of bySupplier) {
      const big = lines.reduce((s, l) => s + l.qty * l.price, 0) > 400;
      const inv = await purchases.createInvoice(C, U, {
        supplierId, branchId, supplierInvoiceNo: `INV-${invoiceSeq++}`, date: day,
        discount: big && rnd() < 0.3 ? sar(10) : 0,
        otherCharges: big && rnd() < 0.25 ? sar(25) : 0,
        chargesVat: 0,
        lines: lines.map((l) => ({ itemId: l.itemId, unit: 'PURCHASE' as const, quantity: String(l.qty), unitPrice: String(Math.round(l.price * 100)), lineDiscount: 0, taxRateBp: 1500 })),
      });
      await purchases.postInvoice(C, U, inv.id);
      posted.push(inv.id);
    }
    return posted;
  }

  /** تصنيع المحضّرات في المطبخ المركزي بإنتاجية فعلية متفاوتة */
  async function produce(day: string, needs: Map<string, number>) {
    for (const p of PREP) {
      const need = needs.get(p[0]) ?? 0;
      if (!need) continue;
      const have = await levelOf(central.id, idOf(p[0]));
      if (have > need * 0.5) continue;
      const batches = Math.max(1, Math.ceil((need - have) / p[3]));
      const planned = batches * p[3];
      const o = await production.create(C, U, { branchId: central.id, date: day, outputItemId: idOf(p[0]), plannedQty: String(planned), reason: 'إنتاج الصباح' });
      const yieldF = p[2] === 'قطعة' ? between(0.96, 1.0) : between(0.93, 1.01);
      const outQty = p[2] === 'قطعة' ? Math.max(1, Math.round(planned * yieldF)) : Math.round(planned * yieldF);
      await production.complete(C, U, o.id, {
        outputQty: String(outQty),
        extraCost: sar(between(8, 20) * batches / 3),
        lines: o.lines.map((l) => ({ itemId: l.itemId, quantity: String(Math.round(Number(l.standardQty) * between(0.98, 1.06))) })),
      });
    }
  }

  /** تحويل المحضّرات من المطبخ المركزي لفرع الملقا */
  async function transfer(day: string, needs: Map<string, number>) {
    const lines: { itemId: string; quantity: string }[] = [];
    for (const p of PREP) {
      const need = needs.get(p[0]) ?? 0;
      const have = await levelOf(second.id, idOf(p[0]));
      if (have > need * 0.5) continue;
      const qty = Math.ceil(need - have);
      if (qty > 0) lines.push({ itemId: idOf(p[0]), quantity: String(qty) });
    }
    if (!lines.length) return;
    const d = await stock.createDoc(C, U, { type: 'TRANSFER', branchId: central.id, toBranchId: second.id, date: day, reason: 'تزويد الفرع من المطبخ المركزي', lines });
    await stock.postDoc(C, U, d.id);
  }

  /** مبيعات يوم لفرع */
  async function sell(day: string, branchId: string, deviceId: string, base: number) {
    const dow = new Date(`${day}T12:00:00Z`).getUTCDay(); // 4 الخميس، 5 الجمعة
    const factor = dow === 4 || dow === 5 ? 1.35 : dow === 6 ? 1.1 : 1;
    const count = Math.round(base * factor * between(0.85, 1.15));
    const hours: [number, number][] = [[11, 3], [12, 7], [13, 10], [14, 8], [15, 4], [16, 3], [17, 4], [18, 6], [19, 8], [20, 10], [21, 11], [22, 8], [23, 4]];
    const ids: string[] = [];
    for (let k = 0; k < count; k++) {
      const type = pick<'DINE_IN' | 'TAKEAWAY' | 'DELIVERY'>([['DINE_IN', 40], ['TAKEAWAY', 30], ['DELIVERY', 30]]);
      const provider = type === 'DELIVERY' ? pick<typeof providers[number] | null>([[providers[0], 45], [providers[1], 35], [null, 20]]) : null;
      const n = pick([[1, 30], [2, 40], [3, 20], [4, 10]]);
      const lines: { p: typeof products[number]; q: number; unit: number }[] = [];
      for (let j = 0; j < n; j++) {
        const p = pick(products.map((x) => [x, x.weight] as [typeof x, number]));
        const unit = provider ? Math.round((p.price * (10000 + provider.markupBp)) / 10000) : p.price;
        const ex = lines.find((l) => l.p.id === p.id);
        if (ex) ex.q++; else lines.push({ p, q: 1, unit });
      }
      const items = lines.map((l) => {
        const gross = l.unit * l.q;
        return { ...l, net: Math.round((gross * 10000) / 11500) };
      });
      const net = items.reduce((s, i) => s + i.net, 0);
      const discount = rnd() < 0.06 ? Math.round(net * 0.1) : 0;
      const subtotal = net - discount;
      const vat = Math.round(subtotal * 0.15);
      const total = subtotal + vat;
      const voided = rnd() < 0.012;
      const created = at(day, pick(hours), Math.floor(rnd() * 60));
      if (created.getTime() > Date.now()) continue; // لا طلبات في المستقبل
      const id = randomUUID();
      await prisma.order.create({ data: {
        id, companyId: C, branchId, deviceId, userId: cashiers[Math.floor(rnd() * cashiers.length)].id,
        // يوم العمل يبدأ 4:00 ص بتوقيت الرياض
        businessDate: new Date(`${new Date(created.getTime() - 3600_000).toISOString().slice(0, 10)}T00:00:00Z`),
        orderNumber: k + 1, type, status: voided ? 'VOIDED' : 'PAID', subtotal, discount, discountById: discount ? U : null,
        vatAmount: vat, total, createdAt: created, paidAt: created, syncedAt: created, deliveryProviderId: provider?.id ?? null,
        voidedById: voided ? U : null, voidReason: voided ? 'طلب خاطئ' : null, voidedAt: voided ? created : null,
        items: { create: items.map((i) => ({ id: randomUUID(), productId: i.p.id, nameSnapshot: i.p.name, quantity: i.q, unitPrice: i.unit, taxRateBp: 1500, lineTotal: i.net })) },
        payments: voided ? undefined : { create: [{ id: randomUUID(), method: provider ? 'ONLINE' : pick<'CASH' | 'CARD'>([['CASH', 35], ['CARD', 65]]), amount: total, createdAt: created }] },
      } });
      ids.push(id);
    }
    // خصم المكونات بنفس آلية المزامنة من الكاشير
    for (const id of ids) await stock.onOrderSynced(id);
  }

  /** نقل أوقات الحركات والقيود (المسجلة الآن) إلى اليوم المحاكى */
  async function stamp(marker: Date, day: string) {
    const base = at(day, 9);
    await prisma.$executeRaw`UPDATE "StockMovement" SET "createdAt" = ${base}::timestamp + ("createdAt" - ${marker}::timestamp)
      WHERE "companyId" = ${C}::uuid AND "createdAt" >= ${marker}::timestamp`;
    await prisma.$executeRaw`UPDATE "JournalEntry" SET "createdAt" = ${base}::timestamp + ("createdAt" - ${marker}::timestamp),
      "date" = CASE WHEN "date" >= ${marker}::timestamp THEN ${base}::timestamp ELSE "date" END
      WHERE "companyId" = ${C}::uuid AND "createdAt" >= ${marker}::timestamp`;
  }

  // ═════════════ تشغيل الأيام ═════════════
  const usageCentral = usage(ORDERS.central);
  const usageSecond = usage(ORDERS.second);
  const prepNeedsTotal = new Map<string, number>(PREP.map((p) => [p[0], (usageCentral.get(p[0]) ?? 0) + (usageSecond.get(p[0]) ?? 0)]));
  // المطبخ المركزي يشتري خامات المحضّرات للفرعين + خاماته المباشرة
  const centralRaw = new Map(usageCentral);
  for (const p of PREP) {
    const outPerDay = prepNeedsTotal.get(p[0]) ?? 0;
    for (const [n, q] of p[4]) centralRaw.set(n, (centralRaw.get(n) ?? 0) + (q / p[3]) * outPerDay * 1.04);
  }
  for (const p of PREP) centralRaw.delete(p[0]);
  const secondRaw = new Map([...usageSecond].filter(([n]) => !PREP.some((p) => p[0] === n)));
  const prepFor = (u: Map<string, number>, days: number) => new Map(PREP.map((p) => [p[0], (u.get(p[0]) ?? 0) * days]));

  const start = addDays(today, -(DAYS - 1));
  let firstInvoice: string | null = null;
  for (let i = 0; i < DAYS; i++) {
    const day = addDays(start, i);
    const marker = new Date(Date.now() - 1000);
    const bought = await restock(central.id, day, centralRaw, i === 0 ? 6 : 5);
    firstInvoice ??= bought[0] ?? null;
    await restock(second.id, day, secondRaw, i === 0 ? 6 : 5);
    await produce(day, prepFor(new Map([...prepNeedsTotal]), 3));
    await transfer(day, prepFor(usageSecond, 2.5));
    await sell(day, central.id, devices[0].id, ORDERS.central);
    await sell(day, second.id, devices[1].id, ORDERS.second);

    // أحداث خاصة
    if (i === 3 && firstInvoice) {
      // مرتجع جزئي لطماطم تالفة من أول فاتورة خضار
      const veg = await prisma.purchaseInvoice.findFirst({ where: { companyId: C, supplierId: supplierOf.get('طماطم') }, orderBy: { date: 'asc' } });
      if (veg) {
        const r = await purchases.returnable(C, veg.id);
        const tom = r.lines.find((l) => l.itemName === 'طماطم');
        if (tom && Number(tom.remainingBaseQty) > 2000) {
          const ret = await purchases.createReturn(C, U, veg.id, { date: day, reason: 'طماطم تالفة عند الاستلام', lines: [{ invoiceLineId: tom.invoiceLineId, baseQty: '2000' }] });
          await purchases.postReturn(C, U, ret.id);
        }
      }
    }
    if (i % 7 === 6) {
      const w = await stock.createDoc(C, U, { type: 'WASTE', branchId: second.id, date: day, reason: 'انتهاء صلاحية خضار', lines: [{ itemId: idOf('خس'), quantity: '400' }, { itemId: idOf('طماطم'), quantity: '600' }] });
      await stock.postDoc(C, U, w.id);
    }
    if (i % 10 === 9) {
      // سداد الموردين: نصف الرصيد المستحق تقريبًا
      for (const s of supplierIds) {
        const bal = await prisma.journalLine.aggregate({ where: { account: '2100', supplierId: s }, _sum: { credit: true, debit: true } });
        const due = Number(bal._sum.credit ?? 0) - Number(bal._sum.debit ?? 0);
        if (due > 10000) await purchases.addPayment(C, U, { supplierId: s, date: day, amount: Math.round(due * 0.6), method: rnd() < 0.7 ? 'BANK' : 'CASH', reference: `TRX-${1000 + i}` });
      }
    }
    if (i === DAYS - 2) {
      // جرد نهاية الشهر في فرع الملقا بفروقات بسيطة
      const lines = [];
      for (const n of ['خس', 'طماطم', 'بطاطس مجمدة', 'بيبسي علبة']) {
        const have = await levelOf(second.id, idOf(n));
        lines.push({ itemId: idOf(n), quantity: String(Math.max(0, Math.round(have * between(0.95, 1.01)))) });
      }
      const c = await stock.createDoc(C, U, { type: 'COUNT', branchId: second.id, date: day, reason: 'جرد نهاية الشهر', lines });
      await stock.postDoc(C, U, c.id);
    }
    await stamp(marker, day);
    console.log(`✓ ${day}`);
  }

  // أمر تصنيع مخطط لليوم (قيد التنفيذ) لعرض الدورة
  await production.create(C, U, { branchId: central.id, date: today, outputItemId: idOf('صوص الثوم'), plannedQty: '3000', reason: 'إنتاج المساء' });
  // فاتورة مسودة لم تُرحّل بعد
  await purchases.createInvoice(C, U, {
    supplierId: supplierOf.get('صدور دجاج')!, branchId: central.id, supplierInvoiceNo: `INV-${invoiceSeq++}`, date: today,
    lines: [{ itemId: idOf('صدور دجاج'), unit: 'PURCHASE', quantity: '40', unitPrice: '2250', lineDiscount: 0, taxRateBp: 1500 }],
  });

  const orders = await prisma.order.count({ where: { companyId: C } });
  console.log(`\nتم: ${orders} طلب، ${DAYS} يومًا. الدخول للوحة التحكم: demo@pos.local / demo1234`);
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
