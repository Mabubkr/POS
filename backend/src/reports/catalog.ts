import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { sinceCond, sinceSql } from '../auth/scope';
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
  /** صلاحية إضافية فوق «عرض التقارير» (يكفي أيٌّ منها): بيانات حساسة كمستحقات الامتياز وحسابات الموردين */
  perm?: string[];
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

export const G = {
  summary: 'ملخص المبيعات', details: 'تفاصيل المبيعات', items: 'الأصناف والتصنيفات', pay: 'المدفوعات وأيام العمل',
  cashier: 'الكاشير والورديات',
  promo: 'العروض والخصومات', cost: 'التكلفة والربحية', compare: 'مقارنات المبيعات', customers: 'العملاء', close: 'الإقفال والمراجعة',
  purchases: 'المشتريات والوارد', suppliers: 'الموردون', zatca: 'الفوترة الإلكترونية', franchise: 'الامتياز', fleet: 'الأسطول والتوزيع',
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
    id: '17', group: G.cashier, title: 'مبيعات الأصناف للكاشير', desc: 'مبيعات الأصناف لكل كاشير: الكمية والسعر والضريبة والتكلفة.',
    filters: [...SCOPE, 'product', 'category', 'type', 'cashier', 'showWarehouse'],
    run: (c) => agg(c, { fact: 'line', dims: [...wh(c), 'cashier', 'category', 'productCode', 'product'], measures: ['qty', 'net', 'vat', 'total', 'cost'] }),
  },
  {
    id: '18', group: G.cashier, title: 'فئات المبيعات حسب الكاشير', desc: 'مبيعات كل فئة لكل كاشير في كل متجر.',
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
    id: '27', group: G.cashier, title: 'طرق الدفع حسب الكاشير', desc: 'المبيعات حسب طريقة الدفع لكل كاشير.',
    filters: [...SCOPE, 'cashier', 'tender', 'showWarehouse'],
    run: (c) => agg(c, { fact: 'payment', dims: ['date', ...wh(c), 'cashier', 'tenderCode', 'tender'], measures: ['count', 'amount'] }),
  },
  {
    id: '28', group: G.cashier, title: 'إجمالي مبيعات الكاشير', desc: 'لكل كاشير: قبل الضريبة والضريبة وبعد الضريبة.',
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
    id: '30', group: G.cashier, title: 'ورديات الكاشير', desc: 'كل وردية: من فتحها وأغلقها، والوقت، والمبيعات، والعهدة، والنقد المتوقع والمعدود.',
    filters: [...SCOPE, 'cashier', 'shiftStatus'],
    run: (c) => shifts(c),
  },
  {
    id: '31', group: G.cashier, title: 'العجز والزيادة', desc: 'العجز أو الزيادة لكل وردية، مع قيمة المرتجع والملغي وتفاصيل كل طريقة دفع.',
    filters: [...SCOPE, 'cashier', 'showWarehouse'],
    run: (c) => shifts({ ...c, q: { ...c.q, shiftStatus: 'CLOSED' } }, true),
  },
  {
    id: '32', group: G.cashier, title: 'العهدة وحركات النقد', desc: 'العهدة الافتتاحية لكل وردية وكل إدخال أو إخراج نقد من الدرج (إيداع، مصروف نثري، فكة).',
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
    id: '34', group: G.cashier, title: 'الخصومات للموظف', desc: 'الخصومات لكل كاشير: عدد مرات الاستخدام وإجمالي الخصم.',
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
      SELECT mv.id, mv."branchId", mv."itemId", mv."refId", mv."refType" AS rt, sup.id AS "supplierId", mv.quantity AS q, mv.value AS v,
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

// ═════════════════════ تقارير الكاشير والورديات ═════════════════════

const branchCond = (f: F, colName: string) => (f.branchIds ? Prisma.sql`AND ${Prisma.raw(colName)} = ANY(${f.branchIds}::uuid[])` : Prisma.empty);
const userCond = (f: F, colName: string) => (f.userId ? Prisma.sql`AND ${Prisma.raw(colName)} = ${f.userId}::uuid` : Prisma.empty);
const ratio = (a: unknown, b: unknown) => (Number(b) ? Number(a ?? 0) / Number(b) : null);

/** أداء كل كاشير: المبيعات ومتوسط الفاتورة والمبيعات في الساعة، والإلغاء والمرتجع والخصم والحذف من السلة، والعجز */
async function cashierPerformance(c: Ctx): Promise<Result> {
  const f = c.f;
  const rows = await c.prisma.$queryRaw<Record<string, unknown>[]>`
    WITH o AS (
      SELECT o."userId",
        COUNT(*) FILTER (WHERE o.status = 'PAID') AS invoices,
        COALESCE(SUM(o.subtotal) FILTER (WHERE o.status = 'PAID'), 0) AS sales,
        COUNT(*) FILTER (WHERE o.status = 'REFUNDED') AS "refundCount",
        COALESCE(SUM(o.subtotal) FILTER (WHERE o.status = 'REFUNDED'), 0) AS refunds,
        COUNT(*) FILTER (WHERE o.status = 'VOIDED') AS "voidCount",
        COALESCE(SUM(o.total) FILTER (WHERE o.status = 'VOIDED'), 0) AS voided,
        COUNT(*) FILTER (WHERE o.status = 'PAID' AND o.discount > 0) AS "discountCount",
        COALESCE(SUM(o.discount) FILTER (WHERE o.status = 'PAID'), 0) AS discount
      FROM "Order" o WHERE ${orderWhere({ ...f, includeRefunds: true, includeVoided: true })}
      GROUP BY 1
    ), s AS (
      SELECT s."userId", COUNT(*) AS shifts,
        SUM(EXTRACT(EPOCH FROM (COALESCE(s."closedAt", now()) - s."openedAt")) / 3600.0) AS hours,
        SUM(s."closingCash" - s."expectedCash") AS diff,
        SUM(LEAST(s."closingCash" - s."expectedCash", 0)) AS short
      FROM "Shift" s JOIN "Branch" b ON b.id = s."branchId"
      WHERE b."companyId" = ${f.companyId}::uuid AND s."businessDate" BETWEEN ${day(f.from)} AND ${day(f.to)}
        ${branchCond(f, 's."branchId"')} ${userCond(f, 's."userId"')}
      GROUP BY 1
    ), r AS (
      SELECT cr."userId", COUNT(*) AS removed, SUM(cr."unitPrice" * cr.quantity) AS "removedValue"
      FROM "CartRemoval" cr
      WHERE cr."companyId" = ${f.companyId}::uuid AND cr."businessDate" BETWEEN ${day(f.from)} AND ${day(f.to)}
        ${branchCond(f, 'cr."branchId"')} ${userCond(f, 'cr."userId"')}
      GROUP BY 1
    )
    SELECT u.code AS "cashierCode", u.name AS cashier, COALESCE(s.shifts, 0) AS shifts, COALESCE(s.hours, 0) AS hours,
      COALESCE(o.invoices, 0) AS invoices, COALESCE(o.sales, 0) - COALESCE(o.refunds, 0) AS net, COALESCE(o.sales, 0) AS sales,
      COALESCE(o."discountCount", 0) AS "discountCount", COALESCE(o.discount, 0) AS discount,
      COALESCE(o."refundCount", 0) AS "refundCount", COALESCE(o.refunds, 0) AS refunds,
      COALESCE(o."voidCount", 0) AS "voidCount", COALESCE(o.voided, 0) AS voided,
      COALESCE(r.removed, 0) AS removed, COALESCE(r."removedValue", 0) AS "removedValue",
      s.diff, COALESCE(s.short, 0) AS short
    FROM "User" u
    LEFT JOIN o ON o."userId" = u.id LEFT JOIN s ON s."userId" = u.id LEFT JOIN r ON r."userId" = u.id
    WHERE u."companyId" = ${f.companyId}::uuid AND (o."userId" IS NOT NULL OR s."userId" IS NOT NULL OR r."userId" IS NOT NULL)
    ORDER BY net DESC LIMIT ${LIMIT}`;
  const columns: Col[] = [
    col('cashierCode', 'الكود', 'text'), col('cashier', 'الكاشير', 'text'), col('shifts', 'الورديات', 'int', true), col('hours', 'ساعات العمل', 'qty', true),
    col('invoices', 'الفواتير', 'int', true), col('net', 'صافي المبيعات', 'money', true), col('avg', 'متوسط الفاتورة', 'money'), col('perHour', 'المبيعات في الساعة', 'money'),
    col('discountCount', 'فواتير بخصم', 'int', true), col('discount', 'الخصم', 'money', true), col('discountPct', 'نسبة الخصم', 'pct'),
    col('refundCount', 'المرتجعات', 'int', true), col('refunds', 'قيمة المرتجع', 'money', true), col('refundPct', 'نسبة المرتجع', 'pct'),
    col('voidCount', 'الإلغاءات', 'int', true), col('voided', 'قيمة الملغي', 'money', true),
    col('removed', 'حذف من سلة غير مدفوعة', 'int', true), col('removedValue', 'قيمة المحذوف', 'money', true),
    col('diff', 'صافي العجز/الزيادة', 'money', true), col('short', 'مجموع العجز', 'money', true),
  ];
  const out = normalize(rows.map((x) => ({
    ...x, hours: Math.round(Number(x.hours ?? 0) * 10) / 10,
    avg: ratio(x.net, x.invoices), perHour: ratio(x.net, x.hours),
    discountPct: ratio(x.discount, Number(x.sales ?? 0) + Number(x.discount ?? 0)), refundPct: ratio(x.refunds, x.sales),
  })), columns);
  const t = totalsOf(out, columns);
  return {
    columns, rows: out, totals: t, truncated: rows.length >= LIMIT, chart: { x: 'cashier', y: 'net', kind: 'bar' },
    kpis: [
      { label: 'صافي المبيعات', value: t.net ?? 0, type: 'money' }, { label: 'الكاشيرية', value: out.length, type: 'int' },
      { label: 'الإلغاءات', value: t.voidCount ?? 0, type: 'int' }, { label: 'مجموع العجز', value: t.short ?? 0, type: 'money' },
    ],
    note: 'الساعات من فتح الوردية لإغلاقها (المفتوحة حتى الآن). نسبة الخصم من المبيعات قبل الخصم، ونسبة المرتجع من المبيعات. «حذف من سلة غير مدفوعة» أصناف أُزيلت قبل الدفع.',
  };
}

/** ملخص ورديات كل فرع: العدد والمفتوح والمتأخر في الإغلاق والعجز والزيادة */
async function branchShifts(c: Ctx): Promise<Result> {
  const f = c.f;
  const rows = await c.prisma.$queryRaw<Record<string, unknown>[]>`
    WITH s AS (
      SELECT s.*, s."closingCash" - s."expectedCash" AS diff, EXTRACT(EPOCH FROM (s."closedAt" - s."openedAt")) / 3600.0 AS hrs
      FROM "Shift" s JOIN "Branch" b ON b.id = s."branchId"
      WHERE b."companyId" = ${f.companyId}::uuid AND s."businessDate" BETWEEN ${day(f.from)} AND ${day(f.to)}
        ${branchCond(f, 's."branchId"')} ${userCond(f, 's."userId"')}
    )
    SELECT b.code AS "branchCode", b.name AS branch, COUNT(*) AS shifts, COUNT(DISTINCT s."userId") AS cashiers,
      COUNT(*) FILTER (WHERE s."closedAt" IS NULL) AS open,
      COUNT(*) FILTER (WHERE s."closedAt" IS NULL AND s."openedAt" < now() - interval '24 hours') AS stale,
      COUNT(*) FILTER (WHERE s.hrs > 14) AS long,
      AVG(s.hrs) AS "avgHours",
      COUNT(*) FILTER (WHERE s.diff < 0) AS "shortCount", COALESCE(SUM(s.diff) FILTER (WHERE s.diff < 0), 0) AS short,
      COUNT(*) FILTER (WHERE s.diff > 0) AS "overCount", COALESCE(SUM(s.diff) FILTER (WHERE s.diff > 0), 0) AS over,
      COALESCE(SUM(s.diff), 0) AS diff, MIN(s.diff) AS "worst"
    FROM s JOIN "Branch" b ON b.id = s."branchId"
    GROUP BY b.id, b.code, b.name
    ORDER BY short ASC, b.code LIMIT ${LIMIT}`;
  const columns: Col[] = [
    col('branchCode', 'رقم المتجر', 'text'), col('branch', 'المتجر', 'text'), col('shifts', 'الورديات', 'int', true), col('cashiers', 'الكاشيرية', 'int'),
    col('open', 'مفتوحة الآن', 'int', true), col('stale', 'مفتوحة أكثر من 24 ساعة', 'int', true), col('long', 'أطول من 14 ساعة', 'int', true),
    col('avgHours', 'متوسط مدة الوردية (ساعة)', 'qty'),
    col('shortCount', 'ورديات بعجز', 'int', true), col('short', 'مجموع العجز', 'money', true),
    col('overCount', 'ورديات بزيادة', 'int', true), col('over', 'مجموع الزيادة', 'money', true),
    col('diff', 'الصافي', 'money', true), col('worst', 'أكبر عجز في وردية', 'money'),
  ];
  const out = normalize(rows.map((x) => ({ ...x, avgHours: x.avgHours == null ? null : Math.round(Number(x.avgHours) * 10) / 10 })), columns);
  const t = totalsOf(out, columns);
  return {
    columns, rows: out, totals: t,
    kpis: [
      { label: 'الورديات', value: t.shifts ?? 0, type: 'int' }, { label: 'مفتوحة أكثر من 24 ساعة', value: t.stale ?? 0, type: 'int' },
      { label: 'مجموع العجز', value: t.short ?? 0, type: 'money' }, { label: 'مجموع الزيادة', value: t.over ?? 0, type: 'money' },
    ],
    note: 'الفروع مرتبة بالأكبر عجزًا أولًا. «مفتوحة أكثر من 24 ساعة» ورديات نُسي إغلاقها فتبقى مبيعاتها خارج إقفال اليوم.',
  };
}

/** كل فاتورة ملغاة وكل صنف حُذف من سلة غير مدفوعة: من ومتى وكم */
async function voidsAndRemovals(c: Ctx): Promise<Result> {
  const f = c.f;
  const rows = await c.prisma.$queryRaw<Record<string, unknown>[]>`
    SELECT * FROM (
      SELECT COALESCE(o."voidedAt", o."createdAt") AS at, 'إلغاء فاتورة' AS kind, b.name AS branch, COALESCE(vu.name, u.name) AS cashier, d.name AS device,
        COALESCE(o."invoiceNumber", o."orderNumber"::text) AS ref, NULL::text AS item, NULL::int AS qty, o.total AS amount, COALESCE(rc.label || COALESCE(' — ' || NULLIF(split_part(o."voidReason", ' — ', 2), ''), ''), o."voidReason") AS reason
      FROM "Order" o JOIN "Branch" b ON b.id = o."branchId" JOIN "User" u ON u.id = o."userId" LEFT JOIN "User" vu ON vu.id = o."voidedById"
      LEFT JOIN "ReasonCode" rc ON rc."companyId" = o."companyId" AND rc.kind = 'ORDER_VOID' AND rc.code = o."voidReasonCode"
      LEFT JOIN "Device" d ON d.id = o."deviceId"
      WHERE o."companyId" = ${f.companyId}::uuid AND o.status = 'VOIDED' AND o."businessDate" BETWEEN ${day(f.from)} AND ${day(f.to)}
        ${branchCond(f, 'o."branchId"')} ${userCond(f, 'o."userId"')}
      UNION ALL
      SELECT cr."removedAt", 'حذف من سلة غير مدفوعة', b.name, u.name, d.name, NULL, cr.name, cr.quantity, cr."unitPrice" * cr.quantity, NULL
      FROM "CartRemoval" cr JOIN "Branch" b ON b.id = cr."branchId" LEFT JOIN "User" u ON u.id = cr."userId" LEFT JOIN "Device" d ON d.id = cr."deviceId"
      WHERE cr."companyId" = ${f.companyId}::uuid AND cr."businessDate" BETWEEN ${day(f.from)} AND ${day(f.to)}
        ${branchCond(f, 'cr."branchId"')} ${userCond(f, 'cr."userId"')}
    ) z ORDER BY at DESC LIMIT ${LIMIT + 1}`;
  const columns: Col[] = [
    col('at', 'الوقت', 'datetime'), col('kind', 'الحركة', 'text'), col('branch', 'المتجر', 'text'), col('cashier', 'الكاشير', 'text'), col('device', 'الجهاز', 'text'),
    col('ref', 'الفاتورة', 'text'), col('item', 'الصنف', 'text'), col('qty', 'الكمية', 'int', true), col('amount', 'القيمة', 'money', true), col('reason', 'السبب', 'text'),
  ];
  const out = normalize(rows.slice(0, LIMIT), columns);
  const voids = out.filter((x) => x.kind === 'إلغاء فاتورة');
  return {
    columns, rows: out, totals: totalsOf(out, columns), truncated: rows.length > LIMIT,
    kpis: [
      { label: 'فواتير ملغاة', value: voids.length, type: 'int' }, { label: 'قيمة الملغي', value: voids.reduce((s, x) => s + Number(x.amount ?? 0), 0), type: 'money' },
      { label: 'أصناف حُذفت قبل الدفع', value: out.length - voids.length, type: 'int' },
    ],
    note: 'المرتجعات بعد الدفع في تقرير «المبيعات المرتجعة». لملخص كل كاشير راجع «أداء الكاشير».',
  };
}

// ═════════════════════ الموردون ═════════════════════

const supplierOnly = (c: Ctx) => Prisma.sql`AND m."supplierId" IS NOT NULL ${c.q.supplierId ? Prisma.sql`AND m."supplierId" = ${c.q.supplierId}::uuid` : Prisma.empty}`;

/** ترتيب الموردين: إجمالي التوريد والمرتجع والصافي وحصة كل مورد */
async function supplierRanking(c: Ctx): Promise<Result> {
  const cols = Prisma.sql`m."supplierId", MAX(m.party) AS supplier,
    COUNT(DISTINCT m."refId") FILTER (WHERE m.rt <> 'PURCHASE_RETURN') AS docs,
    COUNT(DISTINCT m."itemId") AS items, COUNT(DISTINCT m."branchId") AS branches,
    COALESCE(SUM(m.v) FILTER (WHERE m.rt <> 'PURCHASE_RETURN'), 0) AS purchases,
    COALESCE(-SUM(m.v) FILTER (WHERE m.rt = 'PURCHASE_RETURN'), 0) AS returns,
    SUM(m.v) AS net, MIN(m.d) AS first, MAX(m.d) AS last`;
  const raw = await c.prisma.$queryRaw<Record<string, unknown>[]>(purchaseQuery(c.f, cols, Prisma.sql`${supplierOnly(c)} GROUP BY m."supplierId" ORDER BY net DESC LIMIT ${LIMIT}`));
  const total = raw.reduce((s, x) => s + Number(x.net ?? 0), 0);
  let cum = 0;
  const columns: Col[] = [
    col('rank', 'الترتيب', 'int'), col('supplier', 'المورد', 'text'), col('docs', 'المستندات', 'int', true), col('items', 'الأصناف', 'int'), col('branches', 'الفروع', 'int'),
    col('purchases', 'التوريد', 'money', true), col('returns', 'المرتجع', 'money', true), col('net', 'الصافي قبل الضريبة', 'money', true),
    col('share', 'الحصة', 'pct'), col('cumShare', 'الحصة التراكمية', 'pct'), col('returnPct', 'نسبة المرتجع', 'pct'), col('first', 'أول توريد', 'date'), col('last', 'آخر توريد', 'date'),
  ];
  const rows = normalize(raw.map((x, i) => {
    cum += Number(x.net ?? 0);
    return { ...x, rank: i + 1, share: total ? Number(x.net ?? 0) / total : 0, cumShare: total ? cum / total : 0, returnPct: ratio(x.returns, x.purchases) };
  }), columns);
  const top = rows[0];
  return {
    columns, rows, totals: totalsOf(rows, columns), chart: { x: 'supplier', y: 'net', kind: 'bar' },
    kpis: [
      { label: 'صافي التوريد', value: total, type: 'money' }, { label: 'عدد الموردين', value: rows.length, type: 'int' },
      ...(top ? [{ label: `الأعلى: ${String(top.supplier)}`, value: Number(top.net ?? 0), type: 'money' as const }] : []),
      ...(rows.length > 1 ? [{ label: `الأقل: ${String(rows[rows.length - 1].supplier)}`, value: Number(rows[rows.length - 1].net ?? 0), type: 'money' as const }] : []),
    ],
    note: 'من حركات المخزون المرحّلة لفواتير الموردين واستلام أوامر الشراء ومرتجعاتها وفروق أسعارها، قبل الضريبة. التوريد من المستودع ليس موردًا فلا يظهر هنا.',
  };
}

/** حركة الموردين شهريًا أو سنويًا: مورد في كل صف وفترة في كل عمود */
async function supplierTrend(c: Ctx): Promise<Result> {
  const yearly = c.q.groupBy === 'year';
  const per = yearly ? Prisma.sql`to_char(m.d, 'YYYY')` : Prisma.sql`to_char(m.d, 'YYYY-MM')`;
  const cols = Prisma.sql`m."supplierId", MAX(m.party) AS supplier, ${per} AS per, SUM(m.v) AS net`;
  const raw = await c.prisma.$queryRaw<{ supplierId: string; supplier: string; per: string; net: bigint | number }[]>(
    purchaseQuery(c.f, cols, Prisma.sql`${supplierOnly(c)} GROUP BY m."supplierId", 3 LIMIT ${LIMIT * 4}`));
  const pers = [...new Set(raw.map((r) => r.per))].sort();
  const map = new Map<string, Record<string, unknown>>();
  for (const r of raw) {
    const row = map.get(r.supplierId) ?? { supplier: r.supplier, total: 0 };
    row[`p_${r.per}`] = Number(r.net ?? 0);
    row.total = Number(row.total) + Number(r.net ?? 0);
    map.set(r.supplierId, row);
  }
  const rows = [...map.values()].sort((a, b) => Number(b.total) - Number(a.total)).map((r) => {
    const vals = pers.map((p) => Number(r[`p_${p}`] ?? 0));
    const active = vals.filter((v) => v !== 0).length;
    return { ...r, avg: active ? Number(r.total) / active : 0 };
  });
  const columns: Col[] = [
    col('supplier', 'المورد', 'text'), ...pers.map((p) => col(`p_${p}`, p, 'money', true)),
    col('total', 'الإجمالي', 'money', true), col('avg', yearly ? 'متوسط السنة' : 'متوسط الشهر', 'money'),
  ];
  return { columns, rows, totals: totalsOf(rows, columns), note: 'الصافي قبل الضريبة بعد المرتجع. المتوسط على الفترات التي فيها توريد.' };
}

/** أسعار الموردين لكل صنف: أقل وأعلى ومتوسط وآخر سعر، والتغيّر، ومقارنة بأرخص مورد لنفس الصنف */
async function supplierPrices(c: Ctx): Promise<Result> {
  const cols = Prisma.sql`m."itemId", i.name AS item, m."supplierId", MAX(m.party) AS supplier,
    COUNT(DISTINCT m."refId") FILTER (WHERE m.q > 0) AS docs,
    SUM(m.q) / NULLIF(MAX(i."purchaseFactor"), 0) AS qty, ${P_UNIT} AS unit, SUM(m.v) AS value,
    MIN(m.v / NULLIF(m.q, 0)) FILTER (WHERE m.q > 0 AND m.rt <> 'PURCHASE_RETURN') * MAX(i."purchaseFactor") AS "minCost",
    MAX(m.v / NULLIF(m.q, 0)) FILTER (WHERE m.q > 0 AND m.rt <> 'PURCHASE_RETURN') * MAX(i."purchaseFactor") AS "maxCost",
    (ARRAY_AGG(m.v / NULLIF(m.q, 0) ORDER BY m.d ASC, m.id) FILTER (WHERE m.q > 0 AND m.rt <> 'PURCHASE_RETURN'))[1] * MAX(i."purchaseFactor") AS "firstCost",
    (ARRAY_AGG(m.v / NULLIF(m.q, 0) ORDER BY m.d DESC, m.id DESC) FILTER (WHERE m.q > 0 AND m.rt <> 'PURCHASE_RETURN'))[1] * MAX(i."purchaseFactor") AS "lastCost",
    MAX(m.d) AS last`;
  const raw = await c.prisma.$queryRaw<Record<string, unknown>[]>(
    purchaseQuery(c.f, cols, Prisma.sql`${supplierOnly(c)} GROUP BY m."itemId", i.name, m."supplierId" ORDER BY i.name, value DESC LIMIT ${LIMIT}`));
  const rows0: (Record<string, unknown> & { avgCost: number | null })[] = raw.map((x) => {
    const q = Number(x.qty ?? 0);
    return { ...x, qty: Math.round(q * 1000) / 1000, avgCost: q ? Number(x.value ?? 0) / q : null };
  });
  // أرخص متوسط لكل صنف بين موردينه
  const best = new Map<string, number>();
  for (const r of rows0) if (r.avgCost != null && r.avgCost > 0) best.set(String(r.itemId), Math.min(best.get(String(r.itemId)) ?? Infinity, r.avgCost));
  const counts = new Map<string, number>();
  for (const r of rows0) counts.set(String(r.itemId), (counts.get(String(r.itemId)) ?? 0) + 1);
  const columns: Col[] = [
    col('item', 'الصنف', 'text'), col('supplier', 'المورد', 'text'), col('docs', 'مرات التوريد', 'int'), col('qty', 'الكمية', 'qty'), col('unit', 'الوحدة', 'text'),
    col('value', 'القيمة قبل الضريبة', 'money', true), col('avgCost', 'متوسط سعر الوحدة', 'money'), col('minCost', 'أقل سعر', 'money'), col('maxCost', 'أعلى سعر', 'money'),
    col('firstCost', 'أول سعر في الفترة', 'money'), col('lastCost', 'آخر سعر', 'money'), col('change', 'تغيّر السعر', 'pct'),
    col('suppliers', 'موردو الصنف', 'int'), col('vsBest', 'أغلى من أرخص مورد بـ', 'pct'), col('last', 'آخر توريد', 'date'),
  ];
  const rows = normalize(rows0.map((r) => {
    const b = best.get(String(r.itemId));
    const n = counts.get(String(r.itemId)) ?? 1;
    return {
      ...r, change: r.firstCost && r.lastCost ? Number(r.lastCost) / Number(r.firstCost) - 1 : null,
      suppliers: n, vsBest: n > 1 && b && r.avgCost ? r.avgCost / b - 1 : null,
    };
  }), columns);
  return {
    columns, rows, totals: totalsOf(rows, columns), truncated: raw.length >= LIMIT,
    note: 'الأسعار بوحدة الشراء وقبل الضريبة. «آخر سعر» من آخر استلام في الفترة، والمتوسط يشمل فروق سعر الفاتورة عن الاستلام. «أغلى من أرخص مورد» يظهر للأصناف التي لها أكثر من مورد.',
  };
}

/** كشف حساب المورد للفترة: رصيد أول المدة، والفواتير والمرتجعات والدفعات، ورصيد آخر المدة */
async function supplierStatement(c: Ctx): Promise<Result> {
  const f = c.f;
  const sid = c.q.supplierId;
  const bf = (col0: string) => (f.branchIds ? Prisma.sql`AND ${Prisma.raw(col0)} = ANY(${f.branchIds}::uuid[])` : Prisma.empty);
  const from = day(f.from), to = day(f.to);
  const docs = Prisma.sql`
    SELECT pi."supplierId", ((pi.date AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Riyadh')::date AS d, 'فاتورة' AS kind, pi.number, pi."supplierInvoiceNo" AS ref, 0 AS debit, pi.total AS credit
      FROM "PurchaseInvoice" pi WHERE pi."companyId" = ${f.companyId}::uuid AND pi.status = 'POSTED' ${bf('pi."branchId"')} ${sinceSql(f.since, 'pi."branchId"', 'pi.date')}
    UNION ALL
    SELECT pr."supplierId", ((pr.date AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Riyadh')::date, 'مرتجع', pr.number, pr.reason, pr.total, 0
      FROM "PurchaseReturn" pr WHERE pr."companyId" = ${f.companyId}::uuid AND pr.status = 'POSTED' ${bf('pr."branchId"')} ${sinceSql(f.since, 'pr."branchId"', 'pr.date')}
    ${f.branchIds ? Prisma.empty : Prisma.sql`UNION ALL
    SELECT sp."supplierId", ((sp.date AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Riyadh')::date, 'دفعة', sp.number, sp.reference, sp.amount, 0
      FROM "SupplierPayment" sp WHERE sp."companyId" = ${f.companyId}::uuid`}`;
  if (!sid) {
    const rows = await c.prisma.$queryRaw<Record<string, unknown>[]>`
      WITH t AS (${docs})
      SELECT s.name AS supplier,
        COALESCE(SUM(t.credit - t.debit) FILTER (WHERE t.d < ${from}), 0) AS opening,
        COALESCE(SUM(t.credit) FILTER (WHERE t.d BETWEEN ${from} AND ${to} AND t.kind = 'فاتورة'), 0) AS invoices,
        COALESCE(SUM(t.debit) FILTER (WHERE t.d BETWEEN ${from} AND ${to} AND t.kind = 'مرتجع'), 0) AS returns,
        COALESCE(SUM(t.debit) FILTER (WHERE t.d BETWEEN ${from} AND ${to} AND t.kind = 'دفعة'), 0) AS payments,
        COALESCE(SUM(t.credit - t.debit) FILTER (WHERE t.d <= ${to}), 0) AS closing
      FROM "Supplier" s JOIN t ON t."supplierId" = s.id
      WHERE s."companyId" = ${f.companyId}::uuid
      GROUP BY s.id, s.name HAVING COUNT(*) FILTER (WHERE t.d <= ${to}) > 0
      ORDER BY closing DESC`;
    const columns: Col[] = [
      col('supplier', 'المورد', 'text'), col('opening', 'رصيد أول المدة', 'money', true), col('invoices', 'فواتير الفترة', 'money', true),
      col('returns', 'مرتجعات الفترة', 'money', true), col('payments', 'دفعات الفترة', 'money', true), col('closing', 'رصيد آخر المدة', 'money', true),
    ];
    const out = normalize(rows, columns);
    return {
      columns, rows: out, totals: totalsOf(out, columns),
      note: `المبالغ شاملة الضريبة؛ الرصيد الموجب مستحق للمورد. اختر موردًا لعرض كشف حسابه سطرًا بسطر.${f.branchIds ? ' مع تحديد فروع تظهر فواتيرها ومرتجعاتها فقط، فالدفعات على مستوى المنشأة لا تُنسب لفرع.' : ''}`,
    };
  }
  const [open] = await c.prisma.$queryRaw<{ b: bigint | null }[]>`WITH t AS (${docs}) SELECT SUM(credit - debit) AS b FROM t WHERE "supplierId" = ${sid}::uuid AND d < ${from}`;
  const lines = await c.prisma.$queryRaw<Record<string, unknown>[]>`
    WITH t AS (${docs}) SELECT d AS date, kind, number, ref, debit, credit FROM t
    WHERE "supplierId" = ${sid}::uuid AND d BETWEEN ${from} AND ${to} ORDER BY d, kind, number LIMIT ${LIMIT}`;
  let bal = Number(open?.b ?? 0);
  const rows = [
    { date: null, kind: 'رصيد أول المدة', number: null, ref: null, debit: null, credit: null, balance: bal },
    ...lines.map((l) => ({ ...l, balance: (bal += Number(l.credit ?? 0) - Number(l.debit ?? 0)) })),
  ];
  const columns: Col[] = [
    col('date', 'التاريخ', 'date'), col('kind', 'البيان', 'text'), col('number', 'المستند', 'text'), col('ref', 'المرجع', 'text'),
    col('debit', 'مدين (مرتجع/دفعة)', 'money', true), col('credit', 'دائن (فاتورة)', 'money', true), col('balance', 'الرصيد', 'money'),
  ];
  const out = normalize(rows, columns);
  return {
    columns, rows: out, totals: totalsOf(out, columns),
    kpis: [{ label: 'رصيد أول المدة', value: Number(open?.b ?? 0), type: 'money' }, { label: 'رصيد آخر المدة', value: bal, type: 'money' }],
    note: 'المبالغ شاملة الضريبة؛ الرصيد الموجب مستحق للمورد.',
  };
}

// ═════════════════════ الفوترة الإلكترونية ═════════════════════

/** حالة المستندات الإلكترونية لكل فرع (أو جهاز) في الفترة، مع الأجهزة غير المربوطة والشهادات القريبة من الانتهاء */
async function zatcaByBranch(c: Ctx): Promise<Result> {
  const f = c.f;
  const byDevice = c.q.groupBy === 'device';
  const rows = await c.prisma.$queryRaw<Record<string, unknown>[]>`
    WITH z AS (
      SELECT z."branchId", z."deviceId", z.status, z.type, z."issuedAt"
      FROM "ZatcaDocument" z
      WHERE z."companyId" = ${f.companyId}::uuid
        AND ((z."issuedAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Riyadh')::date BETWEEN ${day(f.from)} AND ${day(f.to)}
        ${branchCond(f, 'z."branchId"')}
    ), dv AS (
      SELECT d."branchId", ${byDevice ? Prisma.sql`d.id` : Prisma.sql`NULL::uuid`} AS "deviceId",
        COUNT(*) FILTER (WHERE d."zatcaStatus" <> 'ACTIVE') AS unlinked,
        COUNT(*) FILTER (WHERE d."zatcaStatus" = 'ACTIVE' AND d."zatcaCsidExpires" < now() + interval '30 days') AS expiring
      FROM "Device" d JOIN "Branch" b ON b.id = d."branchId"
      WHERE b."companyId" = ${f.companyId}::uuid AND d.type = 'CASHIER' AND d."apiTokenHash" IS NOT NULL ${branchCond(f, 'd."branchId"')}
      GROUP BY 1, 2
    ), agg AS (
      SELECT z."branchId", ${byDevice ? Prisma.sql`z."deviceId"` : Prisma.sql`NULL::uuid`} AS "deviceId",
        COUNT(*) AS docs, COUNT(*) FILTER (WHERE z.type = 'INVOICE') AS invoices, COUNT(*) FILTER (WHERE z.type = 'CREDIT_NOTE') AS credits,
        COUNT(*) FILTER (WHERE z.status = 'REPORTED') AS reported, COUNT(*) FILTER (WHERE z.status = 'WARNING') AS warning,
        COUNT(*) FILTER (WHERE z.status = 'PENDING') AS pending, COUNT(*) FILTER (WHERE z.status = 'REJECTED') AS rejected,
        COUNT(*) FILTER (WHERE z.status = 'FAILED') AS failed, MIN(z."issuedAt") FILTER (WHERE z.status = 'PENDING') AS "oldestPending"
      FROM z GROUP BY 1, 2
    )
    SELECT b.code AS "branchCode", b.name AS branch, d.name AS device,
      COALESCE(a.docs, 0) AS docs, COALESCE(a.invoices, 0) AS invoices, COALESCE(a.credits, 0) AS credits,
      COALESCE(a.reported, 0) AS reported, COALESCE(a.warning, 0) AS warning, COALESCE(a.pending, 0) AS pending,
      COALESCE(a.rejected, 0) AS rejected, COALESCE(a.failed, 0) AS failed, a."oldestPending",
      COALESCE(dv.unlinked, 0) AS unlinked, COALESCE(dv.expiring, 0) AS expiring
    FROM agg a FULL JOIN dv ON dv."branchId" = a."branchId" AND dv."deviceId" IS NOT DISTINCT FROM a."deviceId"
    JOIN "Branch" b ON b.id = COALESCE(a."branchId", dv."branchId")
    LEFT JOIN "Device" d ON d.id = COALESCE(a."deviceId", dv."deviceId")
    ORDER BY (COALESCE(a.rejected, 0) + COALESCE(a.failed, 0) + COALESCE(dv.unlinked, 0)) DESC, COALESCE(a.pending, 0) DESC, b.code LIMIT ${LIMIT}`;
  const columns: Col[] = [
    col('branchCode', 'رقم المتجر', 'text'), col('branch', 'المتجر', 'text'), ...(byDevice ? [col('device', 'الجهاز', 'text')] : []),
    col('docs', 'المستندات', 'int', true), col('invoices', 'فواتير', 'int', true), col('credits', 'إشعارات دائنة', 'int', true),
    col('reported', 'مقبولة', 'int', true), col('warning', 'مقبولة بتحذير', 'int', true), col('pending', 'بانتظار الإرسال', 'int', true),
    col('rejected', 'مرفوضة', 'int', true), col('failed', 'فشل الإرسال', 'int', true), col('acceptPct', 'نسبة القبول', 'pct'),
    col('oldestPending', 'أقدم معلّق', 'datetime'), col('unlinked', 'أجهزة غير مربوطة', 'int', true), col('expiring', 'شهادات تنتهي خلال 30 يومًا', 'int', true),
  ];
  const out = normalize(rows.map((x) => ({ ...x, acceptPct: ratio(Number(x.reported ?? 0) + Number(x.warning ?? 0), x.docs) })), columns);
  const t = totalsOf(out, columns);
  return {
    columns, rows: out, totals: t,
    kpis: [
      { label: 'المستندات', value: t.docs ?? 0, type: 'int' }, { label: 'بانتظار الإرسال', value: t.pending ?? 0, type: 'int' },
      { label: 'مرفوضة / فشل', value: (t.rejected ?? 0) + (t.failed ?? 0), type: 'int' }, { label: 'أجهزة غير مربوطة', value: t.unlinked ?? 0, type: 'int' },
    ],
    note: 'مستندات أجهزة الكاشير (الفواتير المبسطة وإشعاراتها) بتاريخ إصدارها. الفروع ذات المشكلات أولًا. فواتير التوريد لشركات الامتياز تظهر في صفحة الفوترة الإلكترونية.',
  };
}

/** المستندات المرفوضة والفاشلة والمعلّقة: الرقم والفرع والجهاز وسبب الرفض */
async function zatcaProblems(c: Ctx): Promise<Result> {
  const f = c.f;
  const st = ['REJECTED', 'FAILED', 'PENDING', 'WARNING'].includes(c.q.zatcaStatus ?? '') ? [c.q.zatcaStatus!] : ['REJECTED', 'FAILED'];
  const rows = await c.prisma.$queryRaw<Record<string, unknown>[]>`
    SELECT z."issuedAt", z.number, CASE z.type WHEN 'INVOICE' THEN 'فاتورة' ELSE 'إشعار دائن' END AS type,
      CASE z.status WHEN 'REJECTED' THEN 'مرفوضة' WHEN 'FAILED' THEN 'فشل الإرسال' WHEN 'PENDING' THEN 'بانتظار الإرسال' WHEN 'WARNING' THEN 'مقبولة بتحذير' ELSE z.status::text END AS status,
      b.name AS branch, d.name AS device, z.total, z.attempts,
      COALESCE(z."lastError", (SELECT string_agg(e, ' · ') FROM jsonb_array_elements_text(COALESCE(z.response->'errors', z.response->'warnings', '[]'::jsonb)) e)) AS error
    FROM "ZatcaDocument" z JOIN "Branch" b ON b.id = z."branchId" LEFT JOIN "Device" d ON d.id = z."deviceId"
    WHERE z."companyId" = ${f.companyId}::uuid AND z.status::text = ANY(${st})
      AND ((z."issuedAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Riyadh')::date BETWEEN ${day(f.from)} AND ${day(f.to)}
      ${branchCond(f, 'z."branchId"')}
    ORDER BY z."issuedAt" DESC LIMIT ${LIMIT + 1}`;
  const columns: Col[] = [
    col('issuedAt', 'الإصدار', 'datetime'), col('number', 'الرقم', 'text'), col('type', 'النوع', 'text'), col('status', 'الحالة', 'text'),
    col('branch', 'المتجر', 'text'), col('device', 'الجهاز', 'text'), col('total', 'الإجمالي', 'money', true), col('attempts', 'المحاولات', 'int'), col('error', 'السبب', 'text'),
  ];
  const out = normalize(rows.slice(0, LIMIT), columns);
  return { columns, rows: out, totals: totalsOf(out, columns), truncated: rows.length > LIMIT, note: 'لإعادة إرسال مستند افتح صفحة الفوترة الإلكترونية. الافتراضي: المرفوضة والفاشلة.' };
}

// ═════════════════════ الامتياز ═════════════════════

/** شركات الامتياز ضمن نطاق الفلتر (المنطقة/الملكية/شركة امتياز/فرع) */
const franchiseScope = (f: F, colName: string) => (f.branchIds
  ? Prisma.sql`AND ${Prisma.raw(colName)} IN (SELECT DISTINCT bo."franchiseeId" FROM "BranchOwnership" bo WHERE bo."branchId" = ANY(${f.branchIds}::uuid[]) AND bo."franchiseeId" IS NOT NULL
      UNION SELECT DISTINCT b."franchiseeId" FROM "Branch" b WHERE b.id = ANY(${f.branchIds}::uuid[]) AND b."franchiseeId" IS NOT NULL)`
  : Prisma.empty);

/** كشوف المستحقات الصادرة لفترة: لكل كشف أو مجمّعة لكل شركة امتياز */
async function franchiseIssued(c: Ctx): Promise<Result> {
  const f = c.f;
  const byCo = c.q.groupBy === 'franchisee';
  const rows = await c.prisma.$queryRaw<Record<string, unknown>[]>`
    SELECT fr.code, fr.name AS franchisee, fs.number, fs.period, fs."periodStart", fs."periodEnd", fs."issuedAt", fs."sapInvoiceNo" AS sap,
      fs."netSales", fs.royalty, fs.marketing, fs.vat, fs.total, jsonb_array_length(COALESCE(fs.snapshot->'branches', '[]'::jsonb)) AS branches
    FROM "FranchiseStatement" fs JOIN "Franchisee" fr ON fr.id = fs."franchiseeId"
    WHERE fs."companyId" = ${f.companyId}::uuid AND fs."voidedAt" IS NULL
      AND fs."periodStart" <= ${day(f.to)} AND fs."periodEnd" >= ${day(f.from)}
      ${franchiseScope(f, 'fs."franchiseeId"')}
    ORDER BY fs."periodStart" DESC, fr.code LIMIT ${LIMIT}`;
  if (byCo) {
    const m = new Map<string, Record<string, unknown>>();
    for (const r of rows) {
      const k = String(r.code);
      const x = m.get(k) ?? { code: r.code, franchisee: r.franchisee, statements: 0, netSales: 0, royalty: 0, marketing: 0, vat: 0, total: 0, sapMissing: 0 };
      x.statements = Number(x.statements) + 1;
      for (const key of ['netSales', 'royalty', 'marketing', 'vat', 'total']) x[key] = Number(x[key]) + Number(r[key] ?? 0);
      if (!r.sap) x.sapMissing = Number(x.sapMissing) + 1;
      m.set(k, x);
    }
    const columns: Col[] = [
      col('code', 'الكود', 'text'), col('franchisee', 'شركة الامتياز', 'text'), col('statements', 'الكشوف', 'int', true),
      col('netSales', 'صافي المبيعات', 'money', true), col('royalty', 'رسوم الامتياز', 'money', true), col('marketing', 'الدعاية والإعلان', 'money', true),
      col('vat', 'الضريبة', 'money', true), col('total', 'المستحق', 'money', true), col('sapMissing', 'بلا فاتورة SAP', 'int', true),
    ];
    const out = normalize([...m.values()].sort((a, b) => Number(b.total) - Number(a.total)), columns);
    return { columns, rows: out, totals: totalsOf(out, columns), chart: { x: 'franchisee', y: 'total', kind: 'bar' }, note: 'من الكشوف الصادرة غير الملغاة التي تقع فترتها ضمن المدة المختارة.' };
  }
  const columns: Col[] = [
    col('code', 'الكود', 'text'), col('franchisee', 'شركة الامتياز', 'text'), col('number', 'رقم الكشف', 'text'), col('period', 'الفترة', 'text'),
    col('issuedAt', 'تاريخ الإصدار', 'datetime'), col('branches', 'الفروع', 'int'), col('netSales', 'صافي المبيعات', 'money', true),
    col('royalty', 'رسوم الامتياز', 'money', true), col('marketing', 'الدعاية والإعلان', 'money', true), col('vat', 'الضريبة', 'money', true),
    col('total', 'المستحق', 'money', true), col('sap', 'فاتورة SAP', 'text'),
  ];
  const out = normalize(rows, columns);
  return { columns, rows: out, totals: totalsOf(out, columns), note: 'الكشوف الصادرة غير الملغاة التي تقع فترتها ضمن المدة المختارة. الفترات غير الصادرة تظهر في صفحة مستحقات الامتياز.' };
}

/** مبيعات فروع الامتياز لأي مدة مع رسوم الامتياز التقديرية بنسبة كل شركة */
async function franchiseSalesRoyalty(c: Ctx): Promise<Result> {
  const g = c.q.groupBy ?? '';
  const dims = g === 'branch' ? ['tenant', 'branchCode', 'branch'] : g === 'month' ? ['tenant', 'date'] : ['tenant'];
  const r = await agg(c, { fact: 'order', dims, measures: ['invoices', 'net'] });
  const frs = await c.prisma.franchisee.findMany({ where: { companyId: c.f.companyId }, select: { code: true, name: true, royaltyBp: true, marketingBp: true } });
  const byName = new Map(frs.map((x) => [x.name, x]));
  let rows = r.rows.filter((x) => byName.has(String(x.tenant)));
  if (g === 'month') {
    const m = new Map<string, Record<string, unknown>>();
    for (const x of rows) {
      const month = String(x.date).slice(0, 7);
      const k = `${x.tenant}|${month}`;
      const y = m.get(k) ?? { tenant: x.tenant, month, invoices: 0, net: 0 };
      y.invoices = Number(y.invoices) + Number(x.invoices ?? 0);
      y.net = Number(y.net) + Number(x.net ?? 0);
      m.set(k, y);
    }
    rows = [...m.values()].sort((a, b) => String(a.tenant).localeCompare(String(b.tenant), 'ar') || String(a.month).localeCompare(String(b.month)));
  }
  const columns: Col[] = [
    col('code', 'الكود', 'text'), col('tenant', 'شركة الامتياز', 'text'),
    ...(g === 'branch' ? [col('branchCode', 'رقم المتجر', 'text'), col('branch', 'المتجر', 'text')] : g === 'month' ? [col('month', 'الشهر', 'text')] : []),
    col('invoices', 'الفواتير', 'int', true), col('net', 'صافي المبيعات قبل الضريبة', 'money', true),
    col('royaltyPct', 'نسبة رسوم الامتياز', 'pct'), col('royalty', 'رسوم الامتياز التقديرية', 'money', true), col('marketingPct', 'نسبة الدعاية', 'pct'),
    col('marketingMax', 'الدعاية إن بلغ الحد', 'money', true),
  ];
  const out = normalize(rows.map((x) => {
    const fr = byName.get(String(x.tenant))!;
    const net = Math.max(Number(x.net ?? 0), 0);
    return {
      ...x, code: fr.code, royaltyPct: fr.royaltyBp / 10000, royalty: Math.round((net * fr.royaltyBp) / 10000),
      marketingPct: fr.marketingBp / 10000, marketingMax: Math.round((net * fr.marketingBp) / 10000),
    };
  }), columns);
  const t = totalsOf(out, columns);
  return {
    columns, rows: out, totals: t, chart: g ? undefined : { x: 'tenant', y: 'net', kind: 'bar' },
    kpis: [{ label: 'صافي مبيعات فروع الامتياز', value: t.net ?? 0, type: 'money' }, { label: 'رسوم الامتياز التقديرية', value: t.royalty ?? 0, type: 'money' }],
    note: 'لأي مدة تختارها، بنسب شركة الامتياز الحالية. رسوم الامتياز تقديرية؛ والدعاية تُستحق فقط للفرع الذي بلغ حد فترة الكشف (شهر أو ربع)، فالعمود الأخير حدّها الأعلى. المستحق المعتمد في الكشوف الصادرة.',
  };
}

export const EXTRA_REPORTS: ReportDef[] = [
  {
    id: '50', group: G.cashier, title: 'أداء الكاشير',
    desc: 'لكل كاشير: الورديات والساعات، والمبيعات ومتوسط الفاتورة والمبيعات في الساعة، والخصم والمرتجع والإلغاء والحذف من السلة ونسبها، والعجز.',
    filters: [...SCOPE, 'cashier'], run: cashierPerformance,
  },
  {
    id: '51', group: G.cashier, title: 'ملخص ورديات الفروع',
    desc: 'لكل فرع: عدد الورديات والكاشيرية، والمفتوح منها وما نُسي إغلاقه، ومتوسط المدة، وعدد ومجموع العجز والزيادة.',
    filters: [...SCOPE, 'cashier'], run: branchShifts,
  },
  {
    id: '52', group: G.cashier, title: 'الإلغاءات والحذف من السلة',
    desc: 'كل فاتورة ملغاة بسببها، وكل صنف حُذف من سلة قبل الدفع: الوقت والفرع والكاشير والجهاز والقيمة.',
    filters: [...SCOPE, 'cashier'], run: voidsAndRemovals,
  },
  {
    id: '53', group: G.suppliers, perm: ['inventory.suppliers', 'inventory.payments', 'inventory.reports', 'inventory.purchases'],  title: 'ترتيب الموردين',
    desc: 'كل مورد: التوريد والمرتجع والصافي وعدد المستندات والأصناف والفروع، وحصته من الإجمالي والحصة التراكمية؛ الأعلى والأقل.',
    filters: [...SCOPE, 'supplier'], run: supplierRanking,
  },
  {
    id: '54', group: G.suppliers, perm: ['inventory.suppliers', 'inventory.payments', 'inventory.reports', 'inventory.purchases'],  title: 'توريدات الموردين شهريًا وسنويًا',
    desc: 'صافي توريد كل مورد في كل شهر (أو سنة) في أعمدة، مع الإجمالي والمتوسط.',
    filters: [...SCOPE, 'supplier', 'groupBy'],
    groupBy: [{ key: 'month', label: 'شهريًا' }, { key: 'year', label: 'سنويًا' }],
    run: supplierTrend,
  },
  {
    id: '55', group: G.suppliers, perm: ['inventory.suppliers', 'inventory.payments', 'inventory.reports', 'inventory.purchases'],  title: 'أسعار الموردين للأصناف',
    desc: 'لكل صنف ومورد: الكمية والقيمة ومتوسط وأقل وأعلى وآخر سعر، وتغيّر السعر خلال الفترة، ومقارنة بأرخص مورد لنفس الصنف.',
    filters: [...SCOPE, 'supplier', 'product'], run: supplierPrices,
  },
  {
    id: '56', group: G.suppliers, perm: ['inventory.suppliers', 'inventory.payments'],  title: 'كشف حساب المورد',
    desc: 'بلا مورد: رصيد كل مورد أول المدة وفواتيره ومرتجعاته ودفعاته ورصيده آخرها. مع اختيار مورد: كشف حسابه سطرًا بسطر برصيد جارٍ.',
    filters: [...SCOPE, 'supplier'], run: supplierStatement,
  },
  {
    id: '58', group: G.zatca, perm: ['zatca.view', 'zatca.manage'],  title: 'حالة الفوترة الإلكترونية حسب الفرع',
    desc: 'لكل فرع (أو جهاز): المستندات المقبولة والمعلّقة والمرفوضة ونسبة القبول وأقدم معلّق، والأجهزة غير المربوطة والشهادات القريبة من الانتهاء.',
    filters: [...SCOPE, 'groupBy'],
    groupBy: [{ key: '', label: 'حسب الفرع' }, { key: 'device', label: 'حسب الجهاز' }],
    run: zatcaByBranch,
  },
  {
    id: '59', group: G.zatca, perm: ['zatca.view', 'zatca.manage'],  title: 'المستندات المرفوضة والمعلّقة',
    desc: 'كل مستند مرفوض أو فشل إرساله (أو معلّق أو بتحذير): الرقم والفرع والجهاز والمحاولات وسبب الهيئة.',
    filters: [...SCOPE, 'zatcaStatus'], run: zatcaProblems,
  },
  {
    id: '60', group: G.franchise, perm: ['franchise.fees'],  title: 'كشوف مستحقات الامتياز الصادرة',
    desc: 'الكشوف الصادرة لأي مدة (مثل سنة): صافي المبيعات ورسوم الامتياز والدعاية والضريبة والمستحق ورقم SAP، لكل كشف أو مجمّعة لكل شركة.',
    filters: [...SCOPE, 'groupBy'],
    groupBy: [{ key: '', label: 'كل كشف' }, { key: 'franchisee', label: 'مجمّعة لكل شركة امتياز' }],
    run: franchiseIssued,
  },
  {
    id: '61', group: G.franchise, perm: ['franchise.fees'],  title: 'مبيعات فروع الامتياز ورسومها التقديرية',
    desc: 'صافي مبيعات فروع كل شركة امتياز لأي مدة، مع رسوم الامتياز التقديرية بنسبتها، حسب الشركة أو الفرع أو الشهر.',
    filters: [...SCOPE, 'groupBy'],
    groupBy: [{ key: '', label: 'حسب شركة الامتياز' }, { key: 'branch', label: 'حسب الفرع' }, { key: 'month', label: 'حسب الشهر' }],
    run: franchiseSalesRoyalty,
  },
];
REPORTS.push(...EXTRA_REPORTS);

// ═════════════════════ المرفوض والناقص عند الاستلام ═════════════════════

/**
 * كل سطر استُلم بأقل (أو بغير) الكمية: من المستودع (طلبات التوريد) ومن المورد (أوامر الشراء)،
 * بسببه من قائمة الأسباب في الإعدادات. القيمة: نصيب الكمية الناقصة من قيمة السطر (تكلفة المصروف، أو سعر الامتياز، أو سعر الأمر).
 */
function receiptGapQuery(c: Ctx) {
  const f = c.f;
  const parts: Prisma.Sql[] = [Prisma.sql`g.d BETWEEN ${day(f.from)} AND ${day(f.to)}`];
  if (f.branchIds) parts.push(Prisma.sql`g."branchId" = ANY(${f.branchIds}::uuid[])`);
  const since = sinceCond(f.since, 'g."branchId"', 'g.d');
  if (since) parts.push(since);
  if (c.q.reasonCode) parts.push(Prisma.sql`g.code = ${c.q.reasonCode}`);
  if (c.q.supplierId) parts.push(Prisma.sql`g."supplierId" = ${c.q.supplierId}::uuid`);
  if (f.product) parts.push(Prisma.sql`(i.name ILIKE ${`%${f.product}%`} OR i.sku ILIKE ${`%${f.product}%`})`);
  return Prisma.sql`
    WITH g AS (
      SELECT r."branchId", l."itemId", ((r."receivedAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Riyadh')::date AS d, r."receivedAt" AS at,
        'من المستودع' AS src, r.number AS doc, 'المستودع: ' || sb.name AS party, NULL::uuid AS "supplierId",
        l."issuedQty" AS expected, l."receivedQty" AS received, l."issuedQty" - l."receivedQty" AS short,
        ROUND((l."issuedQty" - l."receivedQty") / NULLIF(l."issuedQty", 0) * CASE WHEN r."franchiseeId" IS NOT NULL THEN l."lineAmount" ELSE l."issuedValue" END) AS value,
        COALESCE(l."shortReasonCode", 'OTHER') AS code, l."shortReason" AS note
      FROM "SupplyRequestLine" l JOIN "SupplyRequest" r ON r.id = l."requestId" JOIN "Branch" sb ON sb.id = r."sourceId"
      WHERE r."companyId" = ${f.companyId}::uuid AND r."receivedAt" IS NOT NULL AND l."receivedQty" < l."issuedQty"
      UNION ALL
      SELECT l."branchId", l."itemId", ((l."receivedAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Riyadh')::date, l."receivedAt",
        'من المورّد', po.number, s.name, po."supplierId",
        l.quantity, l."receivedQty", l.quantity - l."receivedQty",
        ROUND((l.quantity - l."receivedQty") * l."unitPrice"),
        COALESCE(l."shortReasonCode", 'OTHER'), l."shortReason"
      FROM "PurchaseOrderLine" l JOIN "PurchaseOrder" po ON po.id = l."orderId" JOIN "Supplier" s ON s.id = po."supplierId"
      WHERE po."companyId" = ${f.companyId}::uuid AND l."receivedAt" IS NOT NULL AND l."receivedQty" IS NOT NULL AND l."receivedQty" <> l.quantity
    )
    SELECT g.*, b.name AS branch, b.code AS "branchCode", i.name AS item, COALESCE(NULLIF(i."purchaseUnit", ''), i."baseUnit") AS unit,
      COALESCE(NULLIF(i."purchaseFactor", 0), 1) AS factor, COALESCE(rc.label, g.note, 'بدون سبب') AS reason
    FROM g JOIN "Branch" b ON b.id = g."branchId" JOIN "InventoryItem" i ON i.id = g."itemId"
    LEFT JOIN "ReasonCode" rc ON rc."companyId" = ${f.companyId}::uuid AND rc.kind = 'RECEIPT_SHORT' AND rc.code = g.code
    WHERE ${Prisma.join(parts, ' AND ')}`;
}

async function receiptGaps(c: Ctx): Promise<Result> {
  const g = c.q.groupBy || 'reason';
  const raw = await c.prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`${receiptGapQuery(c)} ORDER BY g.at DESC LIMIT ${LIMIT * 4}`);
  // الكميات بوحدة الشراء إن وُجدت؛ الزيادة (وصل أكثر من المطلوب من المورد) تظهر بالسالب
  type GapRow = Record<string, unknown> & { short: number; value: number; doc?: unknown };
  const rows0: GapRow[] = raw.map((x) => {
    const fct = Number(x.factor ?? 1) || 1;
    return {
      ...x, expected: Number(x.expected ?? 0) / fct, received: Number(x.received ?? 0) / fct, short: Number(x.short ?? 0) / fct,
      value: Number(x.value ?? 0), month: String(x.d instanceof Date ? x.d.toISOString() : x.d).slice(0, 7),
    };
  });
  if (g === 'detail') {
    const columns: Col[] = [
      col('d', 'التاريخ', 'date'), col('src', 'المصدر', 'text'), col('doc', 'المستند', 'text'), col('party', 'المورد / المستودع', 'text'),
      col('branch', 'الفرع', 'text'), col('item', 'الصنف', 'text'), col('unit', 'الوحدة', 'text'), col('expected', 'المطلوب/المصروف', 'qty'),
      col('received', 'المستلم', 'qty'), col('short', 'الناقص/المرفوض', 'qty', true), col('value', 'القيمة', 'money', true),
      col('reason', 'السبب', 'text'), col('note', 'ملاحظة المستلم', 'text'),
    ];
    const out = normalize(rows0.slice(0, LIMIT), columns);
    return { columns, rows: out, totals: totalsOf(out, columns), truncated: rows0.length > LIMIT };
  }
  const keyCols: Record<string, Col[]> = {
    reason: [col('reason', 'السبب', 'text')],
    party: [col('party', 'المورد / المستودع', 'text')],
    item: [col('item', 'الصنف', 'text'), col('unit', 'الوحدة', 'text')],
    branch: [col('branchCode', 'رقم المتجر', 'text'), col('branch', 'الفرع', 'text')],
    month: [col('month', 'الشهر', 'text')],
    'party,reason': [col('party', 'المورد / المستودع', 'text'), col('reason', 'السبب', 'text')],
    'item,reason': [col('item', 'الصنف', 'text'), col('unit', 'الوحدة', 'text'), col('reason', 'السبب', 'text')],
  };
  const kc = keyCols[g] ?? keyCols.reason;
  const m = new Map<string, Record<string, unknown>>();
  for (const r of rows0) {
    const k = kc.map((x) => String((r as Record<string, unknown>)[x.key] ?? '')).join('|');
    const y = m.get(k) ?? { ...Object.fromEntries(kc.map((x) => [x.key, (r as Record<string, unknown>)[x.key]])), lines: 0, docs: new Set<string>(), short: 0, value: 0 };
    y.lines = Number(y.lines) + 1;
    (y.docs as Set<string>).add(String(r.doc));
    y.short = Number(y.short) + r.short;
    y.value = Number(y.value) + r.value;
    m.set(k, y);
  }
  const total = rows0.reduce((s, r) => s + r.value, 0);
  const columns: Col[] = [
    ...kc, col('lines', 'أسطر', 'int', true), col('docs', 'مستندات', 'int', true),
    ...(kc.some((x) => x.key === 'item') ? [col('short', 'الكمية الناقصة/المرفوضة', 'qty', true)] : []),
    col('value', 'القيمة', 'money', true), col('share', 'الحصة من القيمة', 'pct'),
  ];
  const out = normalize([...m.values()].map((y): Record<string, unknown> => ({ ...y, docs: (y.docs as Set<string>).size, share: total ? Number(y.value) / total : 0 }))
    .sort((a, b) => Number(b.value) - Number(a.value)), columns);
  return {
    columns, rows: out, totals: totalsOf(out, columns), truncated: raw.length >= LIMIT * 4,
    chart: kc.length === 1 ? { x: kc[0].key, y: 'value', kind: g === 'month' ? 'line' : 'bar' } : undefined,
    kpis: [
      { label: 'قيمة الناقص والمرفوض', value: total, type: 'money' }, { label: 'أسطر', value: rows0.length, type: 'int' },
      { label: 'مستندات', value: new Set(rows0.map((r) => String(r.doc))).size, type: 'int' },
    ],
    note: 'من استلام طلبات التوريد (من المستودع) وأوامر الشراء (من المورد) بتاريخ الاستلام. الأسباب من «التوريد للفروع ← أسباب النقص والرفض»؛ السجلات قبل القائمة تظهر بنصها. وصول كمية أكثر من المطلوب من المورد يظهر بالسالب.',
  };
}

EXTRA_REPORTS.push({
  id: '57', group: G.purchases, title: 'المرفوض والناقص عند الاستلام',
  desc: 'ما وصل أقل من المصروف أو المطلوب أو رُفض عند الاستلام، بسببه: الكمية والقيمة حسب السبب أو المورد أو الصنف أو الفرع أو الشهر، أو كل سطر.',
  filters: [...SCOPE, 'reason', 'supplier', 'product', 'groupBy'],
  groupBy: [
    { key: 'reason', label: 'حسب السبب' }, { key: 'party', label: 'حسب المورد / المستودع' }, { key: 'item', label: 'حسب الصنف' },
    { key: 'branch', label: 'حسب الفرع' }, { key: 'month', label: 'حسب الشهر' }, { key: 'party,reason', label: 'المورد والسبب' },
    { key: 'item,reason', label: 'الصنف والسبب' }, { key: 'detail', label: 'كل سطر' },
  ],
  run: receiptGaps,
});
REPORTS.push(EXTRA_REPORTS[EXTRA_REPORTS.length - 1]);

// ═════════════════════ الإلغاءات والمرتجعات حسب السبب ═════════════════════

/** كل فاتورة ملغاة أو مرتجعة بسببها من قوائم الأسباب (القديمة بنصها)، مجمّعة بالسبب ثم الكاشير أو الفرع اختياريًا */
async function voidReturnReasons(c: Ctx): Promise<Result> {
  const f = c.f;
  const g = c.q.groupBy ?? '';
  const kind = c.q.kind === 'VOID' ? Prisma.sql`AND o.status = 'VOIDED'` : c.q.kind === 'RETURN' ? Prisma.sql`AND o.status = 'REFUNDED'` : Prisma.empty;
  const dim = g === 'cashier' ? Prisma.sql`COALESCE(vu.name, u.name)` : g === 'branch' ? Prisma.sql`b.name` : Prisma.sql`NULL::text`;
  const rows = await c.prisma.$queryRaw<Record<string, unknown>[]>`
    SELECT CASE o.status WHEN 'VOIDED' THEN 'إلغاء فاتورة' ELSE 'مرتجع' END AS kind,
      COALESCE(rc.label, NULLIF(split_part(o."voidReason", ' — ', 1), ''), 'بدون سبب') AS reason,
      ${dim} AS dim, COUNT(*) AS docs, SUM(o.total) AS amount
    FROM "Order" o JOIN "Branch" b ON b.id = o."branchId" JOIN "User" u ON u.id = o."userId" LEFT JOIN "User" vu ON vu.id = o."voidedById"
    LEFT JOIN "ReasonCode" rc ON rc."companyId" = o."companyId" AND rc.code = o."voidReasonCode"
      AND rc.kind = CASE o.status WHEN 'VOIDED' THEN 'ORDER_VOID' ELSE 'ORDER_RETURN' END
    WHERE o."companyId" = ${f.companyId}::uuid AND o.status IN ('VOIDED', 'REFUNDED') ${kind}
      AND o."businessDate" BETWEEN ${day(f.from)} AND ${day(f.to)}
      ${branchCond(f, 'o."branchId"')} ${userCond(f, 'o."userId"')}
    GROUP BY 1, 2, 3 ORDER BY 1, amount DESC LIMIT ${LIMIT}`;
  const byKind = new Map<string, number>();
  for (const r of rows) byKind.set(String(r.kind), (byKind.get(String(r.kind)) ?? 0) + Number(r.amount ?? 0));
  const columns: Col[] = [
    col('kind', 'النوع', 'text'), col('reason', 'السبب', 'text'),
    ...(g === 'cashier' ? [col('dim', 'الكاشير / الموافِق', 'text')] : g === 'branch' ? [col('dim', 'الفرع', 'text')] : []),
    col('docs', 'العدد', 'int', true), col('amount', 'القيمة شاملة الضريبة', 'money', true), col('share', 'الحصة من النوع', 'pct'),
  ];
  const out = normalize(rows.map((r) => ({ ...r, share: ratio(r.amount, byKind.get(String(r.kind))) })), columns);
  const sum = (k: string) => rows.filter((r) => r.kind === k);
  return {
    columns, rows: out, totals: totalsOf(out, columns),
    chart: g ? undefined : { x: 'reason', y: 'amount', kind: 'bar' },
    kpis: [
      { label: 'فواتير ملغاة', value: sum('إلغاء فاتورة').reduce((s, r) => s + Number(r.docs ?? 0), 0), type: 'int' },
      { label: 'قيمة الملغي', value: byKind.get('إلغاء فاتورة') ?? 0, type: 'money' },
      { label: 'مرتجعات', value: sum('مرتجع').reduce((s, r) => s + Number(r.docs ?? 0), 0), type: 'int' },
      { label: 'قيمة المرتجع', value: byKind.get('مرتجع') ?? 0, type: 'money' },
    ],
    note: 'الأسباب من «الإعدادات ← أسباب الإلغاء والمرتجع». ما سُجّل قبل القوائم يُجمع بنصه. «الكاشير / الموافِق» هو من وافق على الإلغاء أو المرتجع.',
  };
}

EXTRA_REPORTS.push({
  id: '62', group: G.cashier, title: 'الإلغاءات والمرتجعات حسب السبب',
  desc: 'عدد وقيمة الفواتير الملغاة والمرتجعة لكل سبب، وحصة كل سبب، مع تفصيل اختياري حسب الكاشير الموافِق أو الفرع.',
  filters: [...SCOPE, 'cashier', 'voidKind', 'groupBy'],
  groupBy: [{ key: '', label: 'حسب السبب' }, { key: 'cashier', label: 'السبب والكاشير الموافِق' }, { key: 'branch', label: 'السبب والفرع' }],
  run: voidReturnReasons,
});
REPORTS.push(EXTRA_REPORTS[EXTRA_REPORTS.length - 1]);

// ═════════════════════ الأسطول والتوزيع ═════════════════════

/** الرحلات المرئية: الامتياز رحلاته فقط، والمحصور رحلات مستودعاته ورحلات المنشأة لفروعه */
function tripScope(f: F) {
  if (f.viewerFranchiseeId) return Prisma.sql`AND t."franchiseeId" = ${f.viewerFranchiseeId}::uuid`;
  if (!f.branchIds) return Prisma.empty;
  return Prisma.sql`AND (t."sourceId" = ANY(${f.branchIds}::uuid[]) OR (t."franchiseeId" IS NULL AND EXISTS (
    SELECT 1 FROM "TripStop" x WHERE x."tripId" = t.id AND x."branchId" = ANY(${f.branchIds}::uuid[]))))`;
}

/** أسماء المركبات والسائقين قد تتكرر بين المنشأة وشركات الامتياز: يُميَّز المالك لغير مستخدم الامتياز */
const ownerTag = (f: F) => (f.viewerFranchiseeId ? Prisma.sql`''` : Prisma.sql`COALESCE(' · ' || fr.name, '')`);
const TRIP_DIM: Record<string, { sql: (f: F) => Prisma.Sql; label: string }> = {
  vehicle: { sql: (f) => Prisma.sql`COALESCE(v.name || COALESCE(' (' || v.plate || ')', '') || ${ownerTag(f)}, 'بلا سيارة مسجّلة')`, label: 'السيارة' },
  driver: { sql: (f) => Prisma.sql`COALESCE(d.name, t."driverName", 'بلا سائق') || ${ownerTag(f)}`, label: 'السائق' },
  source: { sql: () => Prisma.sql`b.name`, label: 'المستودع' },
  owner: { sql: () => Prisma.sql`COALESCE(fr.name, 'المنشأة')`, label: 'المالك' },
  month: { sql: () => Prisma.sql`to_char(t.date, 'YYYY-MM')`, label: 'الشهر' },
  trip: { sql: () => Prisma.sql`t.number || ' · ' || to_char(t.date, 'YYYY-MM-DD')`, label: 'الرحلة' },
};

/** أداء الرحلات وتكاليفها: التسليم والتعذّر والالتزام بالموعد والمسافة والوقود والحمولة */
async function tripPerformance(c: Ctx): Promise<Result> {
  const f = c.f;
  const g = TRIP_DIM[c.q.groupBy ?? ''] ?? TRIP_DIM.vehicle;
  const rows = await c.prisma.$queryRaw<Record<string, unknown>[]>`
    WITH s AS (
      SELECT "tripId", COUNT(*) AS stops, COUNT(*) FILTER (WHERE status = 'DELIVERED') AS delivered,
        COUNT(*) FILTER (WHERE status = 'FAILED') AS failed
      FROM "TripStop" GROUP BY 1
    )
    SELECT ${g.sql(f)} AS dim, COUNT(*) AS trips, SUM(s.stops) AS stops, SUM(s.delivered) AS delivered, SUM(s.failed) AS failed,
      COUNT(*) FILTER (WHERE t."plannedAt" IS NOT NULL) AS planned,
      COUNT(*) FILTER (WHERE t."plannedAt" IS NOT NULL AND t."departedAt" <= t."plannedAt" + interval '15 minutes') AS ontime,
      AVG(EXTRACT(EPOCH FROM (t."completedAt" - t."departedAt")) / 3600) FILTER (WHERE t."completedAt" IS NOT NULL) AS hours,
      SUM(GREATEST(t."endOdometer" - t."startOdometer", 0)) AS km,
      SUM(t."fuelCost") AS fuel, SUM(t."otherCost") AS other,
      SUM(t."loadKg") AS load, SUM(v."capacityKg") FILTER (WHERE t."loadKg" IS NOT NULL) AS cap
    FROM "Trip" t JOIN s ON s."tripId" = t.id JOIN "Branch" b ON b.id = t."sourceId"
    LEFT JOIN "Vehicle" v ON v.id = t."vehicleId" LEFT JOIN "Driver" d ON d.id = t."driverId" LEFT JOIN "Franchisee" fr ON fr.id = t."franchiseeId"
    WHERE t."companyId" = ${f.companyId}::uuid AND t.status IN ('DEPARTED', 'COMPLETED')
      AND t.date BETWEEN ${day(f.from)} AND ${day(f.to)} ${tripScope(f)}
    GROUP BY 1 ORDER BY trips DESC, 1 LIMIT ${LIMIT}`;
  const columns: Col[] = [
    col('dim', g.label, 'text'), col('trips', 'الرحلات', 'int', true), col('stops', 'المحطات', 'int', true),
    col('delivered', 'سُلّمت', 'int', true), col('failed', 'تعذّرت', 'int', true), col('success', 'نسبة التسليم', 'pct'),
    col('ontimeRate', 'الخروج في الموعد', 'pct'), col('hours', 'متوسط مدة الرحلة (ساعة)', 'qty'),
    col('km', 'المسافة (كم)', 'int', true), col('fuel', 'الوقود', 'money', true), col('other', 'مصاريف أخرى', 'money', true),
    col('cost', 'إجمالي التكلفة', 'money', true), col('perStop', 'التكلفة لكل محطة', 'money'), col('perKm', 'التكلفة لكل كم', 'money'),
    col('load', 'الحمولة (كجم)', 'int', true), col('util', 'إشغال السعة', 'pct'),
  ];
  const out = normalize(rows.map((r) => {
    const cost = Number(r.fuel ?? 0) + Number(r.other ?? 0);
    return {
      ...r, success: ratio(r.delivered, r.stops), ontimeRate: ratio(r.ontime, r.planned), cost,
      perStop: Number(r.delivered) ? Math.round(cost / Number(r.delivered)) : null, perKm: Number(r.km) ? Math.round(cost / Number(r.km)) : null,
      util: ratio(r.load, r.cap), hours: r.hours == null ? null : Number(r.hours).toFixed(1),
    };
  }), columns);
  const sum = (k: string) => rows.reduce((t, r) => t + Number(r[k] ?? 0), 0);
  return {
    columns, rows: out, totals: totalsOf(out, columns),
    chart: { x: 'dim', y: 'trips', kind: 'bar' },
    kpis: [
      { label: 'رحلات', value: sum('trips'), type: 'int' },
      { label: 'محطات سُلّمت', value: sum('delivered'), type: 'int' },
      { label: 'محطات تعذّرت', value: sum('failed'), type: 'int' },
      { label: 'تكلفة التشغيل', value: sum('fuel') + sum('other'), type: 'money' },
    ],
    note: 'الرحلات التي خرجت. «الخروج في الموعد»: خرجت خلال 15 دقيقة من الموعد المخطط (للرحلات التي لها موعد). المسافة من عدّاد الخروج والعودة، والحمولة تقديرية من وزن الأصناف، والإشغال مقابل سعة السيارة المسجّلة.',
  };
}

/** المحطات المتعذّرة حسب السبب: ما أُعيدت جدولته وما أُرجع للمستودع */
async function failedStops(c: Ctx): Promise<Result> {
  const f = c.f;
  const g = c.q.groupBy ?? '';
  const dim = g === 'branch' ? Prisma.sql`fb.name` : g === 'driver' || g === 'vehicle' ? TRIP_DIM[g].sql(f) : Prisma.sql`NULL::text`;
  const rows = await c.prisma.$queryRaw<Record<string, unknown>[]>`
    SELECT COALESCE(NULLIF(st."failReason", ''), 'بدون سبب') AS reason, ${dim} AS dim, COUNT(*) AS stops,
      COUNT(*) FILTER (WHERE st."returnedAt" IS NOT NULL) AS returned,
      COUNT(*) FILTER (WHERE st."returnedAt" IS NULL AND EXISTS (
        SELECT 1 FROM "TripStop" n WHERE n."requestId" = st."requestId" AND n.id <> st.id AND n.status = 'DELIVERED')) AS redelivered
    FROM "TripStop" st JOIN "Trip" t ON t.id = st."tripId" JOIN "Branch" fb ON fb.id = st."branchId"
    LEFT JOIN "Vehicle" v ON v.id = t."vehicleId" LEFT JOIN "Driver" d ON d.id = t."driverId" LEFT JOIN "Franchisee" fr ON fr.id = t."franchiseeId"
    WHERE t."companyId" = ${f.companyId}::uuid AND st.status = 'FAILED'
      AND t.date BETWEEN ${day(f.from)} AND ${day(f.to)} ${tripScope(f)}
    GROUP BY 1, 2 ORDER BY stops DESC LIMIT ${LIMIT}`;
  const columns: Col[] = [
    col('reason', 'السبب', 'text'),
    ...(g ? [col('dim', g === 'branch' ? 'الفرع' : g === 'driver' ? 'السائق' : 'السيارة', 'text')] : []),
    col('stops', 'محطات تعذّرت', 'int', true), col('redelivered', 'سُلّمت في رحلة لاحقة', 'int', true), col('returned', 'أُرجعت للمستودع', 'int', true),
  ];
  const out = normalize(rows, columns);
  return {
    columns, rows: out, totals: totalsOf(out, columns),
    chart: g ? undefined : { x: 'reason', y: 'stops', kind: 'bar' },
    note: 'السبب كما سجّله السائق أو عند إنهاء الرحلة. ما لم يُسلَّم بعد ولم يُرجع ما زال بانتظار رحلة.',
  };
}

EXTRA_REPORTS.push({
  id: '63', group: G.fleet, title: 'أداء الرحلات وتكاليفها',
  desc: 'لكل سيارة أو سائق أو مستودع أو شهر: الرحلات والمحطات ونسبة التسليم، الخروج في الموعد، المسافة والوقود والتكلفة لكل محطة وكم، والحمولة مقابل السعة.',
  filters: [...SCOPE, 'groupBy'],
  groupBy: [
    { key: 'vehicle', label: 'حسب السيارة' }, { key: 'driver', label: 'حسب السائق' }, { key: 'source', label: 'حسب المستودع' },
    { key: 'owner', label: 'حسب المالك (المنشأة / الامتياز)' }, { key: 'month', label: 'حسب الشهر' }, { key: 'trip', label: 'كل رحلة' },
  ],
  run: tripPerformance,
});
REPORTS.push(EXTRA_REPORTS[EXTRA_REPORTS.length - 1]);

EXTRA_REPORTS.push({
  id: '64', group: G.fleet, title: 'المحطات المتعذّرة حسب السبب',
  desc: 'عدد المحطات التي تعذّر تسليمها لكل سبب، وما سُلّم منها لاحقًا وما أُرجع للمستودع، مع تفصيل حسب الفرع أو السائق أو السيارة.',
  filters: [...SCOPE, 'groupBy'],
  groupBy: [{ key: '', label: 'حسب السبب' }, { key: 'branch', label: 'السبب والفرع' }, { key: 'driver', label: 'السبب والسائق' }, { key: 'vehicle', label: 'السبب والسيارة' }],
  run: failedStops,
});
REPORTS.push(EXTRA_REPORTS[EXTRA_REPORTS.length - 1]);

/** للعرض في الكتالوج (بدون دالة التشغيل) */
export const CATALOG = REPORTS.map(({ run: _r, ...d }) => d);
export type CatalogEntry = (typeof CATALOG)[number];
