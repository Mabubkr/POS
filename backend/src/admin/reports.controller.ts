import { intersect, sinceSql, sinceWhere } from '../auth/scope';
import { tenderTotals } from '../org/tenders';
import { BadRequestException, Controller, Get, Query, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { branchSql, resolveBranches } from '../org/branch-filter';
import { businessDateOf, cutoffLabel, dateOnly, dayBounds, ymd } from '../org/business-day';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';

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
  async sales(
    @CurrentAdmin() a: AdminContext,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('branchId') branchId?: string,
    @Query('regionId') regionId?: string,
    @Query('ownership') ownership?: string,
    @Query('franchiseeId') franchiseeId?: string,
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
    // نهاية الفترة بالوقت الفعلي (لفحص اكتمال مزامنة الأجهزة)
    const end = dayBounds(toDate, co.dayCutoffMinutes).end;

    const base: Prisma.OrderWhereInput = {
      companyId: a.companyId,
      businessDate: { gte: fromDate, lte: toDate },
      ...(ids ? { branchId: { in: ids } } : {}),
      ...sinceWhere(a.since),
    };
    const paid: Prisma.OrderWhereInput = { ...base, status: 'PAID' };
    // المرتجعات (إشعارات دائنة) تُطرح من المبيعات في تاريخ المرتجع
    const refunded: Prisma.OrderWhereInput = { ...base, status: 'REFUNDED' };

    const [totals, voided, byBranch, byUser, byMethod, byProduct, branches, users] = await Promise.all([
      this.prisma.order.aggregate({
        where: paid,
        _count: true,
        _sum: { total: true, subtotal: true, vatAmount: true, discount: true },
      }),
      this.prisma.order.aggregate({ where: { ...base, status: 'VOIDED' }, _count: true, _sum: { total: true } }),
      this.prisma.order.groupBy({ by: ['branchId'], where: paid, _count: true, _sum: { total: true } }),
      this.prisma.order.groupBy({ by: ['userId'], where: paid, _count: true, _sum: { total: true } }),
      this.prisma.payment.groupBy({ by: ['method'], where: { order: paid }, _sum: { amount: true } }),
      this.prisma.orderItem.groupBy({
        by: ['productId'],
        where: { order: paid },
        _sum: { quantity: true, lineTotal: true },
        orderBy: { _sum: { lineTotal: 'desc' } },
        take: 20,
      }),
      this.prisma.branch.findMany({ where: { companyId: a.companyId }, select: { id: true, name: true, regionId: true, ownership: true, region: { select: { name: true } } } }),
      this.prisma.user.findMany({ where: { companyId: a.companyId }, select: { id: true, name: true } }),
    ]);
    const [rTotals, rByBranch, rByUser, rByMethod, rByProduct, rByChannel] = await Promise.all([
      this.prisma.order.aggregate({ where: refunded, _count: true, _sum: { total: true, subtotal: true, vatAmount: true, discount: true } }),
      this.prisma.order.groupBy({ by: ['branchId'], where: refunded, _sum: { total: true } }),
      this.prisma.order.groupBy({ by: ['userId'], where: refunded, _sum: { total: true } }),
      this.prisma.payment.groupBy({ by: ['method'], where: { order: refunded }, _sum: { amount: true } }),
      this.prisma.orderItem.groupBy({ by: ['productId'], where: { order: refunded }, _sum: { quantity: true, lineTotal: true } }),
      this.prisma.order.groupBy({ by: ['type', 'deliveryProviderId'], where: refunded, _sum: { total: true } }),
    ]);

    // ── سلامة البيانات: أجهزة لم تُرسل كل مبيعاتها، وطلبات وصلت بعد إقفال فترتها
    const [unsynced, late, byChannel, providers] = await Promise.all([
      this.prisma.device.findMany({
        where: {
          branch: { companyId: a.companyId }, type: 'CASHIER', apiTokenHash: { not: null }, ...(ids ? { branchId: { in: ids } } : {}),
          OR: [{ pendingCount: { gt: 0 } }, { lastSyncAt: { lt: end } }, { lastSyncAt: null }],
        },
        select: { name: true, pendingCount: true, oldestPendingAt: true, lastSyncAt: true, branch: { select: { name: true } } },
      }),
      this.prisma.order.aggregate({ where: { ...base, lateSync: true }, _count: true, _sum: { total: true } }),
      this.prisma.order.groupBy({ by: ['type', 'deliveryProviderId'], where: paid, _count: true, _sum: { total: true } }),
      this.prisma.deliveryProvider.findMany({ where: { companyId: a.companyId }, select: { id: true, name: true, commissionBp: true } }),
    ]);

    const productNames = await this.prisma.product.findMany({
      where: { id: { in: byProduct.map((p) => p.productId) } },
      select: { id: true, name: true },
    });

    // "createdAt" مخزّن كتوقيت UTC بدون منطقة زمنية؛ نحوّل حدود الفترة إلى UTC صراحةً
    // حتى لا تتأثر النتائج بإعداد المنطقة الزمنية لخادم PostgreSQL
    const daily = await this.prisma.$queryRaw<{ day: string; orders: number; total: number }[]>`
      SELECT to_char("businessDate", 'YYYY-MM-DD') AS day,
             COUNT(*) FILTER (WHERE status = 'PAID')::int AS orders,
             COALESCE(SUM(CASE WHEN status = 'REFUNDED' THEN -total ELSE total END), 0)::int AS total
      FROM "Order"
      WHERE "companyId" = ${a.companyId}::uuid
        AND status IN ('PAID', 'REFUNDED')
        AND "businessDate" BETWEEN ${f}::date AND ${t}::date
        ${branchSql(ids)}${sinceSql(a.since, '"branchId"', '"businessDate"')}
      GROUP BY 1 ORDER BY 1`;

    const hourly = await this.prisma.$queryRaw<{ hour: number; orders: number; total: number }[]>`
      SELECT EXTRACT(HOUR FROM "createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Riyadh')::int AS hour,
             COUNT(*) FILTER (WHERE status = 'PAID')::int AS orders,
             COALESCE(SUM(CASE WHEN status = 'REFUNDED' THEN -total ELSE total END), 0)::int AS total
      FROM "Order"
      WHERE "companyId" = ${a.companyId}::uuid
        AND status IN ('PAID', 'REFUNDED')
        AND "businessDate" BETWEEN ${f}::date AND ${t}::date
        ${branchSql(ids)}${sinceSql(a.since, '"branchId"', '"businessDate"')}
      GROUP BY 1 ORDER BY 1`;

    // ── التصنيفات + تكلفة المبيعات الفعلية (من استهلاك الوصفات) لنفس الطلبات
    const rangeSql = Prisma.sql`o."companyId" = ${a.companyId}::uuid AND o.status IN ('PAID', 'REFUNDED')
        AND o."businessDate" BETWEEN ${f}::date AND ${t}::date
        ${branchSql(ids, 'o."branchId"')}${sinceSql(a.since, 'o."branchId"', 'o."businessDate"')}`;
    const SIGN = Prisma.sql`(CASE WHEN o.status = 'REFUNDED' THEN -1 ELSE 1 END)`;
    const [byCategory, cogsRow, coverageRow] = await Promise.all([
      this.prisma.$queryRaw<{ id: string; name: string; quantity: number; netSales: number }[]>`
        SELECT c.id, c.name, COALESCE(SUM(${SIGN} * oi.quantity), 0)::int AS quantity, COALESCE(SUM(${SIGN} * oi."lineTotal"), 0)::int AS "netSales"
        FROM "OrderItem" oi
        JOIN "Order" o ON o.id = oi."orderId"
        JOIN "Product" p ON p.id = oi."productId"
        JOIN "Category" c ON c.id = p."categoryId"
        WHERE ${rangeSql}
        GROUP BY c.id, c.name ORDER BY 4 DESC`,
      this.prisma.$queryRaw<{ cogs: number }[]>`
        SELECT COALESCE(ROUND(-SUM(m.value)), 0)::bigint AS cogs
        FROM "StockMovement" m JOIN "Order" o ON o.id = m."refId"
        WHERE m."refType" = 'ORDER' AND ${rangeSql}`,
      this.prisma.$queryRaw<{ covered: number }[]>`
        SELECT COALESCE(SUM(${SIGN} * oi."lineTotal"), 0)::bigint AS covered
        FROM "OrderItem" oi JOIN "Order" o ON o.id = oi."orderId"
        WHERE ${rangeSql} AND EXISTS (SELECT 1 FROM "RecipeLine" r WHERE r."productId" = oi."productId")`,
    ]);
    const itemsNet = byCategory.reduce((s, c) => s + Number(c.netSales), 0);

    const name = (list: { id: string; name: string }[], id: string) => list.find((x) => x.id === id)?.name ?? '—';
    const orders = totals._count;
    const refundTotal = rTotals._sum.total ?? 0;
    const total = (totals._sum.total ?? 0) - refundTotal;
    const minus = <K extends string>(rows: ({ _sum: { total?: number | null } } & Record<K, string | null>)[], key: K, id: string | null) =>
      rows.filter((r) => r[key] === id).reduce((x, r) => x + (r._sum.total ?? 0), 0);

    return {
      from: f,
      to: t,
      dayStart: cutoffLabel(co.dayCutoffMinutes),
      totals: {
        orders,
        total,
        subtotal: (totals._sum.subtotal ?? 0) - (rTotals._sum.subtotal ?? 0),
        vat: (totals._sum.vatAmount ?? 0) - (rTotals._sum.vatAmount ?? 0),
        discount: (totals._sum.discount ?? 0) - (rTotals._sum.discount ?? 0),
        averageTicket: orders ? Math.round(total / orders) : 0,
        voidedOrders: voided._count,
        voidedTotal: voided._sum.total ?? 0,
        // المبيعات أعلاه صافية بعد طرح المرتجعات
        refundOrders: rTotals._count,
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
      byChannel: byChannel.map((c) => {
        const p = providers.find((x) => x.id === c.deliveryProviderId);
        const total = (c._sum.total ?? 0) - rByChannel.filter((r) => r.type === c.type && r.deliveryProviderId === c.deliveryProviderId).reduce((x, r) => x + (r._sum.total ?? 0), 0);
        return {
          type: c.type, providerId: c.deliveryProviderId, provider: p?.name ?? null, orders: c._count, total,
          commission: p ? Math.round((total * p.commissionBp) / 10000) : 0,
        };
      }),
      daily,
      hourly,
      byCategory: byCategory.map((c) => ({ ...c, quantity: Number(c.quantity), netSales: Number(c.netSales) })),
      profit: {
        // صافي المبيعات قبل الضريبة وبعد الخصم − تكلفة المكونات المستهلكة
        netSales: total - ((totals._sum.vatAmount ?? 0) - (rTotals._sum.vatAmount ?? 0)),
        cogs: Number(cogsRow[0]?.cogs ?? 0),
        // نسبة مبيعات الأصناف التي لها وصفة (التكلفة لا تشمل غيرها)
        recipeCoverage: itemsNet ? Number(coverageRow[0]?.covered ?? 0) / itemsNet : 0,
      },
      byBranch: byBranch.map((b) => ({ id: b.branchId, name: name(branches, b.branchId), orders: b._count, total: (b._sum.total ?? 0) - minus(rByBranch, 'branchId', b.branchId) })),
      // تجميع الفروع حسب المنطقة ونوع الملكية (الفرع بلا منطقة تحت «بدون منطقة»)
      ...(() => {
        const info = new Map(branches.map((b) => [b.id, b]));
        const byRegion = new Map<string, { id: string | null; name: string; orders: number; total: number }>();
        const byOwnership = new Map<string, { ownership: string; orders: number; total: number }>();
        for (const b of byBranch) {
          const br = info.get(b.branchId);
          const total = (b._sum.total ?? 0) - minus(rByBranch, 'branchId', b.branchId);
          const rk = br?.regionId ?? '';
          const r = byRegion.get(rk) ?? { id: br?.regionId ?? null, name: br?.region?.name ?? 'بدون منطقة', orders: 0, total: 0 };
          r.orders += b._count; r.total += total; byRegion.set(rk, r);
          const ok = br?.ownership ?? 'OWNED';
          const o = byOwnership.get(ok) ?? { ownership: ok, orders: 0, total: 0 };
          o.orders += b._count; o.total += total; byOwnership.set(ok, o);
        }
        return { byRegion: [...byRegion.values()].sort((x, y) => y.total - x.total), byOwnership: [...byOwnership.values()] };
      })(),
      byUser: byUser.map((u) => ({ id: u.userId, name: name(users, u.userId), orders: u._count, total: (u._sum.total ?? 0) - minus(rByUser, 'userId', u.userId) })),
      // طرق الدفع بأكوادها (مدى، فيزا، STC Pay…) صافية بعد المرتجعات
      byTender: await tenderTotals(this.prisma, paid, refunded),
      byMethod: byMethod.map((m) => ({ method: m.method, total: (m._sum.amount ?? 0) - (rByMethod.find((r) => r.method === m.method)?._sum.amount ?? 0) })),
      topProducts: byProduct.map((p) => ({
        id: p.productId,
        name: name(productNames, p.productId),
        quantity: (p._sum.quantity ?? 0) - (rByProduct.find((r) => r.productId === p.productId)?._sum.quantity ?? 0),
        netSales: (p._sum.lineTotal ?? 0) - (rByProduct.find((r) => r.productId === p.productId)?._sum.lineTotal ?? 0),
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
    if (type && !['DRIVE_THRU', 'TAKEAWAY', 'DINE_IN', 'DELIVERY'].includes(type)) throw new BadRequestException('نوع الطلب غير صحيح');
    const where = Prisma.sql`o."companyId" = ${a.companyId}::uuid AND o.status = 'PAID' AND o."startedAt" IS NOT NULL
      AND o."paidAt" >= o."startedAt" AND o."businessDate" BETWEEN ${f}::date AND ${t}::date
      ${type ? Prisma.sql`AND o.type = ${type}::"OrderType"` : Prisma.empty} ${branchSql(ids, 'o."branchId"')}`;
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
    const [totals, byBranch, byHour, byType] = await Promise.all([
      this.prisma.$queryRaw<M[]>`SELECT ${metrics} FROM "Order" o WHERE ${where}`,
      this.prisma.$queryRaw<(M & { branchId: string })[]>`SELECT o."branchId", ${metrics} FROM "Order" o WHERE ${where} GROUP BY 1 ORDER BY "avgTotal" DESC`,
      this.prisma.$queryRaw<(M & { hour: number })[]>`
        SELECT EXTRACT(HOUR FROM o."startedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Riyadh')::int AS hour, ${metrics}
        FROM "Order" o WHERE ${where} GROUP BY 1 ORDER BY 1`,
      this.prisma.$queryRaw<(M & { type: string })[]>`SELECT o.type::text AS type, ${metrics} FROM "Order" o WHERE ${where} GROUP BY 1 ORDER BY 2 DESC`,
    ]);
    const branches = await this.prisma.branch.findMany({ where: { id: { in: byBranch.map((b) => b.branchId) } }, select: { id: true, name: true, code: true } });
    return {
      from: f, to: t,
      totals: totals[0],
      byBranch: byBranch.map((b) => ({ ...b, name: branches.find((x) => x.id === b.branchId)?.name ?? '', code: branches.find((x) => x.id === b.branchId)?.code ?? null })),
      byHour, byType,
    };
  }
}
