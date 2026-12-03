import { sinceCond } from '../auth/scope';
import { Prisma } from '@prisma/client';

/**
 * محرك التقارير: كل تقرير = مصدر بيانات (أسطر، فواتير، مدفوعات) + أبعاد تجميع + مقاييس + فلاتر.
 * التعبيرات كلها من قوائم ثابتة هنا (لا نص من المستخدم داخل SQL)، والقيم تمر كمعاملات.
 */

export type ColType = 'text' | 'int' | 'money' | 'pct' | 'date' | 'datetime' | 'time' | 'hour' | 'qty';
export interface Col { key: string; label: string; type: ColType; total?: boolean }

/** الفلاتر بعد التحقق */
export interface F {
  companyId: string;
  from: Date;
  to: Date;
  branchIds: string[] | null;
  /** مستخدم شركة امتياز: تقارير الأسطول تعرض رحلاتها فقط */
  viewerFranchiseeId?: string | null;
  /** فروع مشتراة لمستخدم شركة امتياز: تُستبعد مبيعاتها قبل تاريخ الشراء */
  since?: Record<string, string> | null;
  userId?: string;
  deviceId?: string;
  type?: string;
  categoryId?: string;
  product?: string; // اسم أو كود
  tenderId?: string;
  hourFrom?: number;
  hourTo?: number;
  invoice?: string;
  customer?: string;
  includeRefunds: boolean; // المرتجع يُطرح (افتراضي)
  refundsOnly?: boolean;
  discountOnly?: boolean;
  /** فواتير العملاء المسجلين فقط (جوال أو حساب) */
  hasCustomer?: boolean;
  /** الملغاة أيضًا (s = 0) لعدّها — كل المقاييس مضروبة في s أو مفلترة بها */
  includeVoided?: boolean;
  /**
   * ح-03: تواريخ الأيام غير المجمَّعة في الفترة (اليوم المفتوح عادةً)، تُقرأ مسبقًا. بدونها يقدّر المخطِّط أن
   * طلبات «الأيام غير المجمَّعة» ثلث الشهر فيمسح جدول الطلبات كله (ملايين الصفوف، 17–23 ثانية لشهر من 500 فرع).
   */
  openDates?: string[];
}

/** تواريخ الأيام غير المجمَّعة في الفترة (لـ F.openDates) */
export async function openDatesOf(db: Prisma.TransactionClient, f: Pick<F, 'companyId' | 'from' | 'to' | 'branchIds'>) {
  const rows = await db.$queryRaw<{ d: string }[]>`
    SELECT DISTINCT to_char(bd.date, 'YYYY-MM-DD') AS d FROM "BusinessDay" bd
    WHERE bd."companyId" = ${f.companyId}::uuid AND bd.date BETWEEN ${day(f.from)} AND ${day(f.to)} AND (bd.status <> 'CLOSED' OR bd."rolledAt" IS NULL)
    ${f.branchIds ? Prisma.sql`AND bd."branchId" = ANY(${f.branchIds}::uuid[])` : Prisma.empty}`;
  return rows.map((r) => r.d);
}

/** تاريخ يوم العمل كقيمة date صريحة (لا يتأثر بالمنطقة الزمنية لجلسة قاعدة البيانات) */
export const day = (d: Date) => Prisma.sql`${d.toISOString().slice(0, 10)}::date`;

/** أنواع الطلب بالعربية */
export const TYPE_LABEL = Prisma.sql`CASE x.type WHEN 'DRIVE_THRU' THEN 'درايف ثرو' WHEN 'TAKEAWAY' THEN 'سفري' WHEN 'DINE_IN' THEN 'محلي' WHEN 'DELIVERY' THEN 'توصيل' ELSE x.type::text END`;
/** ساعة الطلب بتوقيت الرياض (createdAt مخزّن UTC) */
export const HOUR = Prisma.sql`x.hr`;
const HR_OF = (col: string) => Prisma.raw(`EXTRACT(HOUR FROM (${col} AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Riyadh'))::int`);
/** رقم الفاتورة الظاهر: عدّاد الفاتورة على الجهاز، أو رقم الطلب */
export const INVOICE_NO = Prisma.sql`COALESCE(x."invoiceNumber", COALESCE(x."invoiceCounter", x."orderNumber")::text)`;

export interface Dim { sql: Prisma.Sql; col: Col; facts: Fact[] }
export type Fact = 'line' | 'order' | 'payment';

