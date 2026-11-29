import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { sinceCond } from '../auth/scope';
import { AggSpec, aggregateSql, branchCountSql, Col, day, F, INVOICE_NO, OWNER_AT, normalize, orderHasLine, orderWhere, totalsOf, TYPE_LABEL } from './engine';

export interface Result {
  columns: Col[];
  rows: Record<string, unknown>[];
  totals?: Record<string, number>;
  truncated?: boolean;
  note?: string;
  /** رسم بياني اختياري: محور س من عمود، والقيمة من عمود */
  chart?: { x: string; y: string; kind: 'bar' | 'line' };
  kpis?: { label: string; value: number; type: 'money' | 'int' }[];
}

export interface Ctx {
  prisma: PrismaService;
  f: F;
  q: Record<string, string | undefined>;
  cutoff: number;
}

export interface ReportDef {
  id: string;
  group: string;
  title: string;
  desc: string;
  /** الفلاتر التي تظهر في الواجهة */
  filters: string[];
  groupBy?: { key: string; label: string }[];
  run: (c: Ctx) => Promise<Result>;
}

const LIMIT = 5000;
const col = (key: string, label: string, type: Col['type'], total = false): Col => ({ key, label, type, total });

async function agg(c: Ctx, spec: AggSpec, extra: Partial<Result> = {}): Promise<Result> {
  const { sql, columns } = aggregateSql(spec, c.f);
  const raw = await c.prisma.$queryRaw<Record<string, unknown>[]>(sql);
  const limit = Math.min(spec.limit ?? 20000, 20000);
  const rows = normalize(raw.slice(0, limit), columns);
  return { columns, rows, totals: totalsOf(rows, columns), truncated: raw.length > limit, ...extra };
}

/** عمود كود المخزن عند طلبه */
const wh = (c: Ctx) => (c.q.showWarehouse === '1' ? ['warehouse'] : []);
const SCOPE = ['range', 'scope'];

// ───────────────────── تقارير تفصيلية (فواتير وأسطر) ─────────────────────

async function invoices(c: Ctx, opts: { refunds?: boolean } = {}): Promise<Result> {
  const f = { ...c.f, refundsOnly: opts.refunds || c.f.refundsOnly };
  const rows = await c.prisma.$queryRaw<Record<string, unknown>[]>`
    SELECT COALESCE(fr.name, 'مملوك') AS tenant, x."createdAt" AS "createdAt", x."businessDate" AS date, ${TYPE_LABEL} AS type,
      ${INVOICE_NO} AS invoice, COALESCE(ref."invoiceNumber", ref."invoiceCounter"::text) AS "refInvoice", b."warehouseCode" AS warehouse, b.name AS branch,
      COALESCE(cu.name, cu.phone, x."customerPhone") AS customer,
      CASE WHEN x.status = 'REFUNDED' THEN -1 ELSE 1 END * (x.subtotal + x.discount) AS gross,
      CASE WHEN x.status = 'REFUNDED' THEN -1 ELSE 1 END * x.discount AS discount,
      CASE WHEN x.status = 'REFUNDED' THEN -1 ELSE 1 END * x."vatAmount" AS vat,
      CASE WHEN x.status = 'REFUNDED' THEN -1 ELSE 1 END * x.total AS total,
      u.name AS cashier,
      (SELECT string_agg(COALESCE(t.name, pm.method::text), ' + ') FROM "Payment" pm LEFT JOIN "Tender" t ON t.id = pm."tenderId" WHERE pm."orderId" = x.id) AS tenders
    -- أحدث الفواتير أولًا من فهرس (companyId, createdAt) دون المرور على كل فواتير الفترة
    FROM (SELECT o.* FROM "Order" o WHERE ${orderWhere(f)} ${orderHasLine(f)} ORDER BY o."createdAt" DESC LIMIT ${LIMIT + 1}) x
    JOIN "Branch" b ON b.id = x."branchId" ${OWNER_AT}
    JOIN "User" u ON u.id = x."userId" LEFT JOIN "Customer" cu ON cu.id = x."customerId"
    LEFT JOIN "Order" ref ON ref.id = x."refundOfId"
    ORDER BY x."createdAt" DESC`;
  const columns: Col[] = [
    col('tenant', 'المستأجر', 'text'), col('date', 'يوم العمل', 'date'), col('createdAt', 'الوقت', 'datetime'), col('type', 'طريقة البيع', 'text'),
    col('invoice', 'رقم الفاتورة', 'text'),
    ...(opts.refunds ? [col('refInvoice', 'الفاتورة المرجعية', 'text')] : []),
    ...(c.q.showWarehouse === '1' ? [col('warehouse', 'كود المخزن', 'text')] : []),
    col('branch', 'اسم المتجر', 'text'), col('customer', 'العميل', 'text'), col('gross', 'الإجمالي قبل الخصم', 'money', true),
    col('discount', 'الخصم', 'money', true), col('vat', 'ض.ق.م', 'money', true), col('total', 'الإجمالي شامل الضريبة', 'money', true),
    col('cashier', 'الكاشير', 'text'), col('tenders', 'نوع الدفع', 'text'),
  ];
  const out = normalize(rows.slice(0, LIMIT), columns);
  return { columns, rows: out, totals: totalsOf(out, columns), truncated: rows.length > LIMIT };
}

async function lines(c: Ctx, tenantSummary = false): Promise<Result> {
  if (tenantSummary) {
    return agg(c, { fact: 'line', dims: ['tenant', 'warehouse', 'branch', 'productCode', 'product'], measures: ['qty', 'net', 'vat', 'total'] });
  }
  const f = c.f;
  const rows = await c.prisma.$queryRaw<Record<string, unknown>[]>`
    WITH o0 AS (
      -- أحدث الفواتير التي فيها أسطر مطابقة: كل فاتورة لها سطر واحد على الأقل، فتكفي لأحدث الأسطر المطلوبة
      SELECT o.* FROM "Order" o WHERE ${orderWhere(f)} ${orderHasLine(f)} ORDER BY o."createdAt" DESC LIMIT ${LIMIT + 1}
    ), x AS (
      SELECT o.*, i."productId", i."nameSnapshot", i.quantity, i."unitPrice", CASE WHEN o.status = 'REFUNDED' THEN -1 ELSE 1 END AS s,
        i."lineTotal"::numeric * o.subtotal / NULLIF(SUM(i."lineTotal") OVER (PARTITION BY o.id), 0) AS net
      FROM o0 o JOIN "OrderItem" i ON i."orderId" = o.id
    )
    SELECT COALESCE(fr.name, 'مملوك') AS tenant, b.code AS "branchCode", b."warehouseCode" AS warehouse, b.name AS branch, ${INVOICE_NO} AS invoice,
      x."createdAt" AS "createdAt", p.sku AS "productCode", COALESCE(p.name, x."nameSnapshot") AS product,
      x."unitPrice" AS price, x.s * x.quantity AS qty, x.s * x.net AS net, x.s * x.quantity * x."unitPrice" AS total
    FROM x JOIN "Branch" b ON b.id = x."branchId" ${OWNER_AT}
    LEFT JOIN "Product" p ON p.id = x."productId"
    WHERE TRUE
      ${f.categoryId ? Prisma.sql`AND p."categoryId" = ${f.categoryId}::uuid` : Prisma.empty}
      ${f.product ? Prisma.sql`AND (p.name ILIKE ${`%${f.product}%`} OR p.sku ILIKE ${`%${f.product}%`} OR x."nameSnapshot" ILIKE ${`%${f.product}%`})` : Prisma.empty}
    ORDER BY x."createdAt" DESC LIMIT ${LIMIT + 1}`;
  const columns: Col[] = [
    col('tenant', 'المستأجر', 'text'), col('branchCode', 'رقم المتجر', 'text'), col('warehouse', 'كود المخزن', 'text'), col('branch', 'اسم المتجر', 'text'),
    col('invoice', 'رقم الفاتورة', 'text'), col('createdAt', 'التاريخ', 'datetime'), col('productCode', 'كود المنتج', 'text'), col('product', 'اسم الصنف', 'text'),
    col('price', 'السعر', 'money'), col('qty', 'الكمية', 'qty', true), col('net', 'صافي المبلغ', 'money', true), col('total', 'الإجمالي', 'money', true),
  ];
  const out = normalize(rows.slice(0, LIMIT), columns);
  return { columns, rows: out, totals: totalsOf(out, columns), truncated: rows.length > LIMIT };
}

// ───────────────────── الورديات والصندوق ─────────────────────

