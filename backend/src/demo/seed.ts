/**
 * بيانات تجريبية لمقهى بفرعين، تُبنى داخل منشأة موجودة (شركة الديمو) عبر خدمات النظام نفسها،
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

// [الاسم، التصنيف، الوحدة الأساسية، وحدة الشراء، المعامل، سعر وحدة الشراء قبل الضريبة، حد الطلب]
type Raw = [string, string, string, string, number, number, number];
const RAW: Raw[] = [
  ['بن إسبريسو', 'بن', 'جم', 'كيس 1 كجم', 1000, 95, 3000],
  ['بن قهوة سعودية', 'بن', 'جم', 'كيس 500 جم', 500, 45, 1000],
  ['حليب كامل الدسم', 'ألبان', 'مل', 'كرتون 12 لتر', 12000, 66, 24000],
  ['حليب مكثف محلى', 'ألبان', 'جم', 'كرتون 24 علبة', 9600, 110, 2000],
  ['كريمة خفق', 'ألبان', 'مل', 'كرتون 12 لتر', 12000, 140, 3000],
  ['جبن ماسكاربوني', 'ألبان', 'جم', 'علبة 500 جم', 500, 28, 1000],
  ['بسكويت أصابع', 'مخبوزات', 'جم', 'علبة 400 جم', 400, 18, 800],
  ['كروسان مجمد', 'مخبوزات', 'حبة', 'كرتون 60', 60, 150, 40],
  ['كوكيز جاهز', 'مخبوزات', 'حبة', 'علبة 24', 24, 60, 24],
  ['بودرة ماتشا', 'بودرات', 'جم', 'علبة 500 جم', 500, 160, 300],
  ['شاي أسود', 'شاي', 'جم', 'علبة 500 جم', 500, 30, 300],
  ['هيل', 'بهارات', 'جم', 'كيس 500 جم', 500, 60, 200],
  ['سكر', 'أخرى', 'جم', 'كيس 10 كجم', 10000, 45, 3000],
  ['ثلج', 'أخرى', 'جم', 'كيس 10 كجم', 10000, 12, 10000],
  ['أكواب ورقية', 'تغليف', 'حبة', 'كرتون 1000', 1000, 180, 500],
  ['أغطية أكواب', 'تغليف', 'حبة', 'كرتون 1000', 1000, 90, 500],
  ['مياه صغيرة', 'مشروبات', 'حبة', 'كرتون 40', 40, 12, 40],
  ['حليب شوفان', 'ألبان', 'مل', 'كرتون 6 لتر', 6000, 78, 3000],
  ['حليب لوز', 'ألبان', 'مل', 'كرتون 6 لتر', 6000, 84, 3000],
  ['سيرب فانيلا', 'نكهات', 'مل', 'عبوة 750 مل', 750, 38, 500],
  ['سيرب بندق', 'نكهات', 'مل', 'عبوة 750 مل', 750, 38, 500],
  ['صوص كراميل', 'نكهات', 'مل', 'عبوة 1 لتر', 1000, 42, 500],
];
// المحضّرات داخليًا: [الاسم، التصنيف، الوحدة، الناتج القياسي، المكونات]
type Prep = [string, string, string, number, [string, number][]];
const PREP: Prep[] = [
  ['كيكة تيراميسو', 'حلويات محضرة', 'قطعة', 12, [['بن إسبريسو', 60], ['كريمة خفق', 900], ['جبن ماسكاربوني', 1000], ['بسكويت أصابع', 600], ['سكر', 200]]],
  ['كولد برو مركز', 'مشروبات محضرة', 'مل', 5000, [['بن إسبريسو', 450]]],
];
const CUP: [string, number][] = [['أكواب ورقية', 1], ['أغطية أكواب', 1]];
// المنيو: [الاسم، التصنيف، السعر شامل الضريبة، الوزن في المبيعات، الوصفة، إضافات القهوة؟]
type Menu = [string, string, number, number, [string, number][], boolean];
const MENU: Menu[] = [
  ['إسبريسو', 'قهوة ساخنة', 9, 7, [['بن إسبريسو', 18], ['أكواب ورقية', 1]], true],
  ['أمريكانو', 'قهوة ساخنة', 12, 10, [['بن إسبريسو', 18], ...CUP], true],
  ['لاتيه', 'قهوة ساخنة', 15, 15, [['بن إسبريسو', 18], ['حليب كامل الدسم', 220], ...CUP], true],
  ['كابتشينو', 'قهوة ساخنة', 15, 9, [['بن إسبريسو', 18], ['حليب كامل الدسم', 160], ...CUP], true],
  ['سبانش لاتيه', 'قهوة ساخنة', 17, 13, [['بن إسبريسو', 18], ['حليب كامل الدسم', 200], ['حليب مكثف محلى', 30], ...CUP], true],
  ['آيس لاتيه', 'قهوة باردة', 16, 13, [['بن إسبريسو', 18], ['حليب كامل الدسم', 200], ['ثلج', 150], ...CUP], true],
  ['آيس سبانش لاتيه', 'قهوة باردة', 18, 15, [['بن إسبريسو', 18], ['حليب كامل الدسم', 200], ['حليب مكثف محلى', 30], ['ثلج', 150], ...CUP], true],
  ['كولد برو', 'قهوة باردة', 16, 7, [['كولد برو مركز', 250], ['ثلج', 150], ...CUP], false],
  ['قهوة سعودية', 'قهوة سعودية', 20, 5, [['بن قهوة سعودية', 30], ['هيل', 5]], false],
  ['شاي كرك', 'شاي', 10, 8, [['شاي أسود', 6], ['حليب كامل الدسم', 120], ['حليب مكثف محلى', 20], ['هيل', 1], ['سكر', 10], ...CUP], false],
  ['آيس ماتشا لاتيه', 'مشروبات أخرى', 19, 6, [['بودرة ماتشا', 4], ['حليب كامل الدسم', 220], ['ثلج', 150], ...CUP], false],
  ['كيكة تيراميسو', 'حلويات ومخبوزات', 21, 7, [['كيكة تيراميسو', 1]], false],
  ['كروسان زبدة', 'حلويات ومخبوزات', 9, 8, [['كروسان مجمد', 1]], false],
  ['كوكيز', 'حلويات ومخبوزات', 8, 6, [['كوكيز جاهز', 1]], false],
  ['مياه', 'مشروبات أخرى', 2, 4, [['مياه صغيرة', 1]], false],
];
// للمنيو الإلكتروني: [السعرات، الوصف] — قيم توضيحية للبيانات التجريبية
const MENU_INFO: Record<string, [number, string]> = {
  'إسبريسو': [5, 'جرعة مركّزة من بن مختص محمّص محليًا'],
  'أمريكانو': [10, 'إسبريسو مع ماء ساخن'],
  'لاتيه': [190, 'إسبريسو مع حليب مبخّر ورغوة خفيفة'],
  'كابتشينو': [130, 'إسبريسو مع حليب ورغوة كثيفة'],
  'سبانش لاتيه': [260, 'لاتيه بالحليب المكثّف المحلّى'],
  'آيس لاتيه': [170, 'إسبريسو مع حليب بارد وثلج'],
  'آيس سبانش لاتيه': [240, 'الحليب المكثّف مع الإسبريسو على الثلج'],
  'كولد برو': [15, 'قهوة منقوعة على البارد 18 ساعة'],
  'قهوة سعودية': [20, 'بالهيل، تقدم في دلة صغيرة مع فناجين'],
  'شاي كرك': [180, 'شاي بالحليب والهيل'],
  'آيس ماتشا لاتيه': [200, 'ماتشا يابانية مع حليب بارد'],
  'كيكة تيراميسو': [420, 'تحضير يومي في فرع العليا'],
  'كروسان زبدة': [270, 'يُخبز طازجًا كل صباح'],
  'كوكيز': [210, 'بقطع الشوكولاتة'],
  'مياه': [0, '330 مل'],
};
const SUPPLIERS: [string, string[]][] = [
  ['محمصة البن المختص', ['بن إسبريسو', 'بن قهوة سعودية']],
  ['شركة الألبان الطازجة', ['حليب كامل الدسم', 'حليب مكثف محلى', 'كريمة خفق', 'جبن ماسكاربوني', 'حليب شوفان', 'حليب لوز']],
  ['مخابز الصباح', ['كروسان مجمد', 'كوكيز جاهز', 'بسكويت أصابع']],
  ['توزيع مستلزمات المقاهي', ['سيرب فانيلا', 'سيرب بندق', 'صوص كراميل', 'بودرة ماتشا', 'شاي أسود', 'هيل', 'سكر', 'ثلج', 'أكواب ورقية', 'أغطية أكواب', 'مياه صغيرة']],
];

const sar = (x: number) => Math.round(x * 100);
const today = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const at = (d: string, h: number, m = 0) => new Date(`${d}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+03:00`);

export interface DemoSeedResult { orders: number; days: number; branches: { id: string; name: string }[] }

/**
 * يملأ منشأة الديمو. company و adminUserId موجودان مسبقًا (أُنشئا عند التسجيل).
 * يُنشئ الفروع والأجهزة والكاشيرية والمنيو والمخزون والعمليات.
 */
