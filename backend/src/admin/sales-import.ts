import { randomBytes, randomUUID } from 'crypto';
import { OrderType, PaymentMethod, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { hashPassword } from '../auth/crypto';
import { businessDateOf, tzOffsetMs } from '../org/business-day';
import { rollupDays } from '../reports/rollup';

/**
 * استيراد المبيعات التاريخية من النظام السابق (فودكس أو غيره) لتعمل عليها كل التقارير والمقارنات.
 * سطر لكل صنف في الفاتورة، والفاتورة تُجمع برقمها في فرعها. المستورد:
 *  - لا يُرسل لهيئة الزكاة (أُبلغ عنه في النظام السابق) ولا يخصم مخزونًا ولا تُرحَّل له قيود.
 *  - يُنسب لجهاز ومستخدم «النظام السابق» في كل فرع، وتُغلق أيامه وتُلخَّص للتقارير.
 *  - لا يُقبل في يوم عمل له مبيعات فعلية في النظام (منعًا للازدواج)، وإعادة الملف نفسه لا تكرر شيئًا.
 */

type Row = Record<string, unknown>;
export interface SalesImportResult { created: number; updated: number; errors: { row: number; message: string }[] }

const SOURCE = 'FOODICS';
/** حدود أعمدة Int في القاعدة: قيمة أكبر تُفشل الدفعة كلها، فتُرفض الفاتورة بدلًا من ذلك */
const MAX_INT = 2_000_000_000;
const MAX_QTY = 1_000_000;
const str = (v: unknown) => (v == null ? '' : String(v).trim());
class RowError extends Error {}

const TYPES: [RegExp, OrderType][] = [
  [/محلي|صالة|dine/i, 'DINE_IN'], [/توصيل|delivery/i, 'DELIVERY'], [/سيار|درايف|drive/i, 'DRIVE_THRU'], [/سفري|استلام|take|pick/i, 'TAKEAWAY'],
];
const METHODS: [RegExp, PaymentMethod][] = [
  [/نقد|كاش|cash/i, 'CASH'], [/شبكة|مدى|بطاق|فيزا|ماستر|card|mada|visa|master|apple|أبل/i, 'CARD'], [/اونلاين|أونلاين|تطبيق|online|app/i, 'ONLINE'],
];

const money = (v: unknown, label: string, required = true) => {
  const s = str(v).replace(/,/g, '');
  if (!s) {
    if (required) throw new RowError(`${label} مطلوب`);
    return 0;
  }
  const n = Number(s);
  if (!isFinite(n) || n < 0) throw new RowError(`${label} غير صحيح`);
  if (n * 100 > MAX_INT) throw new RowError(`${label} كبير جدًا`);
  return Math.round(n * 100);
};

/** «2026-03-14 21:05» أو «14/03/2026 21:05» أو رقم تاريخ Excel — بالتوقيت المحلي للفرع */
export function parseLocal(v: unknown, tz: string): Date {
  const s = str(v);
  let y: number, mo: number, d: number, h = 0, mi = 0, se = 0;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (m) [y, mo, d, h, mi, se] = [+m[1], +m[2], +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)];
  else if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s))) [d, mo, y, h, mi, se] = [+m[1], +m[2], +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)];
  else if (/^\d{5}(\.\d+)?$/.test(s)) {
    // رقم تاريخ Excel (أيام منذ 1899-12-30)
    const ms = Math.round((Number(s) - 25569) * 86400_000);
    const t = new Date(ms);
    [y, mo, d, h, mi, se] = [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), t.getUTCHours(), t.getUTCMinutes(), t.getUTCSeconds()];
  } else throw new RowError(`التاريخ «${s}» غير مفهوم؛ استخدم 2026-03-14 21:05`);
  const local = Date.UTC(y, mo - 1, d, h, mi, se);
  const check = new Date(local);
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || h > 23 || mi > 59) throw new RowError(`التاريخ «${s}» غير صحيح`);
  const at = new Date(local - tzOffsetMs(new Date(local), tz));
  if (at.getTime() > Date.now()) throw new RowError('تاريخ في المستقبل');
  return at;
}