async function shifts(c: Ctx, overShort = false): Promise<Result> {
  const f = c.f;
  const rows = await c.prisma.$queryRaw<Record<string, unknown>[]>`
    SELECT s.id, b.code AS "branchCode", b.name AS branch, b."warehouseCode" AS warehouse, u.name AS cashier,
      CASE WHEN s."closedAt" IS NULL THEN 'مفتوحة' ELSE 'مغلقة' END AS status,
      s."openedAt", s."closedAt", s."openingCash" AS opening, s."expectedCash" AS expected, s."closingCash" AS counted,
      CASE WHEN s."closingCash" IS NULL OR s."expectedCash" IS NULL THEN NULL ELSE s."closingCash" - s."expectedCash" END AS diff,
      (SELECT COALESCE(SUM(o.total), 0) FROM "Order" o WHERE o."shiftId" = s.id AND o.status = 'PAID') AS sales,
      (SELECT COALESCE(SUM(o.total), 0) FROM "Order" o WHERE o."shiftId" = s.id AND o.status = 'REFUNDED') AS refunds,
      (SELECT COALESCE(SUM(o.total), 0) FROM "Order" o WHERE o."shiftId" = s.id AND o.status = 'VOIDED') AS voided,
      (SELECT string_agg(name || ' ' || to_char(amt / 100.0, 'FM999999990.00'), ' · ' ORDER BY name) FROM (
        SELECT COALESCE(t.name, p.method::text) AS name, SUM(CASE WHEN o.status = 'REFUNDED' THEN -p.amount ELSE p.amount END) AS amt
        FROM "Payment" p JOIN "Order" o ON o.id = p."orderId" LEFT JOIN "Tender" t ON t.id = p."tenderId"
        WHERE o."shiftId" = s.id AND o.status IN ('PAID', 'REFUNDED') GROUP BY 1) z) AS tenders,
      (SELECT COALESCE(SUM(CASE WHEN m.type = 'IN' THEN m.amount ELSE -m.amount END), 0) FROM "CashMovement" m WHERE m."shiftId" = s.id) AS moves
    FROM "Shift" s JOIN "Branch" b ON b.id = s."branchId" JOIN "User" u ON u.id = s."userId"
    WHERE b."companyId" = ${f.companyId}::uuid AND s."businessDate" BETWEEN ${day(f.from)} AND ${day(f.to)}
      ${f.branchIds ? Prisma.sql`AND s."branchId" = ANY(${f.branchIds}::uuid[])` : Prisma.empty}
      ${f.userId ? Prisma.sql`AND s."userId" = ${f.userId}::uuid` : Prisma.empty}
      ${c.q.shiftStatus === 'OPEN' ? Prisma.sql`AND s."closedAt" IS NULL` : c.q.shiftStatus === 'CLOSED' ? Prisma.sql`AND s."closedAt" IS NOT NULL` : Prisma.empty}
    ORDER BY s."openedAt" DESC LIMIT ${LIMIT + 1}`;
  const columns: Col[] = overShort
    ? [
      col('openedAt', 'بدأ في', 'datetime'), col('closedAt', 'انتهى في', 'datetime'), col('branchCode', 'رقم المتجر', 'text'),
      ...(c.q.showWarehouse === '1' ? [col('warehouse', 'كود المخزن', 'text')] : []),
      col('cashier', 'اسم الكاشير', 'text'), col('expected', 'النقد المتوقع', 'money', true), col('counted', 'القيمة المدخلة', 'money', true),
      col('diff', 'العجز/الزيادة', 'money', true), col('refunds', 'قيمة المرتجع', 'money', true), col('voided', 'قيمة الملغي', 'money', true),
      col('tenders', 'تفاصيل طرق الدفع', 'text'),
    ]
    : [
      col('branch', 'المتجر', 'text'), col('status', 'الحالة', 'text'), col('cashier', 'بدء/إنهاء بواسطة', 'text'),
      col('openedAt', 'بدء في', 'datetime'), col('closedAt', 'إنتهاء في', 'datetime'), col('sales', 'القيمة الكلية', 'money', true),
      col('opening', 'العهدة الافتتاحية', 'money', true), col('moves', 'إدخال/إخراج نقد', 'money', true), col('expected', 'قيمة الكاشير (المتوقع)', 'money', true),
      col('counted', 'رصيد الكاشير (المعدود)', 'money', true), col('diff', 'الفرق', 'money', true),
    ];
  const out = normalize(rows.slice(0, LIMIT), columns);
  return {
    columns, rows: out, totals: totalsOf(out, columns), truncated: rows.length > LIMIT,
    note: overShort ? 'النقد هو الوسيلة الوحيدة التي تُعدّ عند الإغلاق؛ البطاقات والأونلاين تظهر بمبالغها للمطابقة مع تسويات البنك.' : undefined,
  };
}

// ───────────────────── المقارنات ─────────────────────

function range2(c: Ctx) {
  const ok = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
  if (!ok(c.q.from2) || !ok(c.q.to2)) return null;
  return { from: new Date(`${c.q.from2}T00:00:00Z`), to: new Date(`${c.q.to2}T00:00:00Z`) };
}

async function compare(c: Ctx, by: string[]): Promise<Result> {
  const r2 = range2(c);
  if (!r2) return { columns: [], rows: [], note: 'اختر فترة المقارنة (من – إلى) بجانب الفترة الأساسية.' };
  const spec = { fact: 'order' as const, dims: by, measures: ['invoices', 'net', 'total'] };
  const [a, b] = await Promise.all([
    c.prisma.$queryRaw<Record<string, unknown>[]>(aggregateSql(spec, c.f).sql),
    c.prisma.$queryRaw<Record<string, unknown>[]>(aggregateSql(spec, { ...c.f, ...r2 }).sql),
  ]);
  const key = (r: Record<string, unknown>) => by.map((k) => String(r[k] ?? '')).join('|');
  const map = new Map<string, Record<string, unknown>>();
  for (const r of a) map.set(key(r), { ...Object.fromEntries(by.map((k) => [k, r[k]])), netA: Number(r.net ?? 0), countA: Number(r.invoices ?? 0), netB: 0, countB: 0 });
  for (const r of b) {
    const k = key(r);
    const row = map.get(k) ?? { ...Object.fromEntries(by.map((x) => [x, r[x]])), netA: 0, countA: 0 };
    row.netB = Number(r.net ?? 0);
    row.countB = Number(r.invoices ?? 0);
    map.set(k, row);
  }
  const rows = [...map.values()].map((r) => {
    const diff = Number(r.netA) - Number(r.netB);
    return { ...r, diff, pct: Number(r.netB) ? diff / Number(r.netB) : null };
  });
  const dimCols = by.map((k) => aggregateSql({ ...spec, dims: [k], measures: [] }, c.f).columns[0]);
  const columns: Col[] = [
    ...dimCols,
    col('countA', 'فواتير الفترة', 'int', true), col('netA', 'صافي الفترة', 'money', true),
    col('countB', 'فواتير المقارنة', 'int', true), col('netB', 'صافي فترة المقارنة', 'money', true),
    col('diff', 'الفرق', 'money', true), col('pct', 'التغير', 'pct'),
  ];
  const out = normalize(rows, columns).sort((x, y) => Math.abs(Number(y.diff)) - Math.abs(Number(x.diff)));
  return { columns, rows: out, totals: totalsOf(out, columns) };
}

// ───────────────────── الكتالوج ─────────────────────

const G = {
  summary: 'ملخص المبيعات', details: 'تفاصيل المبيعات', items: 'الأصناف والتصنيفات', pay: 'المدفوعات والكاشير',
  promo: 'العروض والخصومات', cost: 'التكلفة والربحية', compare: 'مقارنات المبيعات', customers: 'العملاء', close: 'الإقفال والمراجعة',
  purchases: 'المشتريات والوارد',
};