const ALL: Fact[] = ['line', 'order', 'payment'];
export const DIMS: Record<string, Dim> = {
  tenant: { sql: Prisma.sql`COALESCE(fr.name, 'مملوك')`, col: { key: 'tenant', label: 'المستأجر', type: 'text' }, facts: ALL },
  branchCode: { sql: Prisma.sql`b.code`, col: { key: 'branchCode', label: 'رقم المتجر', type: 'text' }, facts: ALL },
  branch: { sql: Prisma.sql`b.name`, col: { key: 'branch', label: 'اسم المتجر', type: 'text' }, facts: ALL },
  warehouse: { sql: Prisma.sql`b."warehouseCode"`, col: { key: 'warehouse', label: 'كود المخزن', type: 'text' }, facts: ALL },
  region: { sql: Prisma.sql`rg.name`, col: { key: 'region', label: 'المنطقة', type: 'text' }, facts: ALL },
  // مستويات شجرة المناطق: أقرب عقدة من كل مستوى فوق الفرع (أو هو نفسه)
  area: { sql: Prisma.sql`COALESCE(rl.area, '—')`, col: { key: 'area', label: 'المنطقة الرئيسية', type: 'text' }, facts: ALL },
  city: { sql: Prisma.sql`COALESCE(rl.city, '—')`, col: { key: 'city', label: 'المدينة', type: 'text' }, facts: ALL },
  district: { sql: Prisma.sql`COALESCE(rl.district, '—')`, col: { key: 'district', label: 'الحي', type: 'text' }, facts: ALL },
  cashierCode: { sql: Prisma.sql`u.code`, col: { key: 'cashierCode', label: 'كود البائع', type: 'text' }, facts: ALL },
  categoryCode: { sql: Prisma.sql`c.code`, col: { key: 'categoryCode', label: 'كود الفئة', type: 'text' }, facts: ['line'] },
  date: { sql: Prisma.sql`x."businessDate"`, col: { key: 'date', label: 'يوم العمل', type: 'date' }, facts: ALL },
  hour: { sql: HOUR, col: { key: 'hour', label: 'الساعة', type: 'hour' }, facts: ALL },
  type: { sql: TYPE_LABEL, col: { key: 'type', label: 'طريقة البيع', type: 'text' }, facts: ALL },
  cashier: { sql: Prisma.sql`u.name`, col: { key: 'cashier', label: 'الكاشير', type: 'text' }, facts: ALL },
  device: { sql: Prisma.sql`d.name`, col: { key: 'device', label: 'الجهاز', type: 'text' }, facts: ALL },
  category: { sql: Prisma.sql`COALESCE(c.name, '—')`, col: { key: 'category', label: 'الفئة', type: 'text' }, facts: ['line'] },
  productCode: { sql: Prisma.sql`p.sku`, col: { key: 'productCode', label: 'كود المنتج', type: 'text' }, facts: ['line'] },
  product: { sql: Prisma.sql`COALESCE(p.name, x."nameSnapshot")`, col: { key: 'product', label: 'الصنف', type: 'text' }, facts: ['line'] },
  tenderCode: { sql: Prisma.sql`COALESCE(t.code, x.method::text)`, col: { key: 'tenderCode', label: 'كود طريقة الدفع', type: 'text' }, facts: ['payment'] },
  tender: { sql: Prisma.sql`COALESCE(t.name, x.method::text)`, col: { key: 'tender', label: 'طريقة الدفع', type: 'text' }, facts: ['payment'] },
  // أبعاد بالمعرّفات (للوحة القيادة وتجميعها في الواجهة)
  branchId: { sql: Prisma.sql`x."branchId"`, col: { key: 'branchId', label: 'الفرع', type: 'text' }, facts: ALL },
  userId: { sql: Prisma.sql`x."userId"`, col: { key: 'userId', label: 'الكاشير', type: 'text' }, facts: ['order'] },
  typeKey: { sql: Prisma.sql`x.type::text`, col: { key: 'typeKey', label: 'النوع', type: 'text' }, facts: ['order'] },
  providerId: { sql: Prisma.sql`x."deliveryProviderId"`, col: { key: 'providerId', label: 'مزود التوصيل', type: 'text' }, facts: ['order'] },
  productId: { sql: Prisma.sql`x."productId"`, col: { key: 'productId', label: 'المنتج', type: 'text' }, facts: ['line'] },
  categoryId: { sql: Prisma.sql`c.id`, col: { key: 'categoryId', label: 'التصنيف', type: 'text' }, facts: ['line'] },
  tenderId: { sql: Prisma.sql`x."tenderId"`, col: { key: 'tenderId', label: 'طريقة الدفع', type: 'text' }, facts: ['payment'] },
  method: { sql: Prisma.sql`x.method::text`, col: { key: 'method', label: 'التصنيف', type: 'text' }, facts: ['payment'] },
  customer: { sql: Prisma.sql`COALESCE(cu.name, cu.phone, x."customerPhone")`, col: { key: 'customer', label: 'العميل', type: 'text' }, facts: ALL },
};

export interface Measure { sql: Prisma.Sql; col: Col }
const m = (key: string, label: string, type: ColType, sql: Prisma.Sql, total = true): Measure => ({ sql, col: { key, label, type, total } });

/**
 * المقاييس. x.s = 1 للبيع و-1 للمرتجع (المرتجع يُطرح في يومه).
 * في الأسطر: الخصم والضريبة يُوزَّعان على الأسطر بنسبة صافي كل سطر، فتطابق مجاميعها الفاتورة تمامًا.
 */