export async function seedCoffeeDemo(
  prisma: PrismaService,
  opts: { companyId: string; adminUserId: string; days?: number; ordersPerDay?: [number, number]; onDay?: (i: number, of: number) => void },
): Promise<DemoSeedResult> {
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
    ? await prisma.branch.update({ where: { id: first.id }, data: { name: 'فرع العليا (والتحضير)', city: 'الرياض', district: 'العليا', street: 'طريق الملك فهد', buildingNumber: '2121', postalCode: '12211' } })
    : await prisma.branch.create({ data: { companyId: C, name: 'فرع العليا (والتحضير)', city: 'الرياض' } });
  const second = await prisma.branch.create({ data: { companyId: C, name: 'فرع الملقا', city: 'الرياض', district: 'الملقا', street: 'طريق أنس بن مالك', buildingNumber: '3344', postalCode: '13521' } });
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
    companyId: C, code: 'FR-001', name: 'مؤسسة الملقا للضيافة', vatNumber: '310987654300003', crNumber: '1010765432',
    contactName: 'أبو فيصل', phone: '0550000000', royaltyBp: 600, marketingBp: 200, marketingThreshold: 15000000,
  } });
  await prisma.branch.update({ where: { id: main.id }, data: { code: 'BR-0001', regionId: north.id, costCenter: 'CC-1001', warehouseCode: 'WH-1001', paymentProvider: 'جيديا' } });
  await prisma.branch.update({ where: { id: second.id }, data: { code: 'BR-0002', regionId: north.id, ownership: 'FRANCHISE', franchiseeId: fr.id, paymentProvider: 'نيوليب' } });
  await prisma.company.update({ where: { id: C }, data: {
    menuNote: 'الأسعار شاملة ضريبة القيمة المضافة 15%',
    orderTypes: ['DRIVE_THRU', 'TAKEAWAY', 'DINE_IN', 'DELIVERY'],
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
      companyId: C, name: r[0], type: r[1] === 'تغليف' ? 'PACKAGING' : r[0] === 'مياه صغيرة' ? 'RESALE' : 'RAW', categoryId: cats.get(r[1]), group: r[1], baseUnit: r[2], purchaseUnit: r[3],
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
  const milk = await prisma.modifierGroup.create({ data: { companyId: C, name: 'نوع الحليب', minSelect: 0, maxSelect: 1,
    modifiers: { create: [{ name: 'حليب عادي', price: 0 }, { name: 'حليب شوفان', price: sar(3) }, { name: 'حليب لوز', price: sar(3) }] } } });
  const extras = await prisma.modifierGroup.create({ data: { companyId: C, name: 'إضافات', minSelect: 0, maxSelect: 4,
    modifiers: { create: [{ name: 'شوت إسبريسو إضافي', price: sar(4) }, { name: 'نكهة فانيلا', price: sar(2) }, { name: 'نكهة بندق', price: sar(2) }, { name: 'صوص كراميل', price: sar(2) }] } } });
  const sugar = await prisma.modifierGroup.create({ data: { companyId: C, name: 'السكر', minSelect: 0, maxSelect: 1,
    modifiers: { create: [{ name: 'بدون سكر', price: 0 }, { name: 'سكر خفيف', price: 0 }, { name: 'سكر عادي', price: 0 }] } } });
  // وصفات الإضافات: الحليب البديل يحل محل الحليب العادي بكمية وصفة المنتج، والباقي يُضاف بكميته
  const modByName = new Map((await prisma.modifier.findMany({ where: { groupId: { in: [milk.id, extras.id] } } })).map((m) => [m.name, m]));
  const MOD_RECIPES: [string, string, number | 'replace'][] = [
    ['حليب شوفان', 'حليب شوفان', 'replace'], ['حليب لوز', 'حليب لوز', 'replace'],
    ['شوت إسبريسو إضافي', 'بن إسبريسو', 18], ['نكهة فانيلا', 'سيرب فانيلا', 15], ['نكهة بندق', 'سيرب بندق', 15], ['صوص كراميل', 'صوص كراميل', 15],
  ];
  for (const [mod, it, q] of MOD_RECIPES) {
    await stock.setModifierRecipe(C, modByName.get(mod)!.id, [q === 'replace'
      ? { itemId: idOf(it), replacesItemId: idOf('حليب كامل الدسم') }
      : { itemId: idOf(it), quantity: String(q) }]);
  }
  const saleMods = MOD_RECIPES.map(([mod]) => modByName.get(mod)!);
  const products: { id: string; name: string; price: number; weight: number; mods: boolean }[] = [];
  for (const [i, m] of MENU.entries()) {
    // المياه منتج جاهز (RD) يُخصم صنف مخزونه نفسه، والباقي مُحضّر بوصفة (FG)
    const rd = m[0] === 'مياه';
    const p = await prisma.product.create({ data: {
      companyId: C, categoryId: menuCats.get(m[1])!, name: m[0], price: sar(m[2]), sortOrder: i,
      kind: rd ? 'RD' : 'FG', stockItemId: rd ? idOf('مياه صغيرة') : null,
      calories: MENU_INFO[m[0]]?.[0] ?? null, description: MENU_INFO[m[0]]?.[1] ?? null,
    } });
    await stock.setRecipe(C, p.id, m[4].map(([n, q]) => ({ itemId: idOf(n), quantity: String(q) })));
    if (m[5]) {
      await prisma.productModifierGroup.createMany({ data: [milk, extras, sugar].map((g, k) => ({ productId: p.id, groupId: g.id, sortOrder: k })) });
    } else if (m[1] === 'شاي' || m[0] === 'قهوة سعودية') {
      await prisma.productModifierGroup.create({ data: { productId: p.id, groupId: sugar.id } });
    }
    products.push({ id: p.id, name: m[0], price: sar(m[2]), weight: m[3], mods: m[5] });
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
  const AVG_ITEMS = 1.8;
  const MOD_RATE = 0.3;
  const usage = (ordersPerDay: number) => {
    const u = new Map<string, number>();
    for (const m of MENU) {
      const sold = (ordersPerDay * AVG_ITEMS * m[3]) / totalW;
      for (const [n, q] of m[4]) u.set(n, (u.get(n) ?? 0) + q * sold);
      // نحو 30% من مشروبات القهوة تُطلب مع إضافة، موزعة بالتساوي على الإضافات الست
      if (m[5]) for (const [, it, q] of MOD_RECIPES) u.set(it, (u.get(it) ?? 0) + (q === 'replace' ? 200 : q) * sold * (MOD_RATE / MOD_RECIPES.length));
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
    const d = await stock.createDoc(C, U, { type: 'TRANSFER', branchId: main.id, toBranchId: second.id, date: day, reason: 'تزويد فرع الملقا بالمحضّرات', lines });
    await stock.postDoc(C, U, d.id);
  }

  // ساعات المقهى: ذروة الصباح والمساء
  const HOURS: [number, number][] = [[7, 6], [8, 9], [9, 8], [10, 5], [11, 4], [12, 4], [13, 4], [14, 4], [15, 6], [16, 8], [17, 7], [18, 6], [19, 8], [20, 9], [21, 8], [22, 6], [23, 3]];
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
      const type = pick<'DRIVE_THRU' | 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY'>([['DRIVE_THRU', 40], ['DINE_IN', 15], ['TAKEAWAY', 27], ['DELIVERY', 18]]);
      const provider = type === 'DELIVERY' ? pick<(typeof providers)[number] | null>([[providers[0], 50], [providers[1], 35], [null, 15]]) : null;
      const n = pick([[1, 45], [2, 35], [3, 15], [4, 5]]);
      const lines: { p: (typeof products)[number]; q: number; unit: number; mod?: (typeof saleMods)[number] }[] = [];
      for (let j = 0; j < n; j++) {
        const p = pick(products.map((x) => [x, x.weight] as [typeof x, number]));
        const mod = p.mods && rnd() < MOD_RATE ? saleMods[Math.floor(rnd() * saleMods.length)] : undefined;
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
      const inv = await prisma.purchaseInvoice.findFirst({ where: { companyId: C, supplierId: supplierOf.get('كريمة خفق') }, orderBy: { date: 'asc' } });
      if (inv) {
        const r = await purchases.returnable(C, inv.id);
        const line = r.lines.find((l) => l.itemName === 'كريمة خفق');
        if (line && Number(line.remainingBaseQty) >= 2000) {
          const ret = await purchases.createReturn(C, U, inv.id, { date: day, reason: 'كريمة منتهية عند الاستلام', lines: [{ invoiceLineId: line.invoiceLineId, baseQty: '2000' }] });
          await purchases.postReturn(C, U, ret.id);
        }
      }
    }
    if (i % 7 === 6) {
      const w = await stock.createDoc(C, U, { type: 'WASTE', branchId: second.id, date: day, reason: 'حليب منتهي الصلاحية', lines: [{ itemId: idOf('حليب كامل الدسم'), quantity: '2000' }] });
      await stock.postDoc(C, U, w.id);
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
      for (const n of ['حليب كامل الدسم', 'بن إسبريسو', 'أكواب ورقية', 'كروسان مجمد']) {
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
  await production.create(C, U, { branchId: main.id, date: today(), outputItemId: idOf('كيكة تيراميسو'), plannedQty: '24', reason: 'تحضير المساء' });
  await purchases.createInvoice(C, U, {
    supplierId: supplierOf.get('بن إسبريسو')!, branchId: main.id, supplierInvoiceNo: `INV-${invoiceSeq++}`, date: today(),
    lines: [{ itemId: idOf('بن إسبريسو'), unit: 'PURCHASE', quantity: '10', unitPrice: '9500', lineDiscount: 0, taxRateBp: 1500 }],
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
  for (const n of ['حليب كامل الدسم', 'بن إسبريسو', 'أكواب ورقية', 'كروسان مجمد']) {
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