export const REPORTS: ReportDef[] = [
  // ── ملخص المبيعات ──
  {
    id: '01', group: G.summary, title: 'إجمالي المبيعات', desc: 'ملخص الفترة: إجمالي المبيعات والضريبة والخصم والصافي، مع تفصيل اختياري.',
    filters: [...SCOPE, 'category', 'product'],
    groupBy: [{ key: '', label: 'بدون تفصيل' }, { key: 'branch', label: 'حسب المتجر' }, { key: 'region', label: 'حسب المنطقة' }, { key: 'area', label: 'حسب المنطقة الرئيسية' }, { key: 'city', label: 'حسب المدينة' }, { key: 'district', label: 'حسب الحي' }, { key: 'tenant', label: 'حسب المستأجر' }, { key: 'type', label: 'حسب طريقة البيع' }],
    run: async (c) => {
      const g = c.q.groupBy;
      const r = await agg(c, { fact: 'order', dims: g ? (g === 'branch' ? ['branchCode', 'branch'] : [g]) : [], measures: ['invoices', 'refunds', 'gross', 'discount', 'net', 'vat', 'total', 'avg'] });
      const t = r.totals ?? {};
      return { ...r, kpis: [
        { label: 'إجمالي المبيعات (قبل الخصم)', value: t.gross ?? 0, type: 'money' }, { label: 'الخصم', value: t.discount ?? 0, type: 'money' },
        { label: 'صافي المبيعات', value: t.net ?? 0, type: 'money' }, { label: 'ض.ق.م', value: t.vat ?? 0, type: 'money' },
        { label: 'الإجمالي شامل الضريبة', value: t.total ?? 0, type: 'money' }, { label: 'عدد الفواتير', value: t.invoices ?? 0, type: 'int' },
      ] };
    },
  },
  {
    id: '46', group: G.summary, title: 'المبيعات حسب المنطقة والمدينة والحي', desc: 'صافي المبيعات مجمّعًا على مستوى من شجرة المناطق، مع حصة كل منها ومتوسط الفاتورة.',
    filters: [...SCOPE, 'type'],
    groupBy: [{ key: 'area', label: 'المنطقة الرئيسية' }, { key: 'city', label: 'المدينة' }, { key: 'district', label: 'الحي' }],
    run: async (c) => {
      const lv = ['area', 'city', 'district'].includes(c.q.groupBy ?? '') ? c.q.groupBy! : 'area';
      const dims = lv === 'district' ? ['city', 'district'] : lv === 'city' ? ['area', 'city'] : ['area'];
      const r = await agg(c, { fact: 'order', dims, measures: ['invoices', 'net', 'total', 'avg'], orderBy: 'net', desc: true });
      const sum = r.rows.reduce((n, x) => n + Number(x.net ?? 0), 0);
      const rows = r.rows.map((x) => ({ ...x, share: sum ? Number(x.net ?? 0) / sum : 0 }));
      const branches = await c.prisma.$queryRaw<{ n: bigint }[]>(branchCountSql(c.f));
      return {
        ...r, rows, columns: [...r.columns, col('share', 'الحصة', 'pct')],
        chart: { x: lv, y: 'net', kind: 'bar' },
        note: 'المستوى يُحدَّد في «الهيكل التنظيمي» لكل عقدة في شجرة المناطق؛ الفروع التي لا تقع تحت مستوى معيّن تظهر «—».',
        kpis: [{ label: 'صافي المبيعات', value: r.totals?.net ?? 0, type: 'money' }, { label: 'الفروع البائعة', value: Number(branches[0]?.n ?? 0), type: 'int' }],
      };
    },
  },
  {
    id: '02', group: G.summary, title: 'إجمالي المبيعات باليوم', desc: 'صافي مبيعات كل متجر في كل يوم، مع عدد الفواتير ومتوسط الفاتورة.',
    filters: SCOPE,
    run: (c) => agg(c, { fact: 'order', dims: ['tenant', 'date', 'warehouse', 'branch'], measures: ['net', 'invoices', 'avg'] }),
  },
  {
    id: '03', group: G.summary, title: 'إجمالي المبيعات بالوقت', desc: 'المبيعات موزعة على ساعات اليوم.',
    filters: [...SCOPE, 'type'],
    run: (c) => agg(c, { fact: 'order', dims: ['hour'], measures: ['invoices', 'net', 'vat', 'total', 'avg'] }, { chart: { x: 'hour', y: 'total', kind: 'bar' } }),
  },
  {
    id: '04', group: G.summary, title: 'إجمالي مبيعات يوم المتاجر', desc: 'إجمالي كل متجر لكل يوم عمل: قبل الضريبة والضريبة والإجمالي.',
    filters: SCOPE,
    run: (c) => agg(c, { fact: 'order', dims: ['tenant', 'branchCode', 'branch', 'date'], measures: ['net', 'vat', 'total'] }),
  },
  {
    id: '05', group: G.summary, title: 'ملخص المبيعات (الفواتير)', desc: 'كل فاتورة: التاريخ والوقت وطريقة البيع والمبالغ والخصم والضريبة والكاشير ونوع الدفع.',
    filters: [...SCOPE, 'cashier', 'invoice', 'customer', 'type', 'product', 'category', 'showWarehouse', 'discountOnly', 'refundsOnly'],
    run: (c) => invoices(c),
  },
  {
    id: '06', group: G.summary, title: 'إجمالي المبيعات مع آخر مزامنة', desc: 'مبيعات كل متجر مع آخر مزامنة لأجهزته وعدد الطلبات المعلّقة، للتأكد من وصول مبيعات كل الفروع.',
    filters: SCOPE,
    run: async (c) => {
      const r = await agg(c, { fact: 'order', dims: ['branchCode', 'branch'], measures: ['invoices', 'net', 'total'] });
      const devices = await c.prisma.device.findMany({
        where: { branch: { companyId: c.f.companyId, ...(c.f.branchIds ? { id: { in: c.f.branchIds } } : {}) }, apiTokenHash: { not: null } },
        select: { branch: { select: { code: true, name: true } }, lastSyncAt: true, pendingCount: true },
      });
      const byBranch = new Map<string, { last: Date | null; pending: number; code: string | null }>();
      for (const d of devices) {
        const e = byBranch.get(d.branch.name) ?? { last: null, pending: 0, code: d.branch.code };
        if (d.lastSyncAt && (!e.last || d.lastSyncAt > e.last)) e.last = d.lastSyncAt;
        e.pending += d.pendingCount;
        byBranch.set(d.branch.name, e);
      }
      for (const [name, e] of byBranch) if (!r.rows.some((x) => x.branch === name)) r.rows.push({ branchCode: e.code, branch: name, invoices: 0, net: 0, total: 0 });
      const minSync = c.q.lastSync ? new Date(`${c.q.lastSync}T00:00:00+03:00`) : null;
      r.rows = r.rows.map((x) => {
        const e = byBranch.get(String(x.branch));
        return { ...x, lastSync: e?.last?.toISOString() ?? null, pending: e?.pending ?? 0, late: !e?.last || (minSync && e.last < minSync) ? 'نعم' : '' };
      });
      r.columns.push(col('lastSync', 'آخر مزامنة', 'datetime'), col('pending', 'طلبات معلّقة', 'int', true), col('late', 'متأخرة', 'text'));
      r.totals = totalsOf(r.rows, r.columns);
      return r;
    },
  },

  // ── تفاصيل المبيعات ──
  {
    id: '07', group: G.details, title: 'المبيعات', desc: 'قائمة فواتير البيع بالتفصيل: كل فاتورة بمبلغها وخصمها وضريبتها والكاشير.',
    filters: [...SCOPE, 'cashier', 'invoice', 'customer', 'type', 'product', 'category', 'showWarehouse'],
    run: (c) => invoices({ ...c, f: { ...c.f, includeRefunds: false } }),
  },
  {
    id: '08', group: G.details, title: 'كل تفاصيل معاملة البيع', desc: 'كل سطور الفواتير: الصنف والسعر والكمية والإجمالي.',
    filters: [...SCOPE, 'product', 'category'],
    run: (c) => lines(c),
  },
  {
    id: '09', group: G.details, title: 'المبيعات المرتجعة', desc: 'فواتير المرتجع (الإشعارات الدائنة) مع رقم الفاتورة الأصلية.',
    filters: [...SCOPE, 'cashier', 'invoice', 'customer', 'type', 'product', 'category'],
    run: (c) => invoices(c, { refunds: true }),
  },
  {
    id: '10', group: G.details, title: 'مبيعات النظام (حسب الجهاز)', desc: 'مبيعات كل جهاز كاشير في كل متجر للفترة.',
    filters: [...SCOPE, 'device'],
    run: (c) => agg(c, { fact: 'order', dims: ['branchCode', 'branch', 'device'], measures: ['invoices', 'refunds', 'discount', 'net', 'vat', 'total'] }),
  },
  {
    id: '11', group: G.details, title: 'تفاصيل مبيعات النظام', desc: 'لكل متجر: الفواتير والمرتجعات والخصم والصافي والضريبة والإجمالي.',
    filters: SCOPE,
    run: (c) => agg(c, { fact: 'order', dims: ['tenant', 'branchCode', 'branch'], measures: ['invoices', 'refunds', 'gross', 'discount', 'net', 'vat', 'total', 'refundTotal'] }),
  },
  {
    id: '12', group: G.details, title: 'معاملات الزكاة (ZATCA)', desc: 'حالة إرسال كل فاتورة وإشعار دائن لهيئة الزكاة، مع ملخص الإجمالي والضريبة. إعادة الإرسال من صفحة الفوترة الإلكترونية.',
    filters: [...SCOPE, 'zatcaStatus'],
    run: async (c) => {
      const f = c.f;
      const st = c.q.zatcaStatus;
      const rows = await c.prisma.$queryRaw<Record<string, unknown>[]>`
        SELECT z."issuedAt", z.number, CASE z.type WHEN 'INVOICE' THEN 'فاتورة مبسطة' WHEN 'CREDIT_NOTE' THEN 'إشعار دائن' ELSE 'إشعار مدين' END AS "docType",
          CASE z.status WHEN 'PENDING' THEN 'بانتظار الإرسال' WHEN 'REPORTED' THEN 'مقبولة' WHEN 'WARNING' THEN 'مقبولة بتحذيرات' WHEN 'REJECTED' THEN 'مرفوضة' ELSE 'تعذّر الإرسال' END AS status,
          b.name AS branch, z.total - z."vatAmount" AS net, z."vatAmount" AS vat, z.total, z."lastError" AS error
        FROM "ZatcaDocument" z JOIN "Order" o ON o.id = z."orderId" JOIN "Branch" b ON b.id = z."branchId"
        WHERE ${orderWhere({ ...f, includeRefunds: true })} ${st ? Prisma.sql`AND z.status::text = ${st}` : Prisma.empty}
        ORDER BY z."issuedAt" DESC LIMIT ${LIMIT + 1}`;
      const columns: Col[] = [
        col('issuedAt', 'التاريخ', 'datetime'), col('number', 'رقم الفاتورة', 'text'), col('docType', 'نوع الفاتورة', 'text'), col('branch', 'المتجر', 'text'),
        col('status', 'حالة التبليغ', 'text'), col('net', 'الإجمالي', 'money', true), col('vat', 'ض.ق.م', 'money', true), col('total', 'المجموع مع الضريبة', 'money', true),
        col('error', 'آخر خطأ', 'text'),
      ];
      const out = normalize(rows.slice(0, LIMIT), columns);
      return { columns, rows: out, totals: totalsOf(out, columns), truncated: rows.length > LIMIT };
    },
  },

  // ── الأصناف والتصنيفات ──
  {
    id: '13', group: G.items, title: 'إجمالي مبيعات الأصناف', desc: 'لكل صنف: الكمية، والسعر قبل الخصم وبعده، والضريبة، والتكلفة.',
    filters: [...SCOPE, 'product', 'category', 'type', 'showWarehouse', 'groupBy'],
    groupBy: [{ key: '', label: 'الصنف' }, { key: 'type', label: 'الصنف وطريقة البيع' }, { key: 'branch', label: 'الصنف والمتجر' }, { key: 'date', label: 'الصنف واليوم' }],
    run: (c) => {
      const g = c.q.groupBy;
      return agg(c, { fact: 'line', dims: [...wh(c), ...(g ? [g] : []), 'category', 'productCode', 'product'], measures: ['qty', 'gross', 'discount', 'net', 'vat', 'total', 'cost'], orderBy: g ? undefined : 'total', desc: true });
    },
  },
  {
    id: '14', group: G.items, title: 'إجمالي مبيعات التصنيفات', desc: 'لكل فئة: الكمية والسعر والضريبة والتكلفة، مع فلتر الساعات وخيار يشمل المرتجع.',
    filters: [...SCOPE, 'category', 'hours', 'type', 'showWarehouse', 'includeRefunds'],
    run: (c) => agg(c, { fact: 'line', dims: [...wh(c), 'category'], measures: ['qty', 'net', 'vat', 'total', 'cost'], orderBy: 'total', desc: true }, { chart: { x: 'category', y: 'total', kind: 'bar' } }),
  },
  {
    id: '15', group: G.items, title: 'مبيعات الأصناف بالوقت', desc: 'مبيعات الأصناف موزعة على ساعات اليوم.',
    filters: [...SCOPE, 'product', 'hours', 'showWarehouse'],
    run: (c) => agg(c, { fact: 'line', dims: ['hour', ...wh(c), 'productCode', 'product'], measures: ['qty', 'net', 'vat', 'total', 'cost'] }),
  },
  {
    id: '16', group: G.items, title: 'مبيعات التصنيفات بالوقت', desc: 'مبيعات الفئات موزعة على ساعات اليوم.',
    filters: [...SCOPE, 'category', 'hours', 'showWarehouse'],
    run: (c) => agg(c, { fact: 'line', dims: ['hour', ...wh(c), 'category'], measures: ['qty', 'net', 'vat', 'total'] }),
  },
  {
    id: '17', group: G.items, title: 'مبيعات الأصناف للكاشير', desc: 'مبيعات الأصناف لكل كاشير: الكمية والسعر والضريبة والتكلفة.',
    filters: [...SCOPE, 'product', 'category', 'type', 'cashier', 'showWarehouse'],
    run: (c) => agg(c, { fact: 'line', dims: [...wh(c), 'cashier', 'category', 'productCode', 'product'], measures: ['qty', 'net', 'vat', 'total', 'cost'] }),
  },
  {
    id: '18', group: G.items, title: 'فئات المبيعات حسب الكاشير', desc: 'مبيعات كل فئة لكل كاشير في كل متجر.',
    filters: [...SCOPE, 'cashier', 'category', 'type'],
    run: (c) => agg(c, { fact: 'line', dims: ['branchCode', 'branch', 'category', 'cashier'], measures: ['qty', 'net', 'vat', 'total'] }),
  },
  {
    id: '19', group: G.items, title: 'الأصناف غير المبيعة', desc: 'الأصناف المفعّلة التي لم تُبع في الفترة، لمراجعة المنيو.',
    filters: [...SCOPE, 'category'],
    run: async (c) => {
      const f = c.f;
      // ما بيع في الفترة من محرك التقارير (التجميعات اليومية + اليوم المفتوح)
      const sold = await c.prisma.$queryRaw<{ productId: string }[]>(aggregateSql({ fact: 'line', dims: ['productId'], measures: ['qty'] }, { ...f, includeRefunds: false }).sql);
      const soldIds = sold.map((x) => x.productId);
      const rows = await c.prisma.$queryRaw<Record<string, unknown>[]>`
        SELECT p.sku AS "productCode", p.name AS product, c.name AS category, p.price
        FROM "Product" p JOIN "Category" c ON c.id = p."categoryId"
        WHERE p."companyId" = ${f.companyId}::uuid AND p."isActive" AND NOT EXISTS (SELECT 1 FROM "Product" ch WHERE ch."parentId" = p.id)
          ${f.categoryId ? Prisma.sql`AND p."categoryId" = ${f.categoryId}::uuid` : Prisma.empty}
          AND NOT (p.id = ANY(${soldIds}::uuid[]))
        ORDER BY c.name, p.name`;
      const columns = [col('productCode', 'كود المنتج', 'text'), col('product', 'اسم الصنف', 'text'), col('category', 'الفئة', 'text'), col('price', 'السعر', 'money')];
      return { columns, rows: normalize(rows, columns) };
    },
  },
  {
    id: '20', group: G.items, title: 'الأصناف الأعلى مبيعًا', desc: 'أعلى الأصناف مبيعًا بعدد تختاره، جدولًا ورسمًا.',
    filters: [...SCOPE, 'category', 'type', 'top'],
    run: (c) => agg(c, { fact: 'line', dims: ['product'], measures: ['qty', 'net', 'vat', 'total'], orderBy: 'total', desc: true, limit: Math.min(Number(c.q.top) || 10, 100) }, { chart: { x: 'product', y: 'total', kind: 'bar' } }),
  },
  {
    id: '21', group: G.items, title: 'مبيعات الوجبات المجمعة', desc: 'مبيعات الكومبو، مع مكوّناتها عند الطلب.',
    filters: [...SCOPE, 'product', 'type', 'showWarehouse'],
    run: async (c) => {
      const combos = await c.prisma.comboItem.findMany({ where: { combo: { companyId: c.f.companyId } }, select: { comboId: true, combo: { select: { name: true } } }, distinct: ['comboId'] });
      if (!combos.length) return { columns: [], rows: [], note: 'لا توجد وجبات مجمعة (كومبو) معرّفة في المنيو بعد.' };
      const r = await agg(c, { fact: 'line', dims: [...wh(c), 'branch', 'type', 'productCode', 'product'], measures: ['qty', 'discount', 'net', 'vat', 'total'] });
      const names = new Set(combos.map((x) => x.combo.name));
      r.rows = r.rows.filter((x) => names.has(String(x.product)));
      r.totals = totalsOf(r.rows, r.columns);
      return r;
    },
  },
  {
    id: '22', group: G.items, title: 'مبيعات الأصناف للمستأجرين (بالفاتورة)', desc: 'مبيعات الأصناف على مستوى كل فاتورة لكل مستأجر (شركة امتياز) ومتجر.',
    filters: [...SCOPE, 'product', 'category'],
    run: (c) => lines(c),
  },
  {
    id: '23', group: G.items, title: 'ملخص مبيعات الأصناف للمستأجرين', desc: 'لكل مستأجر ومتجر: كمية كل صنف وصافي مبلغه.',
    filters: [...SCOPE, 'product', 'category'],
    run: (c) => lines(c, true),
  },

  // ── المدفوعات والكاشير ──
  {
    id: '24', group: G.pay, title: 'إجمالي المبيعات حسب طرق الدفع', desc: 'العدد والمبلغ لكل طريقة دفع لكل يوم ومتجر.',
    filters: [...SCOPE, 'tender', 'showWarehouse'],
    run: (c) => agg(c, { fact: 'payment', dims: ['tenant', 'date', ...wh(c), 'branch', 'tenderCode', 'tender'], measures: ['count', 'amount'] }),
  },
  {
    id: '25', group: G.pay, title: 'ملخص طرق الدفع', desc: 'المبيعات حسب طريقة الدفع، مع تجميع اختياري حسب التاريخ.',
    filters: [...SCOPE, 'tender', 'groupBy'],
    groupBy: [{ key: '', label: 'الفترة كاملة' }, { key: 'date', label: 'حسب التاريخ' }, { key: 'branch', label: 'حسب المتجر' }],
    run: (c) => agg(c, { fact: 'payment', dims: [...(c.q.groupBy ? [c.q.groupBy] : []), 'tenderCode', 'tender'], measures: ['count', 'amount'] }, c.q.groupBy ? {} : { chart: { x: 'tender', y: 'amount', kind: 'bar' } }),
  },
  {
    id: '26', group: G.pay, title: 'طرق الدفع بالوقت', desc: 'المبيعات حسب طريقة الدفع موزعة على ساعات اليوم.',
    filters: [...SCOPE, 'tender', 'hours', 'showWarehouse'],
    run: (c) => agg(c, { fact: 'payment', dims: ['date', 'hour', ...wh(c), 'tenderCode', 'tender'], measures: ['count', 'amount'] }),
  },
  {
    id: '27', group: G.pay, title: 'طرق الدفع حسب الكاشير', desc: 'المبيعات حسب طريقة الدفع لكل كاشير.',
    filters: [...SCOPE, 'cashier', 'tender', 'showWarehouse'],
    run: (c) => agg(c, { fact: 'payment', dims: ['date', ...wh(c), 'cashier', 'tenderCode', 'tender'], measures: ['count', 'amount'] }),
  },
  {
    id: '28', group: G.pay, title: 'إجمالي مبيعات الكاشير', desc: 'لكل كاشير: قبل الضريبة والضريبة وبعد الضريبة.',
    filters: [...SCOPE, 'cashier'],
    run: (c) => agg(c, { fact: 'order', dims: ['cashier'], measures: ['invoices', 'refunds', 'discount', 'net', 'vat', 'total', 'avg'], orderBy: 'total', desc: true }),
  },
  {
    id: '29', group: G.pay, title: 'بيانات التدفق (أيام العمل)', desc: 'فترات عمل كل متجر: بداية اليوم ونهايته، والمبيعات، والنقد المتوقع والمعدود.',
    filters: SCOPE,
    run: async (c) => {
      const f = c.f;
      const rows = await c.prisma.$queryRaw<Record<string, unknown>[]>`
        SELECT b.name AS branch, d.date, CASE d.status WHEN 'CLOSED' THEN 'مقفل' ELSE 'مفتوح' END AS status,
          (SELECT MIN(s."openedAt") FROM "Shift" s WHERE s."branchId" = d."branchId" AND s."businessDate" = d.date) AS "startAt",
          (SELECT u.name FROM "Shift" s JOIN "User" u ON u.id = s."userId" WHERE s."branchId" = d."branchId" AND s."businessDate" = d.date ORDER BY s."openedAt" LIMIT 1) AS "startBy",
          (SELECT MAX(s."closedAt") FROM "Shift" s WHERE s."branchId" = d."branchId" AND s."businessDate" = d.date) AS "endAt",
          (SELECT u.name FROM "Shift" s JOIN "User" u ON u.id = s."userId" WHERE s."branchId" = d."branchId" AND s."businessDate" = d.date AND s."closedAt" IS NOT NULL ORDER BY s."closedAt" DESC LIMIT 1) AS "endBy",
          -- اليوم المقفل من لقطته (صافي بعد المرتجع)، والمفتوح من طلباته
          COALESCE(CASE WHEN d.status = 'CLOSED' THEN (d.snapshot->>'net')::bigint END,
            (SELECT COALESCE(SUM(CASE WHEN o.status = 'REFUNDED' THEN -o.total ELSE o.total END), 0) FROM "Order" o WHERE o."branchId" = d."branchId" AND o."businessDate" = d.date AND o.status IN ('PAID', 'REFUNDED'))) AS total,
          (SELECT SUM(s."expectedCash") FROM "Shift" s WHERE s."branchId" = d."branchId" AND s."businessDate" = d.date) AS expected,
          (SELECT SUM(s."closingCash") FROM "Shift" s WHERE s."branchId" = d."branchId" AND s."businessDate" = d.date) AS counted
        FROM "BusinessDay" d JOIN "Branch" b ON b.id = d."branchId"
        WHERE d."companyId" = ${f.companyId}::uuid AND d.date BETWEEN ${day(f.from)} AND ${day(f.to)}
          ${f.branchIds ? Prisma.sql`AND d."branchId" = ANY(${f.branchIds}::uuid[])` : Prisma.empty}
        ORDER BY d.date DESC, b.name LIMIT ${LIMIT}`;
      const columns: Col[] = [
        col('branch', 'المتجر', 'text'), col('date', 'يوم العمل', 'date'), col('status', 'الحالة', 'text'), col('startBy', 'بدء بواسطة', 'text'),
        col('startAt', 'بدء في', 'datetime'), col('endBy', 'إنتهاء بواسطة', 'text'), col('endAt', 'إنتهاء في', 'datetime'),
        col('total', 'القيمة الكلية', 'money', true), col('expected', 'النقد المتوقع', 'money', true), col('counted', 'النقد المعدود', 'money', true),
      ];
      const out = normalize(rows, columns);
      return { columns, rows: out, totals: totalsOf(out, columns) };
    },
  },
  {
    id: '30', group: G.pay, title: 'ورديات الكاشير', desc: 'كل وردية: من فتحها وأغلقها، والوقت، والمبيعات، والعهدة، والنقد المتوقع والمعدود.',
    filters: [...SCOPE, 'cashier', 'shiftStatus'],
    run: (c) => shifts(c),
  },
  {
    id: '31', group: G.pay, title: 'العجز والزيادة', desc: 'العجز أو الزيادة لكل وردية، مع قيمة المرتجع والملغي وتفاصيل كل طريقة دفع.',
    filters: [...SCOPE, 'cashier', 'showWarehouse'],
    run: (c) => shifts({ ...c, q: { ...c.q, shiftStatus: 'CLOSED' } }, true),
  },
  {
    id: '32', group: G.pay, title: 'العهدة وحركات النقد', desc: 'العهدة الافتتاحية لكل وردية وكل إدخال أو إخراج نقد من الدرج (إيداع، مصروف نثري، فكة).',
    filters: [...SCOPE, 'cashier'],
    run: async (c) => {
      const f = c.f;
      const rows = await c.prisma.$queryRaw<Record<string, unknown>[]>`
        SELECT * FROM (
          SELECT s."openedAt" AS at, 'عهدة افتتاحية' AS kind, NULL::text AS reference, b.name AS branch, s."openingCash" AS amount, u.name AS cashier, NULL::text AS note
          FROM "Shift" s JOIN "Branch" b ON b.id = s."branchId" JOIN "User" u ON u.id = s."userId"
          WHERE b."companyId" = ${f.companyId}::uuid AND s."businessDate" BETWEEN ${day(f.from)} AND ${day(f.to)} AND s."openingCash" > 0
            ${f.branchIds ? Prisma.sql`AND s."branchId" = ANY(${f.branchIds}::uuid[])` : Prisma.empty}
            ${f.userId ? Prisma.sql`AND s."userId" = ${f.userId}::uuid` : Prisma.empty}
          UNION ALL
          SELECT m."createdAt", CASE m.reason WHEN 'BANK_DEPOSIT' THEN 'إيداع بنكي' WHEN 'PETTY_EXPENSE' THEN 'مصروف نثري' WHEN 'PETTY_PURCHASE' THEN 'مشتريات نقدية للمخزون' WHEN 'SUPPLIER_PAYMENT' THEN 'دفع لمورد'
              WHEN 'FLOAT_IN' THEN 'إضافة فكة / عهدة' WHEN 'OTHER_IN' THEN 'إدخال آخر' ELSE 'إخراج آخر' END,
            m.reference, b.name, CASE WHEN m.type = 'OUT' THEN -m.amount ELSE m.amount END, u.name, m.note
          FROM "CashMovement" m JOIN "Branch" b ON b.id = m."branchId" JOIN "User" u ON u.id = m."userId"
          WHERE b."companyId" = ${f.companyId}::uuid AND m."businessDate" BETWEEN ${day(f.from)} AND ${day(f.to)}
            ${f.branchIds ? Prisma.sql`AND m."branchId" = ANY(${f.branchIds}::uuid[])` : Prisma.empty}
            ${f.userId ? Prisma.sql`AND m."userId" = ${f.userId}::uuid` : Prisma.empty}
        ) z ORDER BY at DESC LIMIT ${LIMIT}`;
      const columns: Col[] = [
        col('at', 'التاريخ', 'datetime'), col('kind', 'الحركة', 'text'), col('reference', 'رقم الإيصال', 'text'), col('branch', 'المتجر', 'text'),
        col('amount', 'القيمة', 'money', true), col('cashier', 'الكاشير', 'text'), col('note', 'ملاحظة', 'text'),
      ];
      const out = normalize(rows, columns);
      return { columns, rows: out, totals: totalsOf(out, columns) };
    },
  },

  // ── العروض والخصومات ──
  {
    id: '33', group: G.promo, title: 'الخصومات', desc: 'عدد مرات الخصم والكمية وإجمالي الخصم لكل يوم.',
    filters: SCOPE,
    run: (c) => discounts(c, ['date']),
  },
  {
    id: '34', group: G.promo, title: 'الخصومات للموظف', desc: 'الخصومات لكل كاشير: عدد مرات الاستخدام وإجمالي الخصم.',
    filters: [...SCOPE, 'cashier', 'showWarehouse'],
    run: (c) => discounts(c, [...wh(c), 'cashier']),
  },
  {
    id: '35', group: G.promo, title: 'الخصم حسب طريقة البيع', desc: 'الخصومات حسب طريقة البيع.',
    filters: [...SCOPE, 'type', 'showWarehouse'],
    run: (c) => discounts(c, [...wh(c), 'type']),
  },
  {
    id: '36', group: G.promo, title: 'تفاصيل الخصم', desc: 'كل فاتورة عليها خصم: المبلغ قبل الخصم وبعده والكاشير.',
    filters: [...SCOPE, 'cashier', 'type', 'showWarehouse'],
    run: (c) => invoices({ ...c, f: { ...c.f, discountOnly: true } }),
  },
  {
    id: '47', group: G.promo, title: 'المبيعات حسب العروض', desc: 'لكل عرض: عدد الطلبات التي طُبّق عليها، وقيمة خصمه، ومبيعات تلك الطلبات ونسبة الخصم، مع تفصيل حسب المتجر أو اليوم أو القناة.',
    filters: [...SCOPE, 'type', 'groupBy'],
    groupBy: [{ key: '', label: 'العرض' }, { key: 'branch', label: 'حسب المتجر' }, { key: 'date', label: 'حسب اليوم' }, { key: 'type', label: 'حسب طريقة البيع والقناة' }],
    run: promoSales,
  },
  {
    id: '37', group: G.promo, title: 'مبيعات الولاء', desc: 'فواتير العملاء المسجلين (رقم الجوال) ونقاطهم.',
    filters: [...SCOPE, 'cashier', 'customer', 'type'],
    run: async (c) => {
      const r = await invoices({ ...c, f: { ...c.f, hasCustomer: true } });
      return { ...r, note: 'برنامج الولاء (كسب النقاط واستبدالها) لم يُفعّل بعد؛ تظهر هنا فواتير العملاء المسجلين برقم الجوال.' };
    },
  },

  // ── المشتريات والوارد ──
  {
    id: '48', group: G.purchases, title: 'مشتريات الفروع حسب الفترة',
    desc: 'كل ما دخل مخزون الفروع: فواتير الموردين، واستلام أوامر الشراء، والتوريد من المستودع، ناقص المرتجعات. بالكمية والقيمة ومتوسط سعر الوحدة، حسب الفرع أو الصنف أو المورد أو الشهر.',
    filters: [...SCOPE, 'product', 'groupBy'],
    groupBy: [
      { key: 'branch,item', label: 'الفرع والصنف' },
      { key: 'branch', label: 'حسب الفرع' },
      { key: 'item', label: 'حسب الصنف' },
      { key: 'supplier', label: 'حسب المورد أو المستودع' },
      { key: 'category', label: 'حسب فئة المخزون' },
      { key: 'month', label: 'حسب الشهر' },
      { key: 'branch,month', label: 'الفرع والشهر' },
      { key: 'item,month', label: 'الصنف والشهر' },
      { key: 'branch,item,month', label: 'الفرع والصنف والشهر' },
      { key: 'source', label: 'حسب المصدر (مورد، أمر شراء، مستودع)' },
    ],
    run: purchasesSummary,
  },
  {
    id: '49', group: G.purchases, title: 'تفاصيل مشتريات الفروع',
    desc: 'كل سطر وارد: التاريخ والمصدر ورقم المستند ورقم فاتورة المورد والفرع والمورد والصنف والكمية وسعر الوحدة والقيمة.',
    filters: [...SCOPE, 'product'],
    run: purchasesDetail,
  },

  // ── التكلفة والربحية ──
  {
    id: '38', group: G.cost, title: 'مبيعات المنتجات والتكلفة', desc: 'المبيعات مقابل تكلفة الوصفة لكل فئة أو صنف: الربح الإجمالي والهامش.',
    filters: [...SCOPE, 'category', 'product', 'groupBy'],
    groupBy: [{ key: 'category', label: 'حسب الفئة' }, { key: 'product', label: 'تفاصيل الأصناف' }],
    run: (c) => agg(c, {
      fact: 'line', dims: c.q.groupBy === 'product' ? ['category', 'productCode', 'product'] : ['category'],
      measures: ['qty', 'net', 'cost', 'profit', 'margin'], orderBy: 'net', desc: true,
    }, { note: 'التكلفة = كميات الوصفة × متوسط تكلفة كل صنف حاليًا. الأصناف بلا وصفة تظهر بتكلفة صفر.' }),
  },

  // ── المقارنات ──
  {
    id: '39', group: G.compare, title: 'مقارنة المبيعات التفصيلية', desc: 'صافي كل متجر في الفترة مقابل فترة أخرى، مع الفرق ونسبة التغير.',
    filters: [...SCOPE, 'compare'],
    run: (c) => compare(c, ['branchCode', 'branch']),
  },
  {
    id: '40', group: G.compare, title: 'مقارنة المبيعات (الفترات)', desc: 'صافي الفترة مقابل فترة أخرى حسب طريقة البيع.',
    filters: [...SCOPE, 'compare'],
    run: (c) => compare(c, ['type']),
  },
  {
    id: '41', group: G.compare, title: 'مقارنة المبيعات الإجمالية (المناطق)', desc: 'صافي كل منطقة ومستأجر في الفترة مقابل فترة أخرى.',
    filters: [...SCOPE, 'compare'],
    run: (c) => compare(c, ['region', 'tenant']),
  },

  // ── العملاء ──
  {
    id: '42', group: G.customers, title: 'مبيعات العملاء', desc: 'لكل عميل: عدد الطلبات والإجمالي والضريبة والخصومات.',
    filters: [...SCOPE, 'customer'],
    run: (c) => customers(c, false),
  },
  {
    id: '43', group: G.customers, title: 'المبيعات (نقاط)', desc: 'لكل عميل: الطلبات والمبالغ والخصومات ونقاط الولاء.',
    filters: [...SCOPE, 'customer'],
    run: (c) => customers(c, true),
  },

  // ── الإقفال والمراجعة ──
  {
    id: '44', group: G.close, title: 'نهاية اليوم', desc: 'إقفال كل يوم عمل لكل متجر: البداية والنهاية والنثرية والمبيعات والمرتجع والدخل والحالة.',
    filters: [...SCOPE, 'dayStatus'],
    run: async (c) => {
      const f = c.f;
      const days = await c.prisma.businessDay.findMany({
        where: {
          companyId: f.companyId, date: { gte: f.from, lte: f.to },
          ...(f.branchIds ? { branchId: { in: f.branchIds } } : {}),
          ...(c.q.dayStatus ? { status: c.q.dayStatus } : {}),
        },
        orderBy: [{ date: 'desc' }],
        take: LIMIT,
      });
      const branches = new Map((await c.prisma.branch.findMany({ where: { companyId: f.companyId }, select: { id: true, name: true, code: true, dayCutoffMinutes: true } })).map((b) => [b.id, b]));
      const bounds = (d: Date, branchId?: string) => {
        const cut = (branchId ? branches.get(branchId)?.dayCutoffMinutes : null) ?? c.cutoff;
        const start = new Date(d.getTime() + cut * 60_000 - 3 * 3600_000);
        return { start, end: new Date(start.getTime() + 86400_000) };
      };
      const sums = await c.prisma.$queryRaw<{ branchId: string; date: Date; sales: bigint; refunds: bigint; petty: bigint }[]>`
        SELECT d."branchId", d.date,
          COALESCE(CASE WHEN d.status = 'CLOSED' THEN (d.snapshot->>'sales')::bigint END,
            (SELECT COALESCE(SUM(o.total), 0) FROM "Order" o WHERE o."branchId" = d."branchId" AND o."businessDate" = d.date AND o.status = 'PAID')) AS sales,
          COALESCE(CASE WHEN d.status = 'CLOSED' THEN (d.snapshot->>'refunds')::bigint END,
            (SELECT COALESCE(SUM(o.total), 0) FROM "Order" o WHERE o."branchId" = d."branchId" AND o."businessDate" = d.date AND o.status = 'REFUNDED')) AS refunds,
          (SELECT COALESCE(SUM(m.amount), 0) FROM "CashMovement" m WHERE m."branchId" = d."branchId" AND m."businessDate" = d.date AND m.reason IN ('PETTY_EXPENSE', 'PETTY_PURCHASE')) AS petty
        FROM "BusinessDay" d WHERE d.id = ANY(${days.map((d) => d.id)}::uuid[])`;
      const key = (b: string, d: Date) => `${b}|${d.toISOString().slice(0, 10)}`;
      const sm = new Map(sums.map((s) => [key(s.branchId, s.date), s]));
      const rows = days.map((d) => {
        const s = sm.get(key(d.branchId, d.date));
        const bd = bounds(d.date, d.branchId);
        const sales = Number(s?.sales ?? 0), refunds = Number(s?.refunds ?? 0);
        return {
          branch: branches.get(d.branchId)?.name, date: d.date.toISOString().slice(0, 10),
          start: bd.start.toISOString(), end: (d.closedAt ?? bd.end).toISOString(),
          petty: Number(s?.petty ?? 0), sales, refunds, income: sales - refunds,
          status: d.status === 'CLOSED' ? 'مقفل' : 'مفتوح',
        };
      });
      const columns: Col[] = [
        col('branch', 'المتجر', 'text'), col('date', 'يوم العمل', 'date'), col('start', 'بداية اليوم', 'datetime'), col('end', 'نهاية اليوم / الإقفال', 'datetime'),
        col('petty', 'النثرية', 'money', true), col('sales', 'إجمالي المبيعات', 'money', true), col('refunds', 'إجمالي المرتجع', 'money', true),
        col('income', 'إجمالي الدخل', 'money', true), col('status', 'الحالة', 'text'),
      ];
      return { columns, rows, totals: totalsOf(rows, columns) };
    },
  },
  {
    id: '45', group: G.close, title: 'العائد اليومي', desc: 'لكل متجر ويوم: صافي المبيعات مقسّمًا على طرق الدفع (أعمدة حسب الطرق المستخدمة).',
    filters: SCOPE,
    run: async (c) => {
      const raw = await c.prisma.$queryRaw<Record<string, unknown>[]>(aggregateSql({ fact: 'payment', dims: ['date', 'warehouse', 'branchCode', 'branch', 'tenderCode'], measures: ['amount'] }, c.f).sql);
      const codes = [...new Set(raw.map((r) => String(r.tenderCode)))].sort();
      const map = new Map<string, Record<string, unknown>>();
      for (const r of raw) {
        const k = `${String((r.date as Date).toISOString().slice(0, 10))}|${r.branch}`;
        const row = map.get(k) ?? { date: (r.date as Date).toISOString().slice(0, 10), warehouse: r.warehouse, branchCode: r.branchCode, branch: r.branch, total: 0 };
        row[`t_${r.tenderCode}`] = Number(r.amount ?? 0);
        row.total = Number(row.total) + Number(r.amount ?? 0);
        map.set(k, row);
      }
      const columns: Col[] = [
        col('date', 'يوم العمل', 'date'), col('warehouse', 'كود المخزن', 'text'), col('branchCode', 'رقم المتجر', 'text'), col('branch', 'اسم المتجر', 'text'),
        ...codes.map((k) => col(`t_${k}`, k, 'money', true)), col('total', 'الإجمالي', 'money', true),
      ];
      const rows = [...map.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(a.branch).localeCompare(String(b.branch)));
      return { columns, rows, totals: totalsOf(rows, columns) };
    },
  },
];

