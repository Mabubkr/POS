import { limiter } from '../common/limiter';
import { reportCacheMs, ttlCache } from '../common/ttl-cache';
import { intersect, sinceSql, sinceWhere } from '../auth/scope';
import { aggregateSql, AggSpec, F } from '../reports/engine';
import { BadRequestException, Controller, Get, Query, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { branchSql, resolveBranches } from '../org/branch-filter';
import { businessDateOf, cutoffLabel, dateOnly, dayBounds, ymd } from '../org/business-day';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';

const salesCache = ttlCache<unknown>();

/**
 * تقرير المبيعات لفترة: الإجماليات، اليومي، حسب الفرع، الصنف، طريقة الدفع، الموظف.
 * from / to بصيغة YYYY-MM-DD بتوقيت الرياض (to شامل).
 */
@Controller('admin/reports')
@UseGuards(AdminAuthGuard)
@RequirePermission('reports.view')
export class ReportsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('sales')
  sales(
    @CurrentAdmin() a: AdminContext,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('branchId') branchId?: string,
    @Query('regionId') regionId?: string,
    @Query('ownership') ownership?: string,
    @Query('franchiseeId') franchiseeId?: string,
  ) {
    // كاش 30 ثانية على الإنتاج: المفتاح يشمل كل ما يغيّر الناتج (المنشأة، نطاق الفروع والتاريخ المسموح للمستخدم، الفلاتر)
    const key = JSON.stringify([a.companyId, a.branchIds ?? null, a.since ?? null, a.franchiseeId ?? null, from ?? null, to ?? null, branchId ?? null, regionId ?? null, ownership ?? null, franchiseeId ?? null]);
    return salesCache(key, reportCacheMs(), () => this.computeSales(a, from, to, branchId, regionId, ownership, franchiseeId));
  }

  private async computeSales(
    a: AdminContext,
    from?: string,
    to?: string,
    branchId?: string,
    regionId?: string,
    ownership?: string,
    franchiseeId?: string,
  ) {
    // الفرع أو المنطقة أو نوع الملكية أو شركة الامتياز → قائمة فروع
    const ids = intersect(await resolveBranches(this.prisma, a.companyId, { branchId, regionId, ownership, franchiseeId }), a.branchIds);
    const day = /^\d{4}-\d{2}-\d{2}$/;
    // الفترة بأيام العمل (يوم العمل يبدأ من بداية اليوم في إعدادات المنشأة، 4:00 ص افتراضيًا)
    const co = await this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { dayCutoffMinutes: true } });
    const today = ymd(businessDateOf(new Date(), co.dayCutoffMinutes));
    const f = from ?? today;
    const t = to ?? today;
    if (!day.test(f) || !day.test(t)) throw new BadRequestException('صيغة التاريخ YYYY-MM-DD');
    const fromDate = dateOnly(f);
    const toDate = dateOnly(t);
    if (f > t) throw new BadRequestException('تاريخ البداية بعد النهاية');
    // نهاية الفترة بالوقت الفعلي (لفحص اكتمال مزامنة الأجهزة)
    const end = dayBounds(toDate, co.dayCutoffMinutes).end;

    const base: Prisma.OrderWhereInput = {
      companyId: a.companyId,
      businessDate: { gte: fromDate, lte: toDate },
      ...(ids ? { branchId: { in: ids } } : {}),
      ...sinceWhere(a.since),
    };
    // الأرقام من محرك التقارير: الأيام المقفلة من التجميعات اليومية، واليوم المفتوح من الطلبات مباشرة
    const F0: F = { companyId: a.companyId, from: fromDate, to: toDate, branchIds: ids, since: a.since, includeRefunds: true };
    // 3 تجميعات كحد أقصى معًا: غير ذلك يحجز كل اتصالات القاعدة فتتأخر بقية الشاشات خلف التقرير
    const gate = limiter(3);
    const run = (spec: AggSpec, extra: Partial<F> = {}) => gate(async () => {
      const { sql } = aggregateSql({ limit: 20000, ...spec }, { ...F0, ...extra });
      return (await this.prisma.$queryRaw<Record<string, unknown>[]>(sql)).map((r) =>
        Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'bigint' || v instanceof Prisma.Decimal ? Number(v) : v])));
    });
    const N = (v: unknown) => Math.round(Number(v ?? 0));
    const [tot, byBranchR, byUserR, byChannelR, dailyR, hourlyR, payR, prodR, branches, users, providers, late, unsynced, recipeProducts, tenders] = await Promise.all([
      run({ fact: 'order', dims: [], measures: ['invoices', 'refunds', 'net', 'vat', 'discount', 'total', 'refundTotal', 'voided', 'voidedTotal'] }, { includeVoided: true }),
      run({ fact: 'order', dims: ['branchId'], measures: ['invoices', 'total'] }),
      run({ fact: 'order', dims: ['userId'], measures: ['invoices', 'total'] }),
      run({ fact: 'order', dims: ['typeKey', 'providerId'], measures: ['invoices', 'total'] }),
      run({ fact: 'order', dims: ['date'], measures: ['invoices', 'total'] }),
      run({ fact: 'order', dims: ['hour'], measures: ['invoices', 'total'] }),
      run({ fact: 'payment', dims: ['tenderId', 'method'], measures: ['count', 'amount'] }),
      run({ fact: 'line', dims: ['productId'], measures: ['qty', 'gross'] }),
      this.prisma.branch.findMany({ where: { companyId: a.companyId }, select: { id: true, name: true, regionId: true, ownership: true, region: { select: { name: true } } } }),
      this.prisma.user.findMany({ where: { companyId: a.companyId }, select: { id: true, name: true } }),
      this.prisma.deliveryProvider.findMany({ where: { companyId: a.companyId }, select: { id: true, name: true, commissionBp: true } }),
      // ── سلامة البيانات: طلبات وصلت بعد إقفال فترتها، وأجهزة لم تُرسل كل مبيعاتها
      this.prisma.order.aggregate({ where: { ...base, lateSync: true }, _count: true, _sum: { total: true } }),
      this.prisma.device.findMany({
        where: {
          branch: { companyId: a.companyId }, type: 'CASHIER', apiTokenHash: { not: null }, ...(ids ? { branchId: { in: ids } } : {}),
          OR: [{ pendingCount: { gt: 0 } }, { lastSyncAt: { lt: end } }, { lastSyncAt: null }],
        },
        select: { name: true, pendingCount: true, oldestPendingAt: true, lastSyncAt: true, branch: { select: { name: true } } },
      }),
      this.prisma.recipeLine.findMany({ where: { product: { companyId: a.companyId } }, select: { productId: true }, distinct: ['productId'] }),
      this.prisma.tender.findMany({ where: { companyId: a.companyId }, select: { id: true, code: true, name: true, kind: true, sortOrder: true } }),
    ]);
    // تكلفة المكونات المستهلكة: الأيام المجمَّعة من SalesDayCost، وغيرها من حركات المخزون
    const cogsRow = await this.prisma.$queryRaw<{ cogs: number }[]>`
      SELECT COALESCE(ROUND(SUM(c)), 0)::bigint AS cogs FROM (
        SELECT a.cogs AS c FROM "SalesDayCost" a
        WHERE a."companyId" = ${a.companyId}::uuid AND a."businessDate" BETWEEN ${f}::date AND ${t}::date
          ${branchSql(ids, 'a."branchId"')}${sinceSql(a.since, 'a."branchId"', 'a."businessDate"')}
          AND EXISTS (SELECT 1 FROM "BusinessDay" bd WHERE bd."branchId" = a."branchId" AND bd.date = a."businessDate" AND bd.status = 'CLOSED' AND bd."rolledAt" IS NOT NULL)
        UNION ALL
        SELECT -m.value FROM "StockMovement" m JOIN "Order" o ON o.id = m."refId"
        WHERE m."refType" = 'ORDER' AND o."companyId" = ${a.companyId}::uuid AND o.status IN ('PAID', 'REFUNDED')
          AND o."businessDate" BETWEEN ${f}::date AND ${t}::date
          ${branchSql(ids, 'o."branchId"')}${sinceSql(a.since, 'o."branchId"', 'o."businessDate"')}
          AND (o."branchId", o."businessDate") IN (
            SELECT bd."branchId", bd.date FROM "BusinessDay" bd WHERE bd."companyId" = ${a.companyId}::uuid
              AND bd.date BETWEEN ${f}::date AND ${t}::date AND (bd.status <> 'CLOSED' OR bd."rolledAt" IS NULL))
      ) z`;
    // التصنيفات وأعلى الأصناف من نفس نتيجة الأصناف
    const products = await this.prisma.product.findMany({ where: { id: { in: prodR.map((r) => r.productId as string) } }, select: { id: true, name: true, categoryId: true, category: { select: { name: true } } } });
    const catMap = new Map<string, { id: string; name: string; quantity: number; netSales: number }>();
    for (const r of prodR) {
      const p = products.find((x) => x.id === r.productId);
      if (!p) continue;
      const c = catMap.get(p.categoryId) ?? { id: p.categoryId, name: p.category.name, quantity: 0, netSales: 0 };
      c.quantity += N(r.qty); c.netSales += N(r.gross);
      catMap.set(p.categoryId, c);
    }
    const byCategory = [...catMap.values()].sort((x, y) => y.netSales - x.netSales);
    const itemsNet = byCategory.reduce((x, c) => x + c.netSales, 0);
    const hasRecipe = new Set(recipeProducts.map((r) => r.productId));
    const coverageRow = [{ covered: prodR.filter((r) => hasRecipe.has(r.productId as string)).reduce((x, r) => x + N(r.gross), 0) }];
    const t0 = tot[0] ?? {};
    const daily = dailyR.map((r) => ({ day: r.date instanceof Date ? r.date.toISOString().slice(0, 10) : String(r.date).slice(0, 10), orders: N(r.invoices), total: N(r.total) }));
    const hourly = hourlyR.map((r) => ({ hour: N(r.hour), orders: N(r.invoices), total: N(r.total) }));
    // طرق الدفع بأكوادها صافية بعد المرتجعات (نفس شكل tenderTotals)
    const byTenderMap = new Map<string, { tenderId: string | null; code: string; name: string; kind: string; count: number; total: number; sort: number }>();
    for (const r of payR) {
      const tn = r.tenderId ? tenders.find((x) => x.id === r.tenderId) : undefined;
      const key = (r.tenderId as string | null) ?? `-${r.method}`;
      const row = byTenderMap.get(key) ?? { tenderId: (r.tenderId as string | null) ?? null, code: tn?.code ?? String(r.method), name: tn?.name ?? String(r.method), kind: tn?.kind ?? String(r.method), count: 0, total: 0, sort: tn?.sortOrder ?? 99 };
      row.count += N(r.count); row.total += N(r.amount);
      byTenderMap.set(key, row);
    }
    const byTender = [...byTenderMap.values()].sort((x, y) => x.sort - y.sort || y.total - x.total).map(({ sort: _s, ...x }) => x);
    const methodMap = new Map<string, number>();
    for (const r of payR) methodMap.set(String(r.method), (methodMap.get(String(r.method)) ?? 0) + N(r.amount));
    const topProducts = [...prodR].sort((x, y) => N(y.gross) - N(x.gross)).slice(0, 20);

    const name = (list: { id: string; name: string }[], id: string) => list.find((x) => x.id === id)?.name ?? '—';
    const orders = N(t0.invoices);
    const refundTotal = N(t0.refundTotal);
    const total = N(t0.total);

    return {
      from: f,
      to: t,
      dayStart: cutoffLabel(co.dayCutoffMinutes),
      totals: {
        orders,
        total,
        subtotal: N(t0.net),
        vat: N(t0.vat),
        discount: N(t0.discount),
        averageTicket: orders ? Math.round(total / orders) : 0,
        voidedOrders: N(t0.voided),
        voidedTotal: N(t0.voidedTotal),
        // المبيعات أعلاه صافية بعد طرح المرتجعات
        refundOrders: N(t0.refunds),
        refundTotal,
      },
      completeness: {
        // جهاز "غير مكتمل" للفترة: لديه طلبات معلّقة، أو لم يتزامن منذ نهاية الفترة (قد تكون لديه مبيعات)
        devices: unsynced
          .filter((d) => d.pendingCount > 0 || !d.lastSyncAt || d.lastSyncAt < new Date(Math.min(end.getTime(), Date.now() - 60 * 60_000)))
          .map((d) => ({ name: d.name, branch: d.branch.name, pendingCount: d.pendingCount, oldestPendingAt: d.oldestPendingAt, lastSyncAt: d.lastSyncAt })),
        lateOrders: late._count,
        lateTotal: late._sum.total ?? 0,
      },
      byChannel: byChannelR.map((c) => {
        const p = providers.find((x) => x.id === c.providerId);
        const total = N(c.total);
        return {
          type: c.typeKey, providerId: c.providerId ?? null, provider: p?.name ?? null, orders: N(c.invoices), total,
          commission: p ? Math.round((total * p.commissionBp) / 10000) : 0,
        };
      }),
      daily,
      hourly,
      byCategory,
      profit: {
        // صافي المبيعات قبل الضريبة وبعد الخصم − تكلفة المكونات المستهلكة
        netSales: total - N(t0.vat),
        cogs: Number(cogsRow[0]?.cogs ?? 0),
        // نسبة مبيعات الأصناف التي لها وصفة (التكلفة لا تشمل غيرها)
        recipeCoverage: itemsNet ? Number(coverageRow[0]?.covered ?? 0) / itemsNet : 0,
      },
      byBranch: byBranchR.filter((b) => N(b.invoices) || N(b.total)).map((b) => ({ id: b.branchId as string, name: name(branches, b.branchId as string), orders: N(b.invoices), total: N(b.total) })),
      // تجميع الفروع حسب المنطقة ونوع الملكية (الفرع بلا منطقة تحت «بدون منطقة»)
      ...(() => {
        const info = new Map(branches.map((b) => [b.id, b]));
        const byRegion = new Map<string, { id: string | null; name: string; orders: number; total: number }>();
        const byOwnership = new Map<string, { ownership: string; orders: number; total: number }>();
        for (const b of byBranchR) {
          const br = info.get(b.branchId as string);
          const total = N(b.total);
          const cnt = N(b.invoices);
          const rk = br?.regionId ?? '';
          const r = byRegion.get(rk) ?? { id: br?.regionId ?? null, name: br?.region?.name ?? 'بدون منطقة', orders: 0, total: 0 };
          r.orders += cnt; r.total += total; byRegion.set(rk, r);
          const ok = br?.ownership ?? 'OWNED';
          const o = byOwnership.get(ok) ?? { ownership: ok, orders: 0, total: 0 };
          o.orders += cnt; o.total += total; byOwnership.set(ok, o);
        }
        return { byRegion: [...byRegion.values()].sort((x, y) => y.total - x.total), byOwnership: [...byOwnership.values()] };
      })(),
      byUser: byUserR.filter((u) => N(u.invoices) || N(u.total)).map((u) => ({ id: u.userId as string, name: name(users, u.userId as string), orders: N(u.invoices), total: N(u.total) })),
      // طرق الدفع بأكوادها (مدى، فيزا، STC Pay…) صافية بعد المرتجعات
      byTender,
      byMethod: [...methodMap.entries()].map(([method, total]) => ({ method, total })),
      topProducts: topProducts.map((p) => ({
        id: p.productId as string,
        name: name(products, p.productId as string),
        quantity: N(p.qty),
        netSales: N(p.gross),
      })),
    };
  }

  /**
   * وقت الخدمة (التشغيل — درايف ثرو): من أول صنف حتى الدفع (أخذ الطلب)، ومن الدفع حتى التسليم،
   * والإجمالي من أول صنف حتى التسليم. بالثواني، للطلبات المدفوعة فقط.
   */
  @Get('service-time')
  async serviceTime(
    @CurrentAdmin() a: AdminContext,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('branchId') branchId?: string,
    @Query('regionId') regionId?: string,
    @Query('ownership') ownership?: string,
    @Query('franchiseeId') franchiseeId?: string,
    @Query('type') type?: string,
  ) {
    const ids = intersect(await resolveBranches(this.prisma, a.companyId, { branchId, regionId, ownership, franchiseeId }), a.branchIds);
    const co = await this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { dayCutoffMinutes: true } });
    const today = ymd(businessDateOf(new Date(), co.dayCutoffMinutes));
    const f = from ?? today, t = to ?? today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || !/^\d{4}-\d{2}-\d{2}$/.test(t)) throw new BadRequestException('صيغة التاريخ YYYY-MM-DD');
    dateOnly(f); dateOnly(t);
    if (f > t) throw new BadRequestException('تاريخ البداية بعد النهاية');
    if (type && !['DRIVE_THRU', 'TAKEAWAY', 'DINE_IN', 'DELIVERY'].includes(type)) throw new BadRequestException('نوع الطلب غير صحيح');
    const where = Prisma.sql`o."companyId" = ${a.companyId}::uuid AND o.status = 'PAID' AND o."startedAt" IS NOT NULL
      AND o."paidAt" >= o."startedAt" AND o."businessDate" BETWEEN ${f}::date AND ${t}::date
      ${type ? Prisma.sql`AND o.type = ${type}::"OrderType"` : Prisma.empty} ${branchSql(ids, 'o."branchId"')}${sinceSql(a.since, 'o."branchId"', 'o."businessDate"')}`;
    // أوقات غير منطقية (طلب نُسي مفتوحًا ساعات) تُستبعد من المتوسطات: حد 60 دقيقة لكل مرحلة
    const take = Prisma.sql`EXTRACT(EPOCH FROM (o."paidAt" - o."startedAt"))`;
    const hand = Prisma.sql`EXTRACT(EPOCH FROM (o."deliveredAt" - o."paidAt"))`;
    const total = Prisma.sql`EXTRACT(EPOCH FROM (o."deliveredAt" - o."startedAt"))`;
    const ok = Prisma.sql`o."deliveredAt" IS NOT NULL AND o."deliveredAt" >= o."paidAt" AND ${total} <= 3600`;
    const metrics = Prisma.sql`
      COUNT(*)::int AS orders,
      COUNT(*) FILTER (WHERE o."carPlate" IS NOT NULL)::int AS cars,
      COUNT(*) FILTER (WHERE ${ok})::int AS delivered,
      COALESCE(ROUND(AVG(${take}) FILTER (WHERE ${take} <= 3600)), 0)::int AS "avgTake",
      COALESCE(ROUND(AVG(${hand}) FILTER (WHERE ${ok})), 0)::int AS "avgHandover",
      COALESCE(ROUND(AVG(${total}) FILTER (WHERE ${ok})), 0)::int AS "avgTotal",
      COALESCE(ROUND(percentile_cont(0.9) WITHIN GROUP (ORDER BY ${total}) FILTER (WHERE ${ok})), 0)::int AS "p90Total",
      COUNT(*) FILTER (WHERE ${ok} AND ${total} > 300)::int AS "over5min"`;
    type M = { orders: number; cars: number; delivered: number; avgTake: number; avgHandover: number; avgTotal: number; p90Total: number; over5min: number };
    // مرور واحد على الطلبات بأربعة تجميعات (GROUPING SETS) بدل أربعة استعلامات
    const rows = await this.prisma.$queryRaw<(M & { branchId: string | null; hour: number | null; type: string | null; g: number })[]>`
      SELECT o."branchId", EXTRACT(HOUR FROM o."startedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Riyadh')::int AS hour, o.type::text AS type,
        GROUPING(o."branchId", EXTRACT(HOUR FROM o."startedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Riyadh')::int, o.type::text)::int AS g, ${metrics}
      FROM "Order" o WHERE ${where}
      GROUP BY GROUPING SETS ((), (o."branchId"), (EXTRACT(HOUR FROM o."startedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Riyadh')::int), (o.type::text))`;
    // g: بت لكل عمود غير مجمَّع (فرع=4، ساعة=2، نوع=1)
    const strip = <T extends Record<string, unknown>>(r: T, ...keep: string[]) =>
      Object.fromEntries(Object.entries(r).filter(([k]) => !['branchId', 'hour', 'type', 'g'].includes(k) || keep.includes(k))) as M;
    const totals = rows.filter((r) => r.g === 7).map((r) => strip(r));
    const byBranch = rows.filter((r) => r.g === 3).map((r) => ({ ...strip(r), branchId: r.branchId! })).sort((x, y) => y.avgTotal - x.avgTotal);
    const byHour = rows.filter((r) => r.g === 5).map((r) => ({ hour: r.hour!, ...strip(r) })).sort((x, y) => x.hour - y.hour);
    const byType = rows.filter((r) => r.g === 6).map((r) => ({ type: r.type!, ...strip(r) })).sort((x, y) => y.orders - x.orders);
    if (!totals.length) totals.push({ orders: 0, cars: 0, delivered: 0, avgTake: 0, avgHandover: 0, avgTotal: 0, p90Total: 0, over5min: 0 });
    const branches = await this.prisma.branch.findMany({ where: { id: { in: byBranch.map((b) => b.branchId) } }, select: { id: true, name: true, code: true } });
    return {
      from: f, to: t,
      totals: totals[0],
      byBranch: byBranch.map((b) => ({ ...b, name: branches.find((x) => x.id === b.branchId)?.name ?? '', code: branches.find((x) => x.id === b.branchId)?.code ?? null })),
      byHour, byType,
    };
  }
}