interface Line { row: number; product: string; sku: string; qty: number; unit: number; discount: number; rate: number }
/** فاتورة بلا أسطر أصناف (تصدير «الطلبات» من فودكس): مجاميعها فقط */
interface Totals { gross: number; vat: number; discount: number }
interface Invoice {
  id: string; key: string; ref: string; refunded: boolean; originalRef: string | null; totals: Totals | null; branchId: string; rows: number[]; at: Date; businessDate: Date; type: OrderType; voided: boolean;
  method: PaymentMethod; customerPhone: string | null; lines: Line[];
}

/**
 * taxInclusive: هل أسعار الأصناف في النظام السابق شاملة الضريبة؟ (يحدد معادلة «تصدير الطلبات»:
 * الإجمالي = المجموع − الخصم + الرسوم + التقريب، وتُضاف الضريبة فوقه إن لم تكن شاملة)
 */
export async function importSales(prisma: PrismaService, companyId: string, scope: string[] | null, rows: Row[], taxInclusive = true): Promise<SalesImportResult> {
  const errors: { row: number; message: string }[] = [];
  const company = await prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { dayCutoffMinutes: true } });
  const branches = await prisma.branch.findMany({ where: { companyId }, select: { id: true, name: true, code: true, timezone: true, dayCutoffMinutes: true } });
  const branchOf = (v: string) => branches.find((b) => (b.code && b.code.toLowerCase() === v.toLowerCase()) || b.name === v);

  // ── 1) قراءة الأسطر وتجميعها في فواتير ──
  const invoices = new Map<string, Invoice>();
  const badKeys = new Map<string, string>();
  rows.forEach((r, i) => {
    const row = i + 2;
    let key = '';
    try {
      const ref = str(r.invoice);
      if (!ref) throw new RowError('رقم الفاتورة مطلوب');
      const bName = str(r.branch) || str(r.branchName);
      if (!bName) throw new RowError('الفرع مطلوب');
      const b = branchOf(str(r.branch)) ?? (str(r.branchName) ? branchOf(str(r.branchName)) : undefined);
      if (!b) throw new RowError(`الفرع «${bName}» غير موجود (اكتب اسمه أو رمزه كما في النظام)`);
      if (scope && !scope.includes(b.id)) throw new RowError(`الفرع «${bName}» خارج نطاق صلاحيتك`);
      key = `${b.id}|${ref}`;
      const product = str(r.product);
      const sku = str(r.sku);
      // سطر فاتورة بلا أصناف (تصدير «الطلبات» من فودكس): المجاميع فقط
      const orderLevel = !product && !sku && str(r.orderSubtotal) !== '';
      if (!product && !sku && !orderLevel) throw new RowError('اسم الصنف أو رمزه مطلوب (أو مجاميع الفاتورة)');
      const qtyS = str(r.quantity) || '1';
      const qty = Number(qtyS);
      if (!Number.isInteger(qty) || qty <= 0) throw new RowError('الكمية عدد صحيح موجب');
      if (qty > MAX_QTY) throw new RowError('الكمية كبيرة جدًا');
      const rate = str(r.taxRate) ? Number(str(r.taxRate).replace('%', '')) : 15;
      if (!isFinite(rate) || rate < 0 || rate > 100) throw new RowError('نسبة الضريبة غير صحيحة');
      const line: Line | null = orderLevel ? null : { row, product, sku, qty, unit: money(r.unitPrice, 'سعر الوحدة شامل الضريبة'), discount: money(r.discount, 'الخصم', false), rate: Math.round(rate * 100) };
      if (line && line.discount > line.unit * qty) throw new RowError('الخصم أكبر من قيمة السطر');
      let inv = invoices.get(key);
      if (!inv) {
        const tz = b.timezone || 'Asia/Riyadh';
        const at = parseLocal(r.createdAt, tz);
        const bd = str(r.businessDate);
        const businessDate = bd ? new Date(`${parseLocal(bd, 'UTC').toISOString().slice(0, 10)}T00:00:00Z`) : businessDateOf(at, b.dayCutoffMinutes ?? company.dayCutoffMinutes, tz);
        const typeS = str(r.type);
        const methodS = str(r.payment);
        const statusS = str(r.status);
        if (/pending|active|declined|معلق|مرفوض/i.test(statusS)) throw new RowError(`الفاتورة «${statusS}» لم تكتمل في النظام السابق؛ لا تُستورد`);
        const refunded = /return|refund|مرتجع/i.test(statusS);
        // المرتجع في التصدير قد يأتي بقيم سالبة: تُحفظ موجبة مع حالة «مرتجع»
        const amt = (v: unknown, label: string) => money(str(v).replace(/^-/, ''), label, false);
        let totals: Totals | null = null;
        if (orderLevel) {
          const sub = amt(r.orderSubtotal, 'المجموع'), disc = amt(r.orderDiscount, 'الخصم'), tax = amt(r.orderTaxes, 'الضريبة');
          const charges = amt(r.orderCharges, 'الرسوم');
          const rnd = Math.round(Number(str(r.rounding).replace(/,/g, '') || 0) * 100);
          if (!isFinite(rnd) || Math.abs(rnd) > MAX_INT) throw new RowError('التقريب غير صحيح');
          const gross = sub - disc + charges + rnd + (taxInclusive ? 0 : tax);
          if (gross + disc > MAX_INT) throw new RowError('إجمالي الفاتورة كبير جدًا');
          if (gross < 0 || tax > gross) throw new RowError('مجاميع الفاتورة غير متسقة (الضريبة أكبر من الإجمالي)');
          totals = { gross, vat: tax, discount: disc };
        }
        inv = {
          id: randomUUID(), key, ref, refunded, originalRef: str(r.originalInvoice) || null, totals,
          branchId: b.id, rows: [], at, businessDate,
          type: (typeS && TYPES.find(([re]) => re.test(typeS))?.[1]) || 'TAKEAWAY',
          voided: /ملغ|void|cancel/i.test(statusS) && !refunded,
          method: (methodS && METHODS.find(([re]) => re.test(methodS))?.[1]) || (methodS ? 'OTHER' : 'CASH'),
          customerPhone: str(r.customerPhone).replace(/[^\d+]/g, '') || null,
          lines: [],
        };
        if (statusS && !inv.voided && !refunded && !/مدفوع|مكتمل|paid|closed|done|complete/i.test(statusS)) {
          throw new RowError(`الحالة «${statusS}» غير مدعومة: مدفوعة أو ملغاة أو مرتجعة`);
        }
        invoices.set(key, inv);
      }
      inv.rows.push(row);
      if (line && inv.lines.reduce((s, l) => s + l.unit * l.qty, 0) + line.unit * line.qty > MAX_INT) throw new RowError('إجمالي الفاتورة كبير جدًا');
      if (line) inv.lines.push(line);
      else if (inv.lines.length || inv.rows.length > 1) throw new RowError(`الفاتورة ${ref} مكررة في ملف بلا أصناف`);
    } catch (e) {
      errors.push({ row, message: e instanceof RowError ? e.message : `خطأ غير متوقع: ${(e as Error).message}` });
      if (key) badKeys.set(key, str(r.invoice));
    }
  });
  // فاتورة فيها سطر خاطئ لا تُستورد ناقصة
  for (const [k, inv] of invoices) {
    if (badKeys.has(k)) {
      for (const r of inv.rows) errors.push({ row: r, message: `لم تُستورد الفاتورة ${inv.ref}: في أسطرها خطأ` });
      invoices.delete(k);
    }
  }
  const list = [...invoices.values()];
  if (!list.length) return { created: 0, updated: 0, errors: errors.sort((a, b) => a.row - b.row) };

  // ── 2) المكرر (استُورد سابقًا) وأيام لها مبيعات فعلية ──
  const refs = list.map((i) => i.ref);
  const existing = await prisma.order.findMany({ where: { companyId, importRef: { in: refs } }, select: { branchId: true, importRef: true } });
  const done = new Set(existing.map((e) => `${e.branchId}|${e.importRef}`));
  const days = [...new Map(list.map((i) => [`${i.branchId}|${i.businessDate.toISOString().slice(0, 10)}`, i])).values()];
  const live = await prisma.$queryRaw<{ b: string; d: string }[]>`
    SELECT DISTINCT "branchId"::text AS b, to_char("businessDate", 'YYYY-MM-DD') AS d FROM "Order"
    WHERE "companyId" = ${companyId}::uuid AND "importedFrom" IS NULL
      AND ("branchId", "businessDate") IN (${Prisma.join(days.map((i) => Prisma.sql`(${i.branchId}::uuid, ${i.businessDate.toISOString().slice(0, 10)}::date)`))})`;
  const liveDays = new Set(live.map((l) => `${l.b}|${l.d}`));
  // فترة أُقفلت (إقفال شهري): لا تتغير أرقامها بمبيعات مستوردة بعد الإقفال
  const closes = await prisma.periodClose.findMany({
    where: { branchId: { in: [...new Set(list.map((i) => i.branchId))] } },
    select: { branchId: true, periodStart: true, periodEnd: true },
  });
  const closedOn = (inv: Invoice) => {
    const at = new Date(inv.businessDate.getTime() + 9 * 3600_000);
    return closes.some((c) => c.branchId === inv.branchId && c.periodStart <= at && c.periodEnd > at);
  };
  let skipped = 0;
  const todo: Invoice[] = [];
  for (const inv of list) {
    const dayKey = `${inv.branchId}|${inv.businessDate.toISOString().slice(0, 10)}`;
    if (done.has(inv.key)) { skipped++; continue; }
    if (closedOn(inv)) {
      for (const r of inv.rows) errors.push({ row: r, message: `يوم ${dayKey.split('|')[1]} داخل فترة مقفلة لهذا الفرع؛ افتح الفترة أولًا إن أردت استيراده` });
      continue;
    }
    if (liveDays.has(dayKey)) {
      for (const r of inv.rows) errors.push({ row: r, message: `يوم ${dayKey.split('|')[1]} في هذا الفرع له مبيعات في النظام الجديد؛ لا تُستورد مبيعات قديمة فوقه` });
      continue;
    }
    todo.push(inv);
  }

  // الأصول قبل مرتجعاتها: المرتجع يشير لفاتورته فلا يُدخل في دفعة قبلها
  todo.sort((a, b) => Number(a.refunded) - Number(b.refunded));
  // الأصل من الفواتير التي ستُدخل الآن فقط (المرفوضة لا تُدخل فلا يُشار إليها)، ثم المستورد سابقًا من القاعدة
  const originals = new Map(todo.filter((i) => !i.refunded).map((i) => [`${i.branchId}|${i.ref}`, i.id]));
  const origRefs = todo.filter((i) => i.refunded && i.originalRef).map((i) => i.originalRef!);
  if (origRefs.length) {
    for (const o of await prisma.order.findMany({ where: { companyId, importRef: { in: origRefs } }, select: { id: true, branchId: true, importRef: true } })) {
      originals.set(`${o.branchId}|${o.importRef}`, o.id);
    }
  }

  // ── 3) الأصناف: بالرمز ثم بالاسم، وما لا يوجد يُنشأ مخفيًا في تصنيف «أصناف النظام السابق» ──
  const products = await prisma.product.findMany({
    where: { companyId }, select: { id: true, name: true, sku: true, parentId: true, sizeName: true, isActive: true },
    orderBy: [{ isActive: 'desc' }, { id: 'asc' }],
  });
  const bySku = new Map(products.filter((p) => p.sku).map((p) => [p.sku!.toLowerCase(), p.id]));
  // الاسم: المقاس يُكتب مع الاسم («لاتيه - كبير» أو «لاتيه كبير» أو «لاتيه (كبير)»)، والاسم وحده للصنف بلا مقاسات.
  // الصنف الأب (له مقاسات) لا يُباع بنفسه فلا يُطابَق
  const parents = new Set(products.map((p) => p.parentId).filter(Boolean));
  const byName = new Map<string, string>();
  const put = (k: string, id: string) => { if (!byName.has(k)) byName.set(k, id); };
  for (const p of products) {
    if (parents.has(p.id)) continue;
    if (p.sizeName) for (const k of [`${p.name} - ${p.sizeName}`, `${p.name} ${p.sizeName}`, `${p.name} (${p.sizeName})`]) put(k, p.id);
    else put(p.name, p.id);
  }
  let legacyCat: string | null = null;
  const productOf = async (l: Line) => {
    const hit = (l.sku && bySku.get(l.sku.toLowerCase())) || (l.product && byName.get(l.product));
    if (hit) return hit;
    if (!legacyCat) {
      const c = await prisma.category.findFirst({ where: { companyId, name: 'أصناف النظام السابق' } })
        ?? await prisma.category.create({ data: { companyId, name: 'أصناف النظام السابق', isActive: false, menuHidden: true } });
      legacyCat = c.id;
    }
    const name = l.product || l.sku;
    const p = await prisma.product.create({ data: { companyId, categoryId: legacyCat, name, sku: l.sku || null, price: l.unit, isActive: false, menuHidden: true } });
    byName.set(name, p.id);
    if (l.sku) bySku.set(l.sku.toLowerCase(), p.id);
    return p.id;
  };

  // ── 4) جهاز ومستخدم «النظام السابق» ──
  let legacyUser = await prisma.user.findFirst({ where: { companyId, email: `legacy.${companyId}@import.local` }, select: { id: true } });
  if (!legacyUser) {
    const role = await prisma.role.create({ data: { companyId, name: 'النظام السابق (مستورد)', permissions: [] } });
    legacyUser = await prisma.user.create({
      data: { companyId, roleId: role.id, name: 'النظام السابق', email: `legacy.${companyId}@import.local`, passwordHash: hashPassword(randomBytes(24).toString('hex')), isActive: false },
      select: { id: true },
    });
  }
  const userId = legacyUser.id;
  const devices = new Map<string, string>();
  const deviceOf = async (branchId: string) => {
    if (devices.has(branchId)) return devices.get(branchId)!;
    const d = await prisma.device.findFirst({ where: { branchId, name: 'سجل النظام السابق', apiTokenHash: null } })
      ?? await prisma.device.create({ data: { branchId, type: 'CASHIER', name: 'سجل النظام السابق' } });
    devices.set(branchId, d.id);
    return d.id;
  };

  // ── 5) الإدخال: مجاميع بنفس معادلة الكاشير (الأسعار شاملة الضريبة) ──
  let created = 0;
  for (let k = 0; k < todo.length; k += 200) {
    const batch = todo.slice(k, k + 200);
    const orders: Prisma.OrderCreateManyInput[] = [];
    const items: Prisma.OrderItemCreateManyInput[] = [];
    const payments: Prisma.PaymentCreateManyInput[] = [];
    for (const inv of batch) {
      const id = inv.id;
      let gross = 0, net = 0, disc = 0, vatBefore = 0;
      if (inv.totals) {
        // بلا أصناف: سطر واحد «مبيعات النظام السابق» بقيمة الفاتورة قبل الخصم
        const t = inv.totals;
        const total = t.gross, vat = t.vat, subtotal = total - vat;
        const discNet = total > 0 ? Math.round((t.discount * subtotal) / total) : 0;
        items.push({
          id: randomUUID(), orderId: id, productId: await productOf({ row: 0, product: 'مبيعات النظام السابق (بلا تفاصيل أصناف)', sku: '', qty: 1, unit: total + t.discount, discount: 0, rate: 1500 }),
          nameSnapshot: 'مبيعات النظام السابق', quantity: 1, unitPrice: total + t.discount, taxRateBp: subtotal > 0 ? Math.round((vat * 10000) / subtotal) : 0, lineTotal: subtotal + discNet,
        });
        orders.push(orderRow(inv, id, await deviceOf(inv.branchId), subtotal, discNet, vat, total));
        if (!inv.voided) payments.push({ id: randomUUID(), orderId: id, method: 'OTHER', amount: total, createdAt: inv.at });
        continue;
      }
      const rates = new Set<number>();
      for (const l of inv.lines) {
        const lg = l.unit * l.qty;
        const ln = Math.round((lg * 10000) / (10000 + l.rate));
        gross += lg; net += ln; vatBefore += lg - ln; disc += l.discount; rates.add(l.rate);
        items.push({ id: randomUUID(), orderId: id, productId: await productOf(l), nameSnapshot: l.product || l.sku, quantity: l.qty, unitPrice: l.unit, taxRateBp: l.rate, lineTotal: ln });
      }
      const total = gross - disc;
      const vat = rates.size === 1 ? Math.round((total * [...rates][0]) / (10000 + [...rates][0])) : gross ? Math.round((vatBefore * total) / gross) : 0;
      const subtotal = total - vat;
      orders.push(orderRow(inv, id, await deviceOf(inv.branchId), subtotal, net - subtotal, vat, total));
      if (!inv.voided) payments.push({ id: randomUUID(), orderId: id, method: inv.method, amount: total, createdAt: inv.at });
    }
    function orderRow(inv: Invoice, id: string, deviceId: string, subtotal: number, discount: number, vat: number, total: number): Prisma.OrderCreateManyInput {
      return {
        id, companyId, branchId: inv.branchId, deviceId, userId,
        orderNumber: Number(inv.ref.replace(/\D/g, '').slice(-9)) || 0, type: inv.type,
        status: inv.voided ? 'VOIDED' : inv.refunded ? 'REFUNDED' : 'PAID', subtotal, discount, vatAmount: vat, total,
        refundOfId: inv.refunded && inv.originalRef ? originals.get(`${inv.branchId}|${inv.originalRef}`) ?? null : null,
        createdAt: inv.at, paidAt: inv.voided ? null : inv.at, ...(inv.voided ? { voidedAt: inv.at, voidReason: 'ملغاة في النظام السابق' } : {}),
        businessDate: inv.businessDate, customerPhone: inv.customerPhone,
        importedFrom: SOURCE, importRef: inv.ref, postedAt: new Date(), zatcaStatus: 'REPORTED',
      };
    }
    // استيرادان متزامنان للملف نفسه: ما أدخله الآخر يُتخطى هنا بأسطره ومدفوعاته بدل فشل الدفعة كلها
    created += await prisma.$transaction(async (tx) => {
      await tx.order.createMany({ data: orders, skipDuplicates: true });
      const ins = new Set((await tx.order.findMany({ where: { id: { in: orders.map((o) => o.id!) } }, select: { id: true } })).map((o) => o.id));
      await tx.orderItem.createMany({ data: items.filter((i) => ins.has(i.orderId)) });
      await tx.payment.createMany({ data: payments.filter((p) => ins.has(p.orderId)) });
      return ins.size;
    });
  }

  // ── 6) أيام العمل: مغلقة ومُلخّصة للتقارير ──
  const touched = [...new Map(todo.map((i) => [`${i.branchId}|${i.businessDate.toISOString().slice(0, 10)}`, i])).values()];
  const bdays: { id: string; branchId: string; date: Date }[] = [];
  for (const i of touched) {
    const d = await prisma.businessDay.upsert({
      where: { branchId_date: { branchId: i.branchId, date: i.businessDate } },
      create: { companyId, branchId: i.branchId, date: i.businessDate, status: 'CLOSED', closedAt: new Date() },
      update: {},
      select: { id: true, branchId: true, date: true },
    });
    bdays.push(d);
  }
  for (let k = 0; k < bdays.length; k += 100) await rollupDays(prisma, bdays.slice(k, k + 100));

  return { created, updated: skipped, errors: errors.sort((a, b) => a.row - b.row) };
}