async function discounts(c: Ctx, dims: string[]): Promise<Result> {
  const r = await agg({ ...c, f: { ...c.f, discountOnly: true, includeRefunds: false } }, { fact: 'order', dims, measures: ['invoices', 'gross', 'discount', 'total'] });
  r.columns = r.columns.map((x) => (x.key === 'invoices' ? { ...x, label: 'عدد مرات الاستخدام' } : x.key === 'total' ? { ...x, label: 'المبيعات بعد الخصم' } : x));
  r.rows = r.rows.map((x) => ({ promo: 'كل الخصومات (عروض ويدوي)', ...x }));
  r.columns.splice(dims.length, 0, col('promo', 'نوع الخصم', 'text'));
  return { ...r, note: 'يشمل خصومات العروض والخصم اليدوي بموافقة مشرف. للتفصيل حسب كل عرض راجع تقرير «المبيعات حسب العروض».' };
}

/**
 * المبيعات حسب العروض: من لقطة العروض المحفوظة مع كل طلب (المعرّف والاسم ومبلغ الخصم شامل الضريبة).
 * الطلب الذي طُبّق عليه عرضان يظهر في سطر كل منهما، فلا يُجمع عمود الطلبات والمبيعات أفقيًا (المؤشرات أعلى التقرير بلا تكرار).
 */