export const MEASURES: Record<Fact, Record<string, Measure>> = {
  line: {
    qty: m('qty', 'الكمية المباعة', 'qty', Prisma.sql`SUM(x.s * x.quantity)`),
    gross: m('gross', 'السعر قبل الخصم', 'money', Prisma.sql`SUM(x.s * x.gross)`),
    discount: m('discount', 'الخصم', 'money', Prisma.sql`SUM(x.s * x.disc)`),
    net: m('net', 'الصافي قبل الضريبة', 'money', Prisma.sql`SUM(x.s * x.net)`),
    vat: m('vat', 'ض.ق.م', 'money', Prisma.sql`SUM(x.s * x.vat)`),
    total: m('total', 'الإجمالي شامل الضريبة', 'money', Prisma.sql`SUM(x.s * (x.net + x.vat))`),
    cost: m('cost', 'التكلفة', 'money', Prisma.sql`SUM(x.s * x.quantity * (COALESCE(pc.unit_cost, 0) + COALESCE(ccx.unit_cost, 0)))`),
    profit: m('profit', 'الربح الإجمالي', 'money', Prisma.sql`SUM(x.s * (x.net - x.quantity * (COALESCE(pc.unit_cost, 0) + COALESCE(ccx.unit_cost, 0))))`),
    margin: m('margin', 'هامش الربح', 'pct', Prisma.sql`CASE WHEN SUM(x.s * x.net) = 0 THEN NULL ELSE SUM(x.s * (x.net - x.quantity * (COALESCE(pc.unit_cost, 0) + COALESCE(ccx.unit_cost, 0)))) / SUM(x.s * x.net) END`, false),
    invoices: m('invoices', 'عدد الفواتير', 'int', Prisma.sql`COUNT(DISTINCT x.oid) FILTER (WHERE x.s = 1)`),
  },
  order: {
    invoices: m('invoices', 'عدد الفواتير', 'int', Prisma.sql`SUM(x.cnt) FILTER (WHERE x.s = 1)`),
    refunds: m('refunds', 'عدد المرتجعات', 'int', Prisma.sql`SUM(x.cnt) FILTER (WHERE x.s = -1)`),
    gross: m('gross', 'الإجمالي قبل الخصم', 'money', Prisma.sql`SUM(x.s * (x.subtotal + x.discount))`),
    discount: m('discount', 'الخصم', 'money', Prisma.sql`SUM(x.s * x.discount)`),
    net: m('net', 'صافي المبيعات', 'money', Prisma.sql`SUM(x.s * x.subtotal)`),
    vat: m('vat', 'ض.ق.م', 'money', Prisma.sql`SUM(x.s * x."vatAmount")`),
    total: m('total', 'الإجمالي شامل الضريبة', 'money', Prisma.sql`SUM(x.s * x.total)`),
    avg: m('avg', 'متوسط الفاتورة', 'money', Prisma.sql`SUM(x.s * x.total) / NULLIF(SUM(x.cnt) FILTER (WHERE x.s = 1), 0)`, false),
    refundTotal: m('refundTotal', 'قيمة المرتجع', 'money', Prisma.sql`SUM(x.total) FILTER (WHERE x.s = -1)`),
    voided: m('voided', 'الملغاة', 'int', Prisma.sql`SUM(x.cnt) FILTER (WHERE x.s = 0)`),
    voidedTotal: m('voidedTotal', 'قيمة الملغاة', 'money', Prisma.sql`SUM(x.total) FILTER (WHERE x.s = 0)`),
  },
  payment: {
    count: m('count', 'عدد العمليات', 'int', Prisma.sql`SUM(x.cnt) FILTER (WHERE x.s = 1)`),
    amount: m('amount', 'الإجمالي', 'money', Prisma.sql`SUM(x.s * x.amount)`),
  },
};

/** شروط الطلبات المشتركة (على الجدول o) */
export function orderWhere(f: F) {
  const parts: Prisma.Sql[] = [
    Prisma.sql`o."companyId" = ${f.companyId}::uuid`,
    Prisma.sql`o."businessDate" BETWEEN ${day(f.from)} AND ${day(f.to)}`,
    f.refundsOnly ? Prisma.sql`o.status = 'REFUNDED'`
      : f.includeVoided ? Prisma.sql`o.status IN ('PAID', 'REFUNDED', 'VOIDED')`
        : f.includeRefunds ? Prisma.sql`o.status IN ('PAID', 'REFUNDED')` : Prisma.sql`o.status = 'PAID'`,
  ];
  if (f.branchIds) parts.push(Prisma.sql`o."branchId" = ANY(${f.branchIds}::uuid[])`);
  const since = sinceCond(f.since, 'o."branchId"', 'o."businessDate"');
  if (since) parts.push(since);
  if (f.userId) parts.push(Prisma.sql`o."userId" = ${f.userId}::uuid`);
  if (f.deviceId) parts.push(Prisma.sql`o."deviceId" = ${f.deviceId}::uuid`);
  if (f.type) parts.push(Prisma.sql`o.type::text = ${f.type}`);
  if (f.discountOnly) parts.push(Prisma.sql`o.discount > 0`);
  if (f.hasCustomer) parts.push(Prisma.sql`(o."customerId" IS NOT NULL OR COALESCE(o."customerPhone", '') <> '')`);
  if (f.invoice) parts.push(Prisma.sql`(o."invoiceNumber" = ${f.invoice.toUpperCase()} OR o."invoiceCounter"::text = ${f.invoice} OR o."orderNumber"::text = ${f.invoice})`);
  if (f.customer) {
    const q = `%${f.customer}%`;
    parts.push(Prisma.sql`(o."customerPhone" ILIKE ${q} OR EXISTS (SELECT 1 FROM "Customer" c2 WHERE c2.id = o."customerId" AND (c2.name ILIKE ${q} OR c2.phone ILIKE ${q})))`);
  }
  if (f.hourFrom != null || f.hourTo != null) {
    const h = Prisma.sql`EXTRACT(HOUR FROM (o."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Riyadh'))`;
    if (f.hourFrom != null) parts.push(Prisma.sql`${h} >= ${f.hourFrom}`);
    if (f.hourTo != null) parts.push(Prisma.sql`${h} <= ${f.hourTo}`);
  }
  if (f.tenderId) parts.push(Prisma.sql`EXISTS (SELECT 1 FROM "Payment" p2 WHERE p2."orderId" = o.id AND p2."tenderId" = ${f.tenderId}::uuid)`);
  return Prisma.join(parts, ' AND ');
}

