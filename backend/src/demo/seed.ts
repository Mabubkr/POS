/**
 * بيانات تجريبية لنشاط بفرعين (مقهى أو مطعم أو حلويات أو تجزئة حسب ملف النشاط)، تُبنى داخل منشأة موجودة (شركة الديمو) عبر خدمات النظام نفسها،
 * فتكون القيود ومتوسط التكلفة والتقارير حقيقية:
 *   موردون ← فواتير مشتريات بأسعار متغيرة ← مرتجع ← سداد
 *   ← تحضير التيراميسو والكولد برو في الفرع الرئيسي ← تحويل للفرع الآخر ← هالك وجرد
 *   ← منيو بوصفات وإضافات ← مبيعات (محلي/سفري/توصيل/مزودين، خصومات، إلغاءات)
 */
import { ensureTenders } from '../org/tenders';
import { backfillCodes } from '../org/codes';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { StockService } from '../inventory/stock.service';
import { PurchasesService } from '../inventory/purchases.service';
import { ProductionService } from '../inventory/production.service';
import { SupplyService } from '../supply/supply.service';
import { DemoProfile, PROFILES } from './profiles';

const sar = (x: number) => Math.round(x * 100);
const today = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const at = (d: string, h: number, m = 0) => new Date(`${d}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+03:00`);

export interface DemoSeedResult { orders: number; days: number; branches: { id: string; name: string }[] }

/**
 * يملأ منشأة الديمو. company و adminUserId موجودان مسبقًا (أُنشئا عند التسجيل).
 * يُنشئ الفروع والأجهزة والكاشيرية والمنيو والمخزون والعمليات.
 */
export type DemoSeedOpts = { companyId: string; adminUserId: string; days?: number; ordersPerDay?: [number, number]; onDay?: (i: number, of: number) => void };

/** المقهى هو الملف الافتراضي (للتوافق) */
export const seedCoffeeDemo = (prisma: PrismaService, opts: DemoSeedOpts) => seedDemo(prisma, { ...opts, profile: PROFILES.COFFEE });