async function promoSales(c: Ctx): Promise<Result> {
  const f = c.f;
  const g = c.q.groupBy ?? '';
  const dim = g === 'branch' ? Prisma.sql`b.name`
    : g === 'date' ? Prisma.sql`o."businessDate"`
      : g === 'type' ? Prisma.sql`CASE o.type WHEN 'DRIVE_THRU' THEN 'درايف ثرو' WHEN 'TAKEAWAY' THEN 'سفري' WHEN 'DINE_IN' THEN 'محلي' WHEN 'DELIVERY' THEN 'توصيل' ELSE o.type::text END || COALESCE(' · ' || dp.name, '')`
        : null;
  const where = Prisma.sql`${orderWhere(f)} AND o.promotions IS NOT NULL AND jsonb_typeof(o.promotions) = 'array'`;
  const rows = await c.prisma.$queryRaw<Record<string, unknown>[]>`
    SELECT ${dim ?? Prisma.sql`NULL`} AS dim, COALESCE(MAX(pr.name), MAX(p->>'name')) AS promo,
      COUNT(DISTINCT o.id) AS orders,
      SUM((p->>'amount')::int) AS "discountGross",
      SUM(ROUND((p->>'amount')::numeric * 10000 / (10000 + COALESCE(b."taxRateBp", 1500)))) AS "discountNet",
      SUM(o.subtotal + o.discount) AS "grossNet",
      SUM(o.subtotal) AS net,
      SUM(o.total) AS total
    FROM "Order" o
    JOIN "Branch" b ON b.id = o."branchId"
    LEFT JOIN "DeliveryProvider" dp ON dp.id = o."deliveryProviderId"
    CROSS JOIN LATERAL jsonb_array_elements(o.promotions) p
    LEFT JOIN "Promotion" pr ON pr.id::text = p->>'id'
    WHERE ${where}
    GROUP BY 1, p->>'id'
    ORDER BY 1 NULLS FIRST, "discountGross" DESC
    LIMIT ${LIMIT}`;
  const dimCol = g === 'branch' ? col('dim', 'المتجر', 'text') : g === 'date' ? col('dim', 'التاريخ', 'date') : g === 'type' ? col('dim', 'طريقة البيع والقناة', 'text') : null;
  const columns: Col[] = [
    ...(dimCol ? [dimCol] : []),
    col('promo', 'العرض', 'text'),
    col('orders', 'عدد الطلبات', 'int'),
    col('discountGross', 'الخصم شامل الضريبة', 'money', true),
    col('discountNet', 'الخصم قبل الضريبة', 'money', true),
    col('net', 'صافي مبيعات الطلبات', 'money'),
    col('total', 'الإجمالي بعد الضريبة', 'money'),
    col('avg', 'متوسط الطلب', 'money'),
    col('rate', 'نسبة الخصم', 'pct'),
  ];
  const withCalc = rows.map((x) => {
    const orders = Number(x.orders ?? 0);
    const grossNet = Number(x.grossNet ?? 0);
    return { ...x, avg: orders ? Number(x.total ?? 0) / orders : 0, rate: grossNet ? Number(x.discountNet ?? 0) / grossNet : 0 };
  });
  const out = normalize(withCalc, columns);
  // المؤشرات بلا تكرار للطلب الذي عليه أكثر من عرض
  const [k] = await c.prisma.$queryRaw<{ orders: bigint; net: bigint | null; disc: bigint | null }[]>`
    SELECT COUNT(*) AS orders, SUM(o.subtotal) AS net,
      SUM((SELECT SUM((p->>'amount')::int) FROM jsonb_array_elements(o.promotions) p)) AS disc
    FROM "Order" o WHERE ${where}`;
  return {
    columns, rows: out, totals: totalsOf(out, columns), truncated: rows.length >= LIMIT,
    kpis: [
      { label: 'طلبات عليها عرض', value: Number(k?.orders ?? 0), type: 'int' },
      { label: 'إجمالي خصم العروض (شامل الضريبة)', value: Number(k?.disc ?? 0), type: 'money' },
      { label: 'صافي مبيعات هذه الطلبات', value: Number(k?.net ?? 0), type: 'money' },
    ],
    chart: g ? undefined : { x: 'promo', y: 'discountGross', kind: 'bar' },
    note: 'الطلب الذي طُبّق عليه أكثر من عرض يظهر تحت كل عرض، لذا لا تُجمع أعمدة الطلبات والمبيعات؛ المؤشرات أعلاه بلا تكرار. الخصم اليدوي غير مشمول، والمرتجعات لا تُخصم هنا.',
  };
}