/** شرط أسطر الصنف/الفئة (على أعمدة p) */
function lineWhere(f: F) {
  const parts: Prisma.Sql[] = [];
  if (f.categoryId) parts.push(Prisma.sql`p."categoryId" = ${f.categoryId}::uuid`);
  if (f.product) {
    const q = `%${f.product}%`;
    parts.push(Prisma.sql`(p.name ILIKE ${q} OR p.sku ILIKE ${q} OR x."nameSnapshot" ILIKE ${q})`);
  }
  return parts;
}

/** للفواتير والمدفوعات: الطلب يحتوي صنفًا/فئة مطابقة */
export function orderHasLine(f: F) {
  if (!f.categoryId && !f.product) return Prisma.empty;
  const parts: Prisma.Sql[] = [];
  if (f.categoryId) parts.push(Prisma.sql`p3."categoryId" = ${f.categoryId}::uuid`);
  if (f.product) {
    const q = `%${f.product}%`;
    parts.push(Prisma.sql`(p3.name ILIKE ${q} OR p3.sku ILIKE ${q} OR i3."nameSnapshot" ILIKE ${q})`);
  }
  return Prisma.sql`AND EXISTS (SELECT 1 FROM "OrderItem" i3 LEFT JOIN "Product" p3 ON p3.id = i3."productId" WHERE i3."orderId" = o.id AND ${Prisma.join(parts, ' AND ')})`;
}

/**
 * تكلفة وحدة المنتج من وصفته بمتوسط تكلفة الأصناف الحالي (كل الفروع)،
 * و(cc) التكلفة الإضافية لكل وحدة حسب قناة البيع (استيكر المزوّد…) — تكلفة الطلب الواحد (كيس التوصيل) لا تُوزّع على الأصناف.
 */
const PRODUCT_COST = (companyId: string) => Prisma.sql`
  ic AS (
    SELECT "itemId", CASE WHEN SUM(quantity) > 0 THEN SUM(value) / SUM(quantity) ELSE MAX("lastCost") END AS avg
    FROM "StockLevel" GROUP BY "itemId"
  ),
  pc AS (
    SELECT r."productId", SUM(r.quantity * (1 + r."lossPct" / 100) * COALESCE(ic.avg, 0)) AS unit_cost
    FROM "RecipeLine" r LEFT JOIN ic ON ic."itemId" = r."itemId" GROUP BY r."productId"
  ),
  cc AS (
    SELECT ch."orderType", ch."providerId", ch."productId", ch.quantity * COALESCE(ic.avg, 0) AS unit_cost
    FROM "ChannelCost" ch LEFT JOIN ic ON ic."itemId" = ch."itemId"
    WHERE ch."companyId" = ${companyId}::uuid AND ch.per = 'ITEM'
  )`;