export async function seedDemo(
  prisma: PrismaService,
  opts: DemoSeedOpts & { profile: DemoProfile },
): Promise<DemoSeedResult> {
  const P = opts.profile;
  const { raw: RAW, prep: PREP, menu: MENU, menuInfo: MENU_INFO, suppliers: SUPPLIERS } = P;
  const stock = new StockService(prisma);
  const purchases = new PurchasesService(prisma);
  const production = new ProductionService(prisma, stock);
  const C = opts.companyId;
  const U = opts.adminUserId;
  const DAYS = opts.days ?? 21;
  const [ORD_MAIN, ORD_SECOND] = opts.ordersPerDay ?? [55, 35];

  // عشوائية ثابتة لكل شركة
  let seed = parseInt(C.replace(/-/g, '').slice(0, 8), 16) || 20261109;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
  const pick = <T>(arr: [T, number][]): T => {
    const total = arr.reduce((s, [, w]) => s + w, 0);
    let r = rnd() * total;
    for (const [v, w] of arr) if ((r -= w) <= 0) return v;
    return arr[arr.length - 1][0];
  };
  const between = (a: number, b: number) => a + rnd() * (b - a);

  // ═════════════ الفروع والأجهزة والموظفون ═════════════
  // الفرع الأول أُنشئ مع الشركة: نعيد تسميته
  const first = await prisma.branch.findFirst({ where: { companyId: C }, orderBy: { createdAt: 'asc' } });
  const main = first
    ? await prisma.branch.update({ where: { id: first.id }, data: { name: P.main.name, city: 'الرياض', district: P.main.district, street: P.main.street, buildingNumber: P.main.building, postalCode: P.main.postal } })
    : await prisma.branch.create({ data: { companyId: C, name: P.main.name, city: 'الرياض' } });
  const second = await prisma.branch.create({ data: { companyId: C, name: P.second.name, city: 'الرياض', district: P.second.district, street: P.second.street, buildingNumber: P.second.building, postalCode: P.second.postal } });
  // المنيو الإلكتروني مفعّل في الفرعين ليجربه العميل من جواله
  const code = () => randomUUID().replace(/-/g, '').slice(0, 10);
  await prisma.branch.update({ where: { id: main.id }, data: { menuEnabled: true, menuCode: code() } });
  await prisma.branch.update({ where: { id: second.id }, data: { menuEnabled: true, menuCode: code() } });

  // الهيكل التنظيمي: مناطق، وفرع الملقا امتياز تملكه شركة أخرى (فواتيره باسمها ورقمها الضريبي)
  const central = await prisma.region.create({ data: { companyId: C, code: 'R-CENTRAL', name: 'المنطقة الوسطى', nameEn: 'Central', sortOrder: 1 } });
  const north = await prisma.region.create({ data: { companyId: C, code: 'R-RUH-N', name: 'شمال الرياض', nameEn: 'North Riyadh', parentId: central.id, sortOrder: 1 } });
  await prisma.region.create({ data: { companyId: C, code: 'R-WEST', name: 'المنطقة الغربية', nameEn: 'Western', sortOrder: 2 } });
  await prisma.region.create({ data: { companyId: C, code: 'R-EAST', name: 'المنطقة الشرقية', nameEn: 'Eastern', sortOrder: 3 } });
  const fr = await prisma.franchisee.create({ data: {
    companyId: C, code: 'FR-001', name: P.franchisee, vatNumber: '310987654300003', crNumber: '1010765432',
    contactName: 'أبو فيصل', phone: '0550000000', royaltyBp: 600, marketingBp: 200, marketingThreshold: 15000000,
  } });
  await prisma.branch.update({ where: { id: main.id }, data: { code: 'BR-0001', regionId: north.id, costCenter: 'CC-1001', warehouseCode: 'WH-1001', paymentProvider: 'جيديا' } });
  await prisma.branch.update({ where: { id: second.id }, data: { code: 'BR-0002', regionId: north.id, ownership: 'FRANCHISE', franchiseeId: fr.id, paymentProvider: 'نيوليب' } });
  await prisma.company.update({ where: { id: C }, data: {
    menuNote: P.menuNote,
    orderTypes: P.orderTypes,
  } });
  const cashierRole = (await prisma.role.findFirst({ where: { companyId: C, name: 'كاشير' } }))
    ?? (await prisma.role.create({ data: { companyId: C, name: 'كاشير', permissions: ['orders.create', 'orders.pay', 'shift.open', 'shift.close'] } }));
  const cashiers = await Promise.all(['سارة', 'خالد', 'نورة', 'فهد'].map((name) => prisma.user.create({ data: { companyId: C, roleId: cashierRole.id, name } })));
  const now = new Date();
  const devices = await Promise.all([main, second].map((b, i) =>
    prisma.device.create({ data: { branchId: b.id, type: 'CASHIER', name: `كاشير ${i + 1}`, lastSyncAt: now, lastSeenAt: now } })));
  const providers = await Promise.all([
    prisma.deliveryProvider.create({ data: { companyId: C, name: 'هنقرستيشن', markupBp: 1500, commissionBp: 2000, sortOrder: 0 } }),
    prisma.deliveryProvider.create({ data: { companyId: C, name: 'جاهز', markupBp: 1500, commissionBp: 1800, sortOrder: 1 } }),
  ]);

  // ═════════════ طرق الدفع ═════════════
  await ensureTenders(prisma, C);
  const tenderId = new Map((await prisma.tender.findMany({ where: { companyId: C } })).map((t) => [t.code, t.id]));

  // ═════════════ المخزون ═════════════
  const catNames = Array.from(new Set([...RAW.map((r) => r[1]), ...PREP.map((p) => p[1])]));
  const cats = new Map<string, string>();
  for (const [i, name] of catNames.entries()) cats.set(name, (await prisma.inventoryCategory.create({ data: { companyId: C, name, sortOrder: i } })).id);
  const item = new Map<string, string>();
  for (const r of RAW) {
    const it = await prisma.inventoryItem.create({ data: {
      companyId: C, name: r[0], type: r[1] === 'تغليف' ? 'PACKAGING' : P.resale.includes(r[0]) ? 'RESALE' : 'RAW', categoryId: cats.get(r[1]), group: r[1], baseUnit: r[2], purchaseUnit: r[3],
      purchaseFactor: String(r[4]), reorderLevel: String(r[6]),
    } });
    item.set(r[0], it.id);
  }
  for (const p of PREP) {
    const it = await prisma.inventoryItem.create({ data: { companyId: C, name: p[0], type: 'PREPARED', categoryId: cats.get(p[1]), group: p[1], baseUnit: p[2] } });
    item.set(p[0], it.id);
    await stock.setProductionRecipe(C, it.id, String(p[3]), p[4].map(([n, q]) => ({ itemId: item.get(n)!, quantity: String(q) })));
  }
  const idOf = (n: string) => item.get(n)!;

  // ═════════════ المنيو والوصفات والإضافات ═════════════
  const menuCats = new Map<string, string>();
  const colors = ['#8B5E3C', '#1C7ED6', '#2F9E44', '#E8590C', '#7048E8', '#C2255C'];
  for (const [i, name] of Array.from(new Set(MENU.map((m) => m[1]))).entries()) {
    menuCats.set(name, (await prisma.category.create({ data: { companyId: C, name, sortOrder: i, color: colors[i % colors.length] } })).id);
  }
  // مجموعات الإضافات ووصفاتها: البديل يحل محل صنف في وصفة المنتج، والباقي يُضاف بكميته
  const groupId = new Map<string, string>();
  const modByName = new Map<string, { id: string; name: string; price: number }>();
  for (const g of P.modGroups) {
    const grp = await prisma.modifierGroup.create({ data: { companyId: C, name: g.name, minSelect: g.min, maxSelect: g.max,
      modifiers: { create: g.mods.map((m) => ({ name: m.name, price: sar(m.price) })) } }, include: { modifiers: true } });
    groupId.set(g.name, grp.id);
    for (const m of grp.modifiers) modByName.set(m.name, m);
    for (const m of g.mods) {
      if (!m.recipe) continue;
      await stock.setModifierRecipe(C, modByName.get(m.name)!.id, [m.recipe.replaces
        ? { itemId: idOf(m.recipe.item), replacesItemId: idOf(m.recipe.replaces) }
        : { itemId: idOf(m.recipe.item), quantity: String(m.recipe.qty) }]);
    }
  }
  // الخيارات التي تُباع فعلًا (ذات وصفة) لكل مجموعة، وتُستخدم في توليد الطلبات وتقدير الاستهلاك
  const poolOf = (groups: string[]) => P.modGroups.filter((g) => groups.includes(g.name))
    .flatMap((g) => g.mods.filter((m) => m.recipe).map((m) => ({ def: m, row: modByName.get(m.name)! })));
  const products: { id: string; name: string; price: number; weight: number; pool: { def: (typeof P.modGroups)[number]['mods'][number]; row: { id: string; name: string; price: number } }[] }[] = [];
  for (const [i, m] of MENU.entries()) {
    // المنتج الجاهز (RD) يُخصم صنف مخزونه نفسه (وصفته صنف واحد بكمية 1 يُباع كما اشتُري)، والباقي مُحضّر بوصفة (FG)
    const rd = m[4].length === 1 && m[4][0][1] === 1 && P.resale.includes(m[4][0][0]);
    const p = await prisma.product.create({ data: {
      companyId: C, categoryId: menuCats.get(m[1])!, name: m[0], price: sar(m[2]), sortOrder: i,
      kind: rd ? 'RD' : 'FG', stockItemId: rd ? idOf(m[4][0][0]) : null,
      calories: MENU_INFO[m[0]]?.[0] ?? null, description: MENU_INFO[m[0]]?.[1] ?? null,
    } });
    await stock.setRecipe(C, p.id, m[4].map(([n, q]) => ({ itemId: idOf(n), quantity: String(q) })));
    if (m[5].length) {
      await prisma.productModifierGroup.createMany({ data: m[5].map((g, k) => ({ productId: p.id, groupId: groupId.get(g)!, sortOrder: k })) });
    }
    products.push({ id: p.id, name: m[0], price: sar(m[2]), weight: m[3], pool: poolOf(m[5]) });
  }
  await backfillCodes(prisma, C);

  // ═════════════ الموردون ═════════════
  const supplierOf = new Map<string, string>();
  const supplierIds: string[] = [];
  for (const [i, [name, its]] of SUPPLIERS.entries()) {
    const s = await prisma.supplier.create({ data: { companyId: C, name, vatNumber: `3${String(200000000 + i * 7919).padStart(13, '0')}3`.slice(0, 15), paymentTermsDays: i % 2 ? 30 : 15 } });
    supplierIds.push(s.id);
    for (const n of its) supplierOf.set(n, s.id);
  }

  // ═════════════ الاستهلاك اليومي المتوقع (لتحديد كميات الشراء) ═════════════
  const totalW = products.reduce((s, p) => s + p.weight, 0);
  const AVG_ITEMS = P.basket.reduce((s, [n, w]) => s + n * w, 0) / P.basket.reduce((s, [, w]) => s + w, 0);
  const MOD_RATE = P.modRate;
  const usage = (ordersPerDay: number) => {
    const u = new Map<string, number>();
    for (const m of MENU) {
      const sold = (ordersPerDay * AVG_ITEMS * m[3]) / totalW;
      for (const [n, q] of m[4]) u.set(n, (u.get(n) ?? 0) + q * sold);
      // نسبة من الطلبات تُطلب مع إضافة، موزعة بالتساوي على إضافات المنتج
      const pool = poolOf(m[5]);
      for (const { def } of pool) {
        const r = def.recipe!;
        u.set(r.item, (u.get(r.item) ?? 0) + (r.replaces ? P.replaceQty : r.qty ?? 0) * sold * (MOD_RATE / pool.length));
      }
    }
    return u;
  };

  const priceDrift = new Map<string, number>(RAW.map((r) => [r[0], 1]));
  let invoiceSeq = 7000;
  const levelOf = async (branchId: string, itemId: string) =>
    Number((await prisma.stockLevel.findUnique({ where: { itemId_branchId: { itemId, branchId } } }))?.quantity ?? 0);

  async function restock(branchId: string, day: string, daily: Map<string, number>, coverDays: number) {
    const bySupplier = new Map<string, { itemId: string; qty: number; price: number }[]>();
    for (const r of RAW) {
      const need = (daily.get(r[0]) ?? 0) * coverDays;
      if (!need) continue;
      const have = await levelOf(branchId, idOf(r[0]));
      if (have > need * 0.45) continue;
      const units = Math.max(1, Math.ceil((need - have) / r[4]));
      const drift = Math.min(1.15, Math.max(0.9, priceDrift.get(r[0])! * (1 + between(-0.015, 0.02))));
      priceDrift.set(r[0], drift);
      const list = bySupplier.get(supplierOf.get(r[0])!) ?? [];
      list.push({ itemId: idOf(r[0]), qty: units, price: +(r[5] * drift).toFixed(2) });
      bySupplier.set(supplierOf.get(r[0])!, list);
    }
    for (const [supplierId, lines] of bySupplier) {
      const big = lines.reduce((s, l) => s + l.qty * l.price, 0) > 400;
      const inv = await purchases.createInvoice(C, U, {
        supplierId, branchId, supplierInvoiceNo: `INV-${invoiceSeq++}`, date: day,
        discount: big && rnd() < 0.3 ? sar(10) : 0, otherCharges: big && rnd() < 0.2 ? sar(25) : 0, chargesVat: 0,
        lines: lines.map((l) => ({ itemId: l.itemId, unit: 'PURCHASE' as const, quantity: String(l.qty), unitPrice: String(Math.round(l.price * 100)), lineDiscount: 0, taxRateBp: 1500 })),
      });
      await purchases.postInvoice(C, U, inv.id);
    }
  }

  async function produce(day: string, needs: Map<string, number>) {
    for (const p of PREP) {
      const need = needs.get(p[0]) ?? 0;
      if (!need) continue;
      const have = await levelOf(main.id, idOf(p[0]));
      if (have > need * 0.5) continue;
      const batches = Math.max(1, Math.ceil((need - have) / p[3]));
      const planned = batches * p[3];
      const o = await production.create(C, U, { branchId: main.id, date: day, outputItemId: idOf(p[0]), plannedQty: String(planned), reason: 'تحضير الصباح' });
      const outQty = p[2] === 'قطعة' ? Math.max(1, Math.round(planned * between(0.92, 1.0))) : Math.round(planned * between(0.94, 1.01));
      await production.complete(C, U, o.id, {
        outputQty: String(outQty), extraCost: 0,
        lines: o.lines.map((l) => ({ itemId: l.itemId, quantity: String(Math.round(Number(l.standardQty) * between(0.98, 1.05))) })),
      });
    }
  }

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
    const d = await stock.createDoc(C, U, { type: 'TRANSFER', branchId: main.id, toBranchId: second.id, date: day, reason: P.transferReason, lines });
    await stock.postDoc(C, U, d.id);
  }

  const HOURS = P.hours;
  let orders = 0;
  async function sell(day: string, branchId: string, deviceId: string, base: number) {
    // وردية اليوم: تفتح 6:30 ص وتُغلق بعد منتصف الليل بعد عدّ النقد (وردية اليوم الحالي تبقى مفتوحة)
    const isToday = day === today();
    const shiftId = randomUUID();
    const openedAt = at(day, 6, 30);
    const opening = 50000;
    await prisma.shift.create({ data: {
      id: shiftId, branchId, deviceId, userId: cashiers[0].id, openedAt, openingCash: opening, businessDate: new Date(`${day}T00:00:00Z`),
    } });
    const dow = new Date(`${day}T12:00:00Z`).getUTCDay();
    const factor = dow === 4 || dow === 5 ? 1.3 : dow === 6 ? 1.1 : 1;
    const count = Math.round(base * factor * between(0.85, 1.15));
    const ids: string[] = [];
    for (let k = 0; k < count; k++) {
      const type = pick(P.typeMix);
      const provider = type === 'DELIVERY' ? pick<(typeof providers)[number] | null>([[providers[0], 50], [providers[1], 35], [null, 15]]) : null;
      const n = pick(P.basket);
      const lines: { p: (typeof products)[number]; q: number; unit: number; mod?: { id: string; name: string; price: number } }[] = [];
      for (let j = 0; j < n; j++) {
        const p = pick(products.map((x) => [x, x.weight] as [typeof x, number]));
        const mod = p.pool.length && rnd() < MOD_RATE ? p.pool[Math.floor(rnd() * p.pool.length)].row : undefined;
        const unit = (provider ? Math.round((p.price * (10000 + provider.markupBp)) / 10000) : p.price) + (mod?.price ?? 0);
        const ex = lines.find((l) => l.p.id === p.id && l.mod?.id === mod?.id);
        if (ex) ex.q++; else lines.push({ p, q: 1, unit, mod });
      }
      const items = lines.map((l) => ({ ...l, net: Math.round((l.unit * l.q * 10000) / 11500) }));
      const net = items.reduce((s, i) => s + i.net, 0);
      const discount = rnd() < 0.05 ? Math.round(net * 0.1) : 0;
      const subtotal = net - discount;
      const vat = Math.round(subtotal * 0.15);
      const total = subtotal + vat;
      const voided = rnd() < 0.01;
      const created = at(day, pick(HOURS), Math.floor(rnd() * 60));
      if (created.getTime() > Date.now()) continue;
      const id = randomUUID();
      await prisma.order.create({ data: {
        id, companyId: C, branchId, deviceId, shiftId, businessDate: new Date(`${day}T00:00:00Z`), userId: cashiers[Math.floor(rnd() * cashiers.length)].id,
        orderNumber: k + 1, type, status: voided ? 'VOIDED' : 'PAID', subtotal, discount, discountById: discount ? U : null,
        vatAmount: vat, total, createdAt: created, paidAt: created, syncedAt: created, deliveryProviderId: provider?.id ?? null,
        // وقت الخدمة: أخذ الطلب 30–150 ث، والتحضير والتسليم 1–6 د (أبطأ في الذروة)
        startedAt: new Date(created.getTime() - Math.round(between(30, 150)) * 1000),
        ...(type === 'DRIVE_THRU' && !voided ? {
          carPlate: `${pick([['أ ب ح', 2], ['ر س ع', 2], ['ك ل م', 1], ['ط ه د', 1]])} ${Math.floor(between(1000, 9999))}`,
          carColor: pick([['أبيض', 5], ['أسود', 3], ['فضي', 3], ['رمادي', 2], ['أحمر', 1], ['أزرق', 1]]),
          deliveredAt: new Date(created.getTime() + Math.round(between(60, [8, 9, 19, 20, 21].includes(created.getUTCHours() + 3) ? 360 : 240)) * 1000),
        } : {}),
        voidedById: voided ? U : null, voidReason: voided ? 'طلب خاطئ' : null, voidedAt: voided ? created : null,
        items: { create: items.map((i) => ({ id: randomUUID(), productId: i.p.id, nameSnapshot: i.p.name, quantity: i.q, unitPrice: i.unit, taxRateBp: 1500, lineTotal: i.net,
          modifiers: i.mod ? [{ id: i.mod.id, name: i.mod.name, price: i.mod.price }] : undefined })) },
        payments: voided ? undefined : { create: (() => {
          // مدى غالبًا، ثم النقد والبطاقات الائتمانية، وأحيانًا دفع مختلط (نقد + مدى)
          const code = provider ? 'ONLINE' : pick<string>([['MADA', 55], ['CASH', 22], ['CARD', 18], ['SPLIT', 5]]);
          const pay = (c: string, amount: number, tendered?: number) => ({
            id: randomUUID(), method: (c === 'MADA' ? 'CARD' : c) as 'CASH' | 'CARD' | 'ONLINE', tenderId: tenderId.get(c), amount, tendered, createdAt: created,
          });
          if (code !== 'SPLIT' || total < 2000) return [pay(code === 'SPLIT' ? 'MADA' : code, total, code === 'CASH' ? Math.ceil(total / 500) * 500 : undefined)];
          const cash = Math.floor(total / 2 / 100) * 100;
          return [pay('CASH', cash, cash), pay('MADA', total - cash)];
        })() },
      } });
      // خصم المكونات بنفس آلية المزامنة من الكاشير
      await stock.onOrderSynced(id);
      ids.push(id);
    }
    orders += ids.length;
    if (!isToday) {
      const cash = await prisma.payment.aggregate({ where: { method: 'CASH', order: { shiftId, status: 'PAID' } }, _sum: { amount: true } });
      const expected = opening + (cash._sum.amount ?? 0);
      // فرق صندوق بسيط في بعض الأيام (عجز أو زيادة)
      const diff = rnd() < 0.15 ? pick([[-1000, 3], [-500, 4], [500, 2], [-2000, 1]]) : 0;
      await prisma.shift.update({ where: { id: shiftId }, data: { closedAt: at(addDays(day, 1), 0, 5), expectedCash: expected, closingCash: expected + diff } });
    }
  }

  async function stamp(marker: Date, day: string) {
    const base = at(day, 6);
    await prisma.$executeRaw`UPDATE "StockMovement" SET "createdAt" = ${base}::timestamp + ("createdAt" - ${marker}::timestamp)
      WHERE "companyId" = ${C}::uuid AND "createdAt" >= ${marker}::timestamp`;
    await prisma.$executeRaw`UPDATE "JournalEntry" SET "createdAt" = ${base}::timestamp + ("createdAt" - ${marker}::timestamp),
      "date" = CASE WHEN "date" >= ${marker}::timestamp THEN ${base}::timestamp ELSE "date" END
      WHERE "companyId" = ${C}::uuid AND "createdAt" >= ${marker}::timestamp`;
  }

  // ═════════════ تشغيل الأيام ═════════════
  const usageMain = usage(ORD_MAIN);
  const usageSecond = usage(ORD_SECOND);
  const prepTotal = new Map<string, number>(PREP.map((p) => [p[0], (usageMain.get(p[0]) ?? 0) + (usageSecond.get(p[0]) ?? 0)]));
  const mainRaw = new Map(usageMain);
  for (const p of PREP) {
    for (const [n, q] of p[4]) mainRaw.set(n, (mainRaw.get(n) ?? 0) + (q / p[3]) * (prepTotal.get(p[0]) ?? 0) * 1.05);
    mainRaw.delete(p[0]);
  }
  const secondRaw = new Map([...usageSecond].filter(([n]) => !PREP.some((p) => p[0] === n)));
  const prepFor = (u: Map<string, number>, days: number) => new Map(PREP.map((p) => [p[0], (u.get(p[0]) ?? 0) * days]));

  const start = addDays(today(), -(DAYS - 1));
  for (let i = 0; i < DAYS; i++) {
    const day = addDays(start, i);
    const marker = new Date(Date.now() - 1000);
    await restock(main.id, day, mainRaw, i === 0 ? 6 : 5);
    await restock(second.id, day, secondRaw, i === 0 ? 6 : 5);
    await produce(day, prepFor(prepTotal, 2));
    await transfer(day, prepFor(usageSecond, 2));
    await sell(day, main.id, devices[0].id, ORD_MAIN);
    await sell(day, second.id, devices[1].id, ORD_SECOND);

    if (i === 3) {
      // مرتجع جزئي: كريمة تالفة من أول فاتورة ألبان
      const [retItem, retQty] = P.returnItem ?? ['', 0];
      const inv = retItem ? await prisma.purchaseInvoice.findFirst({ where: { companyId: C, supplierId: supplierOf.get(retItem) }, orderBy: { date: 'asc' } }) : null;
      if (inv) {
        const r = await purchases.returnable(C, inv.id);
        const line = r.lines.find((l) => l.itemName === retItem);
        if (line && Number(line.remainingBaseQty) >= retQty) {
          const ret = await purchases.createReturn(C, U, inv.id, { date: day, reason: P.returnReason, lines: [{ invoiceLineId: line.invoiceLineId, baseQty: String(retQty) }] });
          await purchases.postReturn(C, U, ret.id);
        }
      }
    }
    if (i % 7 === 6) {
      // لا نُهدر أكثر من الموجود فعلًا
      const wasteQty = Math.min(P.wasteQty, Math.floor(await levelOf(second.id, idOf(P.wasteItem))));
      if (wasteQty > 0) {
        const w = await stock.createDoc(C, U, { type: 'WASTE', branchId: second.id, date: day, reason: P.wasteReason, lines: [{ itemId: idOf(P.wasteItem), quantity: String(wasteQty) }] });
        await stock.postDoc(C, U, w.id);
      }
    }
    if (i % 10 === 9) {
      for (const s of supplierIds) {
        const bal = await prisma.journalLine.aggregate({ where: { account: '2100', supplierId: s }, _sum: { credit: true, debit: true } });
        const due = Number(bal._sum.credit ?? 0) - Number(bal._sum.debit ?? 0);
        if (due > 10000) await purchases.addPayment(C, U, { supplierId: s, date: day, amount: Math.round(due * 0.6), method: rnd() < 0.7 ? 'BANK' : 'CASH', reference: `TRX-${1000 + i}` });
      }
    }
    if (i === DAYS - 2) {
      const lines = [];
      for (const n of P.countItems) {
        const have = await levelOf(second.id, idOf(n));
        lines.push({ itemId: idOf(n), quantity: String(Math.max(0, Math.round(have * between(0.95, 1.01)))) });
      }
      const c = await stock.createDoc(C, U, { type: 'COUNT', branchId: second.id, date: day, reason: 'جرد أسبوعي', lines });
      await stock.postDoc(C, U, c.id);
    }
    await stamp(marker, day);
    opts.onDay?.(i + 1, DAYS);
  }

  // أمر تحضير مخطط لليوم وفاتورة مسودة لعرض الدورة
  if (P.plannedPrep) await production.create(C, U, { branchId: main.id, date: today(), outputItemId: idOf(P.plannedPrep[0]), plannedQty: String(P.plannedPrep[1]), reason: 'تحضير المساء' });
  await purchases.createInvoice(C, U, {
    supplierId: supplierOf.get(P.draftInvoice.item)!, branchId: main.id, supplierInvoiceNo: `INV-${invoiceSeq++}`, date: today(),
    lines: [{ itemId: idOf(P.draftInvoice.item), unit: 'PURCHASE', quantity: String(P.draftInvoice.qty), unitPrice: String(P.draftInvoice.unitPriceHalalas), lineDiscount: 0, taxRateBp: 1500 }],
  });

  // التوريد: العليا فرع بمطبخ مركزي يحضّر ويورّد، والملقا (امتياز) تستلم منها بسيارتها بأسعار قائمة التوريد، وطلب ينتظر المراجعة
  await prisma.branch.update({ where: { id: second.id }, data: { supplySourceId: main.id, deliveryMode: 'PICKUP' } });
  // مستودع جدة: موقع مخزون لا يبيع، يظهر في تبويب «المستودعات والمصانع»
  await prisma.branch.create({ data: { companyId: C, code: 'WH-JED', name: 'مستودع جدة', city: 'جدة', locationType: 'WAREHOUSE' } });
  // الأسطول: سيارة مبرّدة بتأمين يقترب انتهاؤه (تنبيه)، وسائق مسجّل، وسيارة وسائق لشركة الامتياز
  const inDays = (n: number) => new Date(`${addDays(today(), n)}T00:00:00Z`);
  await prisma.vehicle.create({
    data: {
      companyId: C, name: 'سيارة التوزيع 1', plate: 'ر س ع 4521', kind: 'VAN', refrigerated: true, capacityKg: 1500,
      registrationExpiry: inDays(240), insuranceExpiry: inDays(18), inspectionExpiry: inDays(120), odometerKm: 48200, nextServiceKm: 50000,
    },
  });
  await prisma.driver.create({ data: { companyId: C, name: 'سالم العتيبي', phone: '0551234567', licenseNumber: '1098765432', licenseExpiry: inDays(400) } });
  await prisma.vehicle.create({ data: { companyId: C, franchiseeId: fr.id, name: 'ونيت الامتياز', plate: 'د ه و 7310', kind: 'PICKUP', capacityKg: 800, registrationExpiry: inDays(300), insuranceExpiry: inDays(200) } });
  await prisma.driver.create({ data: { companyId: C, franchiseeId: fr.id, name: 'فهد الشمري', phone: '0559876543', licenseExpiry: inDays(25) } });
  const supply = new SupplyService(prisma);
  const costs = await prisma.stockLevel.findMany({ where: { branchId: main.id } });
  await supply.savePriceList(C, null, {
    name: 'أسعار توريد الامتياز', validFrom: new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10),
    prices: costs.map((l) => {
      const unit = Number(l.quantity) > 0 ? Number(l.value) / Number(l.quantity) : Number(l.lastCost);
      return { itemId: l.itemId, unitPrice: (unit * 1.2).toFixed(6) };
    }).filter((x) => Number(x.unitPrice) > 0),
  });
  const pars = [];
  for (const n of P.parItems) {
    const have = Math.ceil(await levelOf(second.id, idOf(n)));
    if (have > 0) pars.push({ itemId: idOf(n), minQty: String(have), maxQty: String(have * 2) });
  }
  if (pars.length) {
    await supply.setParLevels(C, second.id, pars);
    const sug = await supply.suggest(C, second.id);
    const lines = sug.items.filter((x) => Number(x.suggested) > 0).map((x) => ({ itemId: x.itemId, quantity: x.suggested, suggestedQty: x.suggested }));
    if (lines.length) await supply.create({ companyId: C, userId: U, branchIds: null }, { branchId: second.id, lines, submit: true, note: 'طلب الأسبوع' });
  }

  return { orders, days: DAYS, branches: [main, second].map((b) => ({ id: b.id, name: b.name })) };
}