// ───────────────────── المشتريات والوارد للفروع ─────────────────────

/**
 * وارد الفروع من حركات المخزون المرحّلة (المصدر المحاسبي الوحيد، بلا تكرار):
 * فواتير الموردين، واستلام أوامر الشراء، والتوريد من المستودع (للمملوك تحويل، وللامتياز بيع)، ومرتجعات الموردين بالسالب،
 * وفروق سعر الفاتورة عن الاستلام (قيمة بلا كمية). التحويل بين الفروع ليس شراءً فلا يدخل.
 * التاريخ: تاريخ المستند (فاتورة/مرتجع) وإلا وقت الاستلام بتوقيت الرياض.
 */
function purchaseQuery(f: F, cols: Prisma.Sql, tail: Prisma.Sql) {
  const parts: Prisma.Sql[] = [Prisma.sql`m.d BETWEEN ${day(f.from)} AND ${day(f.to)}`];
  if (f.branchIds) parts.push(Prisma.sql`m."branchId" = ANY(${f.branchIds}::uuid[])`);
  const since = sinceCond(f.since, 'm."branchId"', 'm.d');
  if (since) parts.push(since);
  if (f.product) {
    const q = `%${f.product}%`;
    parts.push(Prisma.sql`(i.name ILIKE ${q} OR i.sku ILIKE ${q})`);
  }
  return Prisma.sql`
    WITH m AS (
      SELECT mv.id, mv."branchId", mv."itemId", mv."refId", mv.quantity AS q, mv.value AS v,
        COALESCE(pp."businessDate", ((COALESCE(pi.date, pr.date, mv."createdAt") AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Riyadh')::date) AS d,
        CASE mv."refType" WHEN 'PURCHASE_INVOICE' THEN 'فاتورة مورد' WHEN 'PO_RECEIPT' THEN 'أمر شراء'
          WHEN 'PURCHASE_RETURN' THEN 'مرتجع لمورد' WHEN 'SUPPLY' THEN 'توريد من المستودع' WHEN 'PETTY_PURCHASE' THEN 'مشتريات نقدية من الفرع' WHEN 'SUPPLY_CREDIT' THEN 'إشعار دائن توريد' ELSE mv."refType" END AS src,
        COALESCE(sup.name, 'المستودع: ' || wb.name, pp."vendorName", '—') AS party,
        COALESCE(pi.number, po.number, pr.number, sr.number, pp.number) AS doc,
        COALESCE(pi."supplierInvoiceNo", '') AS "supplierDoc"
      FROM "StockMovement" mv
      LEFT JOIN "PurchaseInvoice" pi ON mv."refType" = 'PURCHASE_INVOICE' AND pi.id = mv."refId"
      LEFT JOIN "PurchaseOrder" po ON mv."refType" = 'PO_RECEIPT' AND po.id = mv."refId"
      LEFT JOIN "PurchaseReturn" pr ON mv."refType" = 'PURCHASE_RETURN' AND pr.id = mv."refId"
      LEFT JOIN "SupplyRequest" sr ON mv."refType" = 'SUPPLY' AND sr.id = mv."refId"
      LEFT JOIN "PettyPurchase" pp ON mv."refType" = 'PETTY_PURCHASE' AND pp.id = mv."refId"
      LEFT JOIN "Supplier" sup ON sup.id = COALESCE(pi."supplierId", po."supplierId", pr."supplierId")
      LEFT JOIN "Branch" wb ON wb.id = sr."sourceId"
      WHERE mv."companyId" = ${f.companyId}::uuid
        AND (mv.type IN ('PURCHASE', 'PURCHASE_RETURN', 'SUPPLY_RECEIPT')
          OR (mv.type = 'TRANSFER_IN' AND mv."refType" = 'SUPPLY')
          OR (mv.type = 'COST_VARIANCE' AND mv."refType" IN ('PURCHASE_INVOICE', 'PO_RECEIPT', 'PURCHASE_RETURN', 'SUPPLY_CREDIT')))
    )
    SELECT ${cols} FROM m
    JOIN "Branch" b ON b.id = m."branchId"
    JOIN "InventoryItem" i ON i.id = m."itemId"
    LEFT JOIN "InventoryCategory" ic ON ic.id = i."categoryId"
    WHERE ${Prisma.join(parts, ' AND ')}
    ${tail}`;
}