/** تكلفة القناة لسطر البيع: القواعد العامة لنوع الطلب، وقواعد مزوّده، ولمنتجه أو منتجه الأب أو كل المنتجات */
const CHANNEL_COST_JOIN = Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT SUM(cc.unit_cost) AS unit_cost FROM cc
    WHERE cc."orderType" = x.type
      AND (cc."providerId" IS NULL OR cc."providerId" = x."deliveryProviderId")
      AND (cc."productId" IS NULL OR cc."productId" = x."productId" OR cc."productId" = p."parentId")
  ) ccx ON true`;

/** المستأجر يوم البيع (فرع انتقلت ملكيته تُنسب مبيعاته السابقة لمالكه السابق) */
export const OWNER_AT = Prisma.sql`
  LEFT JOIN "BranchOwnership" bo ON bo."branchId" = x."branchId" AND x."businessDate" >= bo."fromDate" AND (bo."toDate" IS NULL OR x."businessDate" <= bo."toDate")
  LEFT JOIN "Franchisee" fr ON fr.id = CASE WHEN bo.id IS NULL THEN b."franchiseeId" ELSE bo."franchiseeId" END`;

const JOINS = Prisma.sql`
  JOIN "Branch" b ON b.id = x."branchId"
  ${OWNER_AT}
  LEFT JOIN "Region" rg ON rg.id = b."regionId"
  LEFT JOIN (
    WITH RECURSIVE up AS (
      SELECT id AS leaf, "parentId", name, level, 0 AS depth FROM "Region"
      UNION ALL SELECT up.leaf, r."parentId", r.name, r.level, up.depth + 1 FROM "Region" r JOIN up ON r.id = up."parentId" WHERE up.depth < 10
    )
    SELECT leaf,
      (array_agg(name ORDER BY depth) FILTER (WHERE level = 'REGION'))[1] AS area,
      (array_agg(name ORDER BY depth) FILTER (WHERE level = 'CITY'))[1] AS city,
      (array_agg(name ORDER BY depth) FILTER (WHERE level = 'DISTRICT'))[1] AS district
    FROM up GROUP BY leaf
  ) rl ON rl.leaf = b."regionId"
  LEFT JOIN "User" u ON u.id = x."userId"
  LEFT JOIN "Device" d ON d.id = x."deviceId"
  LEFT JOIN "Customer" cu ON cu.id = x."customerId"`;

/** الأعمدة المشتركة لكل مصادر x (الفارغ منها NULL في التجميعات) */
const OCOLS = Prisma.sql`o.id AS oid, o."branchId", o."businessDate", o."userId", o."deviceId", o."customerId", o."customerPhone", o.type, o.status,
  o."createdAt", o."orderNumber", o."invoiceCounter", o."invoiceNumber", ${HR_OF('o."createdAt"')} AS hr, o."deliveryProviderId",
  CASE o.status WHEN 'REFUNDED' THEN -1 WHEN 'VOIDED' THEN 0 ELSE 1 END AS s`;

/** الأيام المقرؤة من التجميعات: مقفلة ومجمَّعة. غيرها يُقرأ من الطلبات مباشرة. */
const ROLLED = (alias: string) => Prisma.sql`EXISTS (SELECT 1 FROM "BusinessDay" bd WHERE bd."branchId" = ${Prisma.raw(alias)}."branchId" AND bd.date = ${Prisma.raw(alias)}."businessDate" AND bd.status = 'CLOSED' AND bd."rolledAt" IS NOT NULL)`;

/** طلبات الأيام غير المجمَّعة فقط (اليوم المفتوح عادةً): مجموعة صغيرة من (فرع، يوم) تُقرأ من فهرس (branchId, businessDate) */
const UNROLLED = (f: F) => Prisma.sql`${f.openDates ? Prisma.sql`o."businessDate" = ANY(${f.openDates}::date[]) AND ` : Prisma.empty}(o."branchId", o."businessDate") IN (
  SELECT bd."branchId", bd.date FROM "BusinessDay" bd
  WHERE bd."companyId" = ${f.companyId}::uuid AND bd.date BETWEEN ${day(f.from)} AND ${day(f.to)} AND (bd.status <> 'CLOSED' OR bd."rolledAt" IS NULL))`;

/** شروط التجميعات (على الجدول a) */
function rollWhere(f: F, kind: Roll) {
  const parts: Prisma.Sql[] = [
    Prisma.sql`a."companyId" = ${f.companyId}::uuid`,
    Prisma.sql`a."businessDate" BETWEEN ${day(f.from)} AND ${day(f.to)}`,
    ROLLED('a'),
  ];
  if (f.refundsOnly) parts.push(Prisma.sql`a.s = -1`);
  else if (!f.includeRefunds) parts.push(Prisma.sql`a.s = 1`);
  else if (!f.includeVoided) parts.push(Prisma.sql`a.s <> 0`);
  if (f.branchIds) parts.push(Prisma.sql`a."branchId" = ANY(${f.branchIds}::uuid[])`);
  const since = sinceCond(f.since, 'a."branchId"', 'a."businessDate"');
  if (since) parts.push(since);
  if (kind === 'day' && f.userId) parts.push(Prisma.sql`a."userId" = ${f.userId}::uuid`);
  if (kind === 'day' && f.deviceId) parts.push(Prisma.sql`a."deviceId" = ${f.deviceId}::uuid`);
  if ((kind === 'day' || kind === 'hour' || kind === 'line') && f.type) parts.push(Prisma.sql`a.type::text = ${f.type}`);
  if ((kind === 'hour' || kind === 'pay') && f.hourFrom != null) parts.push(Prisma.sql`a.hr >= ${f.hourFrom}`);
  if ((kind === 'hour' || kind === 'pay') && f.hourTo != null) parts.push(Prisma.sql`a.hr <= ${f.hourTo}`);
  if (kind === 'pay' && f.tenderId) parts.push(Prisma.sql`a."tenderId" = ${f.tenderId}::uuid`);
  return Prisma.join(parts, ' AND ');
}

/**
 * يمكن الإجابة من التجميعات اليومية؟ (أبعاد ومقاييس وفلاتر تحتفظ بها التجميعات)
 * 500 فرع × شهر = ملايين الطلبات؛ التجميعات أصغر بكثير ولا تحتاج توزيع الخصم على الأسطر وقت الطلب.
 */
export type Roll = 'day' | 'hour' | 'line' | 'pay';
const PLACE = ['tenant', 'branchCode', 'branch', 'warehouse', 'region', 'area', 'city', 'district', 'date'];
export function rollupKind(spec: { fact: Fact; dims: string[]; measures: string[] }, f: F): Roll | null {
  if (f.invoice || f.customer || f.discountOnly || f.hasCustomer) return null;
  const only = (allowed: string[]) => spec.dims.every((k) => allowed.includes(k));
  if (spec.fact === 'order') {
    if (f.tenderId || f.categoryId || f.product) return null;
    const hourly = spec.dims.includes('hour') || f.hourFrom != null || f.hourTo != null;
    if (hourly) return !f.userId && !f.deviceId && only([...PLACE, 'branchId', 'type', 'typeKey', 'hour']) ? 'hour' : null;
    return only([...PLACE, 'branchId', 'type', 'typeKey', 'providerId', 'cashier', 'cashierCode', 'userId', 'device']) ? 'day' : null;
  }
  if (spec.fact === 'line') {
    if (f.userId || f.deviceId || f.tenderId || f.hourFrom != null || f.hourTo != null) return null;
    if (spec.measures.includes('invoices')) return null;
    return only([...PLACE, 'branchId', 'type', 'typeKey', 'category', 'categoryCode', 'categoryId', 'productCode', 'product', 'productId']) ? 'line' : null;
  }
  if (f.userId || f.deviceId || f.type || f.categoryId || f.product) return null;
  return only([...PLACE, 'branchId', 'hour', 'tenderCode', 'tender', 'tenderId', 'method']) ? 'pay' : null;
}

/** مصدر البيانات لكل نوع: CTE باسم x — من التجميعات للأيام المجمَّعة + الطلبات لباقي الأيام، أو الطلبات كلها */
export function source(fact: Fact, f: F, needCost = false, roll: Roll | null = null, keys: Set<string> | null = null): { cte: Prisma.Sql; from: Prisma.Sql; where: Prisma.Sql } {
  const out = sourceInner(fact, f, needCost, roll);
  if (!keys) return { ...out, cte: Prisma.sql`${out.cte}, x AS (SELECT * FROM x0)` };
  // تجميع مسبق قبل ربط الجداول: ملايين الصفوف تُختصر لمفاتيح الأبعاد المطلوبة فقط (مثلًا 30 يومًا × كل الفروع → صف لكل صنف)
  const COMMON: [string, string][] = [
    ['oid', 'uuid'], ['branchId', 'uuid'], ['businessDate', 'date'], ['userId', 'uuid'], ['deviceId', 'uuid'], ['customerId', 'uuid'],
    ['customerPhone', 'text'], ['type', '"OrderType"'], ['status', '"OrderStatus"'], ['createdAt', 'timestamp'], ['orderNumber', 'int'],
    ['invoiceCounter', 'int'], ['invoiceNumber', 'text'], ['hr', 'int'], ['deliveryProviderId', 'uuid'], ['s', 'int'],
  ];
  const EXTRA: Record<Fact, { cols: [string, string][]; sums: string[] }> = {
    line: { cols: [['productId', 'uuid'], ['nameSnapshot', 'text']], sums: ['quantity', 'gross', 'net', 'disc', 'vat'] },
    order: { cols: [], sums: ['cnt', 'subtotal', 'discount', 'vatAmount', 'total'] },
    payment: { cols: [['tenderId', 'uuid'], ['method', '"PaymentMethod"']], sums: ['cnt', 'amount'] },
  };
  const all = [...COMMON, ...EXTRA[fact].cols];
  const sel = [
    ...all.map(([c, t]) => (keys.has(c) ? `x0."${c}"` : `NULL::${t} AS "${c}"`)),
    ...EXTRA[fact].sums.map((c) => `SUM(x0."${c}") AS "${c}"`),
  ];
  const grp = all.filter(([c]) => keys.has(c)).map(([c]) => `x0."${c}"`);
  const cte = Prisma.sql`${out.cte}, x AS (SELECT ${Prisma.raw(sel.join(', '))} FROM x0 GROUP BY ${Prisma.raw(grp.join(', '))})`;
  return { ...out, cte };
}

/** أعمدة x التي يحتاجها كل بُعد (للتجميع المسبق) */
const DIM_KEYS: Record<string, string[]> = {
  tenant: ['branchId', 'businessDate'], branchCode: ['branchId'], branch: ['branchId'], warehouse: ['branchId'], region: ['branchId'],
  area: ['branchId'], city: ['branchId'], district: ['branchId'], date: ['businessDate'], hour: ['hr'], type: ['type'],
  cashier: ['userId'], cashierCode: ['userId'], device: ['deviceId'], customer: ['customerId', 'customerPhone'],
  category: ['productId'], categoryCode: ['productId'], productCode: ['productId'], product: ['productId', 'nameSnapshot'],
  tenderCode: ['tenderId', 'method'], tender: ['tenderId', 'method'], branchId: ['branchId'], userId: ['userId'], typeKey: ['type'],
  providerId: ['deliveryProviderId'], productId: ['productId'], categoryId: ['productId'], tenderId: ['tenderId'], method: ['method'],
};

function sourceInner(fact: Fact, f: F, needCost: boolean, roll: Roll | null): { cte: Prisma.Sql; from: Prisma.Sql; where: Prisma.Sql } {
  // مع التجميعات: الطلبات الخام للأيام غير المجمَّعة فقط
  const ow = roll ? Prisma.sql`${orderWhere(f)} AND ${UNROLLED(f)}` : orderWhere(f);
  const cost = needCost ? Prisma.sql`${PRODUCT_COST(f.companyId)},` : Prisma.empty;
  if (fact === 'line') {
    const lw = lineWhere(f);
    const raw = Prisma.sql`
        SELECT ${OCOLS}, i."productId", i."nameSnapshot", i.quantity, i."lineTotal" AS gross,
          i."lineTotal"::numeric * o.subtotal / NULLIF(SUM(i."lineTotal") OVER (PARTITION BY o.id), 0) AS net,
          i."lineTotal"::numeric * o.discount / NULLIF(SUM(i."lineTotal") OVER (PARTITION BY o.id), 0) AS disc,
          i."lineTotal"::numeric * o."vatAmount" / NULLIF(SUM(i."lineTotal") OVER (PARTITION BY o.id), 0) AS vat
        FROM "Order" o JOIN "OrderItem" i ON i."orderId" = o.id
        WHERE ${ow}`;
    const rolled = Prisma.sql`
        SELECT NULL::uuid AS oid, a."branchId", a."businessDate", NULL::uuid AS "userId", NULL::uuid AS "deviceId", NULL::uuid AS "customerId",
          NULL::text AS "customerPhone", a.type, NULL::"OrderStatus" AS status, NULL::timestamp AS "createdAt",
          NULL::int AS "orderNumber", NULL::int AS "invoiceCounter", NULL::text AS "invoiceNumber", NULL::int AS hr, NULL::uuid AS "deliveryProviderId", a.s,
          a."productId", NULL::text AS "nameSnapshot", a.quantity, a.gross, a.net::numeric, a.disc::numeric, a.vat::numeric
        FROM "SalesDayLine" a WHERE ${rollWhere(f, 'line')}`;
    return {
      cte: Prisma.sql`WITH ${cost} x0 AS (${roll ? Prisma.sql`${rolled} UNION ALL ${raw}` : raw})`,
      from: Prisma.sql`FROM x ${JOINS}
        LEFT JOIN "Product" p ON p.id = x."productId"
        LEFT JOIN "Category" c ON c.id = p."categoryId"
        ${needCost ? Prisma.sql`LEFT JOIN pc ON pc."productId" = x."productId" ${CHANNEL_COST_JOIN}` : Prisma.empty}`,
      where: lw.length ? Prisma.sql`WHERE ${Prisma.join(lw, ' AND ')}` : Prisma.empty,
    };
  }
  if (fact === 'order') {
    const raw = Prisma.sql`
        SELECT ${OCOLS}, 1 AS cnt, o.subtotal, o.discount, o."vatAmount", o.total
        FROM "Order" o WHERE ${ow} ${orderHasLine(f)}`;
    const hourly = roll === 'hour';
    const rolled = Prisma.sql`
        SELECT NULL::uuid AS oid, a."branchId", a."businessDate", ${hourly ? Prisma.sql`NULL::uuid` : Prisma.sql`a."userId"`} AS "userId",
          ${hourly ? Prisma.sql`NULL::uuid` : Prisma.sql`a."deviceId"`} AS "deviceId", NULL::uuid AS "customerId", NULL::text AS "customerPhone",
          a.type, NULL::"OrderStatus" AS status, NULL::timestamp AS "createdAt", NULL::int AS "orderNumber", NULL::int AS "invoiceCounter",
          NULL::text AS "invoiceNumber", ${hourly ? Prisma.sql`a.hr` : Prisma.sql`NULL::int`} AS hr,
          ${hourly ? Prisma.sql`NULL::uuid` : Prisma.sql`a."deliveryProviderId"`} AS "deliveryProviderId", a.s,
          a.cnt, a.subtotal, a.discount, a."vatAmount", a.total
        FROM ${Prisma.raw(hourly ? '"SalesDayHour"' : '"SalesDayOrder"')} a WHERE ${rollWhere(f, hourly ? 'hour' : 'day')}`;
    return {
      cte: Prisma.sql`WITH x0 AS (${roll ? Prisma.sql`${rolled} UNION ALL ${raw}` : raw})`,
      from: Prisma.sql`FROM x ${JOINS}`,
      where: Prisma.empty,
    };
  }
  const raw = Prisma.sql`
      SELECT ${OCOLS}, 1 AS cnt, pay."tenderId", pay.method, pay.amount
      FROM "Order" o JOIN "Payment" pay ON pay."orderId" = o.id
      WHERE ${ow} ${orderHasLine(f)} ${f.tenderId ? Prisma.sql`AND pay."tenderId" = ${f.tenderId}::uuid` : Prisma.empty}`;
  const rolled = Prisma.sql`
      SELECT NULL::uuid AS oid, a."branchId", a."businessDate", NULL::uuid AS "userId", NULL::uuid AS "deviceId", NULL::uuid AS "customerId",
        NULL::text AS "customerPhone", NULL::"OrderType" AS type, NULL::"OrderStatus" AS status, NULL::timestamp AS "createdAt",
        NULL::int AS "orderNumber", NULL::int AS "invoiceCounter", NULL::text AS "invoiceNumber", a.hr, NULL::uuid AS "deliveryProviderId", a.s,
        a.cnt, a."tenderId", a.method, a.amount
      FROM "SalesDayPayment" a WHERE ${rollWhere(f, 'pay')}`;
  return {
    cte: Prisma.sql`WITH x0 AS (${roll ? Prisma.sql`${rolled} UNION ALL ${raw}` : raw})`,
    from: Prisma.sql`FROM x LEFT JOIN "Tender" t ON t.id = x."tenderId" ${JOINS}`,
    where: Prisma.empty,
  };
}

/** عدد الفروع التي لها مبيعات في الفترة (من التجميعات + الأيام غير المجمَّعة) */
export function branchCountSql(f: F) {
  return Prisma.sql`SELECT COUNT(DISTINCT b) AS n FROM (
    SELECT a."branchId" AS b FROM "SalesDayOrder" a WHERE ${rollWhere(f, 'day')}
    UNION SELECT o."branchId" FROM "Order" o WHERE ${orderWhere(f)} AND ${UNROLLED(f)}) z`;
}

export interface AggSpec { fact: Fact; dims: string[]; measures: string[]; orderBy?: string; desc?: boolean; limit?: number; raw?: boolean }

/** تجميع عام: الأبعاد المختارة × المقاييس */
export function aggregateSql(spec: AggSpec, f: F) {
  const needCost = spec.measures.some((k) => ['cost', 'profit', 'margin'].includes(k));
  // REPORTS_RAW=1: تجاوز التجميعات (للمقارنة في الاختبارات أو عند الشك في التجميعات)
  // مفاتيح التجميع المسبق؛ لا يُجمَّع إن احتاج مقياس صفًا مفردًا (عدد الفواتير المميزة في الأسطر)
  const keys = new Set<string>(['branchId', 's', ...spec.dims.flatMap((k) => DIM_KEYS[k] ?? ['__none'])]);
  if (needCost || f.categoryId || f.product) { keys.add('productId'); keys.add('nameSnapshot'); }
  // تكلفة القناة تحتاج نوع الطلب ومزوّده لكل سطر
  if (needCost) { keys.add('type'); keys.add('deliveryProviderId'); }
  const preagg = !keys.has('__none') && !(spec.fact === 'line' && spec.measures.includes('invoices'));
  const s = source(spec.fact, f, needCost, spec.raw || process.env.REPORTS_RAW === '1' ? null : rollupKind(spec, f), preagg ? keys : null);
  const dims = spec.dims.map((k) => DIMS[k]);
  const ms = spec.measures.map((k) => MEASURES[spec.fact][k]);
  const select = [
    ...dims.map((d) => Prisma.sql`${d.sql} AS ${Prisma.raw(`"${d.col.key}"`)}`),
    ...ms.map((x) => Prisma.sql`${x.sql} AS ${Prisma.raw(`"${x.col.key}"`)}`),
  ];
  const group = dims.length ? Prisma.sql`GROUP BY ${Prisma.join(dims.map((d) => d.sql))}` : Prisma.empty;
  const order = spec.orderBy
    ? Prisma.raw(`ORDER BY "${spec.orderBy}" ${spec.desc ? 'DESC' : 'ASC'} NULLS LAST`)
    : dims.length ? Prisma.raw(`ORDER BY ${dims.map((_, i) => i + 1).join(', ')}`) : Prisma.empty;
  const limit = Prisma.raw(`LIMIT ${Math.min(spec.limit ?? 20000, 20000) + 1}`);
  return {
    sql: Prisma.sql`${s.cte} SELECT ${Prisma.join(select)} ${s.from} ${s.where} ${group} ${order} ${limit}`,
    columns: [...dims.map((d) => d.col), ...ms.map((x) => x.col)],
  };
}

/** يحوّل قيم Postgres (Decimal/bigint/Date) إلى أرقام ونصوص قابلة للعرض */
export function normalize(rows: Record<string, unknown>[], columns: Col[]) {
  const out = rows.map((r) => {
    const o: Record<string, unknown> = {};
    for (const c of columns) {
      const v = r[c.key];
      if (v == null) o[c.key] = null;
      else if (v instanceof Date) o[c.key] = c.type === 'date' ? v.toISOString().slice(0, 10) : v.toISOString();
      else if (typeof v === 'bigint') o[c.key] = Number(v);
      else if (v instanceof Prisma.Decimal) o[c.key] = c.type === 'pct' || c.type === 'qty' ? Number(v) : Math.round(Number(v));
      else if (typeof v === 'number' && c.type === 'money') o[c.key] = Math.round(v);
      else o[c.key] = v;
    }
    return o;
  });
  balanceRounding(rows, out, columns);
  return out;
}

/**
 * تقريب متوازن لأعمدة المبالغ: القيم الموزّعة (حصة كل صنف من خصم الفاتورة وضريبتها) كسور،
 * وتقريب كل سطر وحده يجعل مجموع العمود يختلف هللة أو أكثر عن الإجمالي الدقيق، فيختلف تقرير
 * الأصناف عن ملخص المبيعات. هنا يُقرَّب المجموع الدقيق، ويُوزَّع الفرق على الأسطر الأكبر كسرًا.
 */
function balanceRounding(raw: Record<string, unknown>[], out: Record<string, unknown>[], columns: Col[]) {
  for (const c of columns) {
    // الأعمدة التي تُجمع فقط (المتوسطات لا)
    if (c.type !== 'money' || !c.total) continue;
    let exact = 0, rounded = 0;
    const frac: { i: number; r: number }[] = [];
    raw.forEach((r, i) => {
      const v = r[c.key];
      const n = v instanceof Prisma.Decimal ? Number(v) : typeof v === 'number' ? v : null;
      if (n == null || out[i][c.key] == null) return;
      exact += n;
      rounded += out[i][c.key] as number;
      frac.push({ i, r: n - (out[i][c.key] as number) });
    });
    let diff = Math.round(exact) - rounded;
    if (!diff) continue;
    // الفرق موجب: نرفع الأسطر التي خسرت أكثر بالتقريب؛ سالب: نخفض التي كسبت أكثر
    frac.sort((x, y) => (diff > 0 ? y.r - x.r : x.r - y.r));
    for (const { i } of frac) {
      if (!diff) break;
      const step = diff > 0 ? 1 : -1;
      out[i][c.key] = (out[i][c.key] as number) + step;
      diff -= step;
    }
  }
}

export function totalsOf(rows: Record<string, unknown>[], columns: Col[]) {
  const t: Record<string, number> = {};
  for (const c of columns) {
    if (!c.total || !['money', 'int', 'qty'].includes(c.type)) continue;
    t[c.key] = rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0);
  }
  return t;
}