/** كمية بوحدة الشراء (كرتون…) وإلا الوحدة الأساسية */
const P_QTY = Prisma.sql`SUM(m.q) / NULLIF(MAX(i."purchaseFactor"), 0)`;
const P_UNIT = Prisma.sql`MAX(COALESCE(NULLIF(i."purchaseUnit", ''), i."baseUnit"))`;

const PURCHASE_DIMS: Record<string, { sql: Prisma.Sql; col: Col }> = {
  branch: { sql: Prisma.sql`b.name`, col: col('branch', 'الفرع', 'text') },
  month: { sql: Prisma.sql`to_char(m.d, 'YYYY-MM')`, col: col('month', 'الشهر', 'text') },
  source: { sql: Prisma.sql`m.src`, col: col('source', 'المصدر', 'text') },
  supplier: { sql: Prisma.sql`m.party`, col: col('supplier', 'المورد / المستودع', 'text') },
  category: { sql: Prisma.sql`COALESCE(ic.name, 'بدون فئة')`, col: col('category', 'فئة المخزون', 'text') },
  item: { sql: Prisma.sql`i.name`, col: col('item', 'الصنف', 'text') },
};

async function purchasesSummary(c: Ctx): Promise<Result> {
  const keys = (c.q.groupBy || 'branch,item').split(',').filter((k) => PURCHASE_DIMS[k]);
  const dims = keys.length ? keys : ['branch', 'item'];
  const hasItem = dims.includes('item');
  const sel = dims.map((k) => Prisma.sql`${PURCHASE_DIMS[k].sql} AS "${Prisma.raw(k)}"`);
  const cols = Prisma.join([
    ...sel,
    ...(hasItem ? [Prisma.sql`${P_QTY} AS qty`, Prisma.sql`${P_UNIT} AS unit`] : []),
    Prisma.sql`COUNT(DISTINCT m."refId") AS docs`,
    Prisma.sql`SUM(m.v) AS value`,
  ], ', ');
  const groupN = dims.map((_k, i) => i + 1).join(', ');
  const sql = purchaseQuery(c.f, cols, Prisma.raw(`GROUP BY ${groupN} ORDER BY ${groupN} LIMIT ${LIMIT}`));
  const raw = await c.prisma.$queryRaw<Record<string, unknown>[]>(sql);
  const columns: Col[] = [
    ...dims.map((k) => PURCHASE_DIMS[k].col),
    ...(hasItem ? [col('qty', 'الكمية', 'qty'), col('unit', 'الوحدة', 'text'), col('avgCost', 'متوسط سعر الوحدة', 'money')] : []),
    col('docs', 'عدد المستندات', 'int'),
    col('value', 'القيمة قبل الضريبة', 'money', true),
  ];
  const rows = normalize(raw.map((x) => {
    const q = Number(x.qty ?? 0);
    return { ...x, qty: hasItem ? Math.round(q * 1000) / 1000 : undefined, avgCost: hasItem && q ? Number(x.value ?? 0) / q : null };
  }), columns);
  const total = rows.reduce((s, x) => s + Number(x.value ?? 0), 0);
  return {
    columns, rows, totals: totalsOf(rows, columns), truncated: raw.length >= LIMIT,
    kpis: [{ label: 'إجمالي الوارد قبل الضريبة', value: total, type: 'money' }, { label: 'الأسطر', value: rows.length, type: 'int' }],
    chart: dims.length === 1 && !hasItem ? { x: dims[0], y: 'value', kind: dims[0] === 'month' ? 'line' : 'bar' } : undefined,
    note: 'من الحركات المرحّلة فقط (المسودات لا تظهر). القيمة هي تكلفة الوارد للمخزون بعد خصومات الفاتورة وتوزيع المصاريف، والمرتجع بالسالب. التوريد من المستودع للفرع المملوك بتكلفة المستودع، ولفرع الامتياز بسعر التوريد.',
  };
}

async function purchasesDetail(c: Ctx): Promise<Result> {
  const cols = Prisma.sql`m.d AS date, m.src AS source, m.doc, m."supplierDoc", b.name AS branch, m.party AS supplier, i.name AS item,
    m.q / NULLIF(i."purchaseFactor", 0) AS qty, COALESCE(NULLIF(i."purchaseUnit", ''), i."baseUnit") AS unit, m.v AS value`;
  const sql = purchaseQuery(c.f, cols, Prisma.raw(`ORDER BY m.d DESC, m.doc, i.name LIMIT ${LIMIT}`));
  const raw = await c.prisma.$queryRaw<Record<string, unknown>[]>(sql);
  const columns: Col[] = [
    col('date', 'التاريخ', 'date'), col('source', 'المصدر', 'text'), col('doc', 'المستند', 'text'), col('supplierDoc', 'رقم فاتورة المورد', 'text'),
    col('branch', 'الفرع', 'text'), col('supplier', 'المورد / المستودع', 'text'), col('item', 'الصنف', 'text'),
    col('qty', 'الكمية', 'qty'), col('unit', 'الوحدة', 'text'), col('unitCost', 'سعر الوحدة', 'money'), col('value', 'القيمة قبل الضريبة', 'money', true),
  ];
  const rows = normalize(raw.map((x) => {
    const q = Number(x.qty ?? 0);
    return { ...x, qty: Math.round(q * 1000) / 1000, unitCost: q ? Number(x.value ?? 0) / q : null };
  }), columns);
  return { columns, rows, totals: totalsOf(rows, columns), truncated: raw.length >= LIMIT };
}

async function customers(c: Ctx, points: boolean): Promise<Result> {
  const f = c.f;
  const rows = await c.prisma.$queryRaw<Record<string, unknown>[]>`
    SELECT COALESCE(cu.name, '—') AS name, COALESCE(cu.phone, o."customerPhone") AS phone, cu."loyaltyPoints" AS points,
      COUNT(*) FILTER (WHERE o.status = 'PAID') AS orders,
      SUM(CASE WHEN o.status = 'REFUNDED' THEN -o.subtotal ELSE o.subtotal END) AS net,
      SUM(CASE WHEN o.status = 'REFUNDED' THEN -o."vatAmount" ELSE o."vatAmount" END) AS vat,
      SUM(CASE WHEN o.status = 'REFUNDED' THEN -o.total ELSE o.total END) AS total,
      SUM(CASE WHEN o.status = 'REFUNDED' THEN 0 ELSE o.discount END) AS discount
    FROM "Order" o LEFT JOIN "Customer" cu ON cu.id = o."customerId"
    WHERE ${orderWhere(f)} AND (o."customerId" IS NOT NULL OR COALESCE(o."customerPhone", '') <> '')
    GROUP BY 1, 2, 3 ORDER BY total DESC NULLS LAST LIMIT ${LIMIT}`;
  const columns: Col[] = [
    col('name', 'الاسم', 'text'), col('phone', 'الهاتف', 'text'), col('orders', 'عدد الطلبات', 'int', true), col('net', 'الإجمالي', 'money', true),
    col('vat', 'ض.ق.م', 'money', true), col('total', 'الإجمالي بعد الضريبة', 'money', true), col('discount', 'مجموع الخصومات', 'money', true),
    ...(points ? [col('points', 'مجموع النقاط', 'int', true)] : []),
  ];
  const out = normalize(rows, columns);
  return { columns, rows: out, totals: totalsOf(out, columns) };
}

/** للعرض في الكتالوج (بدون دالة التشغيل) */
export const CATALOG = REPORTS.map(({ run: _r, ...d }) => d);
