import { TenderTotal, tenderTotals } from '../org/tenders';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { businessDateOf, dayBounds, ymd } from '../org/business-day';

export interface DaySnapshot {
  orders: number; sales: number; subtotal: number; vat: number; discount: number;
  refundOrders: number; refunds: number; refundVat: number;
  voidedOrders: number; voided: number;
  net: number; netVat: number;
  byMethod: Record<string, number>; // صافي بعد المرتجعات
  byTender?: TenderTotal[]; // بأكواد طرق الدفع (لقطات ما قبل الأكواد بلا هذا الحقل)
  shifts: number; openShifts: number;
  openingCash: number; expectedCash: number; countedCash: number; cashDifference: number;
  cashIn?: number; cashOut?: number; // إدخال وإخراج النقد من الدرج (إيداعات ومصروفات)
  cashOutByReason?: Record<string, number>;
  firstOpenedAt: string | null; lastClosedAt: string | null;
}

/**
 * يوم العمل لكل فرع. يُقفل تلقائيًا عندما:
 * 1) ينتهي وقته (بداية اليوم التالي)، 2) تُغلق كل وردياته، 3) لا يبقى على أجهزة الفرع ما لم يُرسل.
 */
@Injectable()
export class BusinessDayService {
  private readonly log = new Logger('BusinessDay');
  private running = false;
  constructor(private readonly prisma: PrismaService) {}

  /** فتح اليوم (عند أول وردية أو طلب) */
  async touch(companyId: string, branchId: string, date: Date) {
    await this.prisma.businessDay.upsert({
      where: { branchId_date: { branchId, date } },
      create: { companyId, branchId, date },
      update: {},
    });
  }

  /**
   * يوم العمل لوردية جديدة: يوم وقت فتحها بعد إزاحة بداية اليوم، إلا إذا أُقفل ذلك اليوم
   * بآخر وردية قبل فتحها (مثل إقفال الساعة 2 فجرًا) فتتبع اليوم التالي.
   */
  async shiftDate(branchId: string, openedAt: Date, cutoffMinutes: number): Promise<Date> {
    const base = businessDateOf(openedAt, cutoffMinutes);
    const closed = await this.prisma.businessDay.findFirst({
      where: { branchId, date: { gte: base }, closeRequestedAt: { lte: openedAt } },
      orderBy: { date: 'desc' },
      select: { date: true },
    });
    return closed ? new Date(closed.date.getTime() + 24 * 3600_000) : base;
  }

  /** إغلاق آخر وردية (أو طلب المدير): يُقفل اليوم الآن إن لم يبقَ ما يمنع */
  async requestClose(companyId: string, branchId: string, date: Date, at: Date) {
    await this.touch(companyId, branchId, date);
    const day = await this.prisma.businessDay.update({
      where: { branchId_date: { branchId, date } },
      data: { closeRequestedAt: at },
    });
    if (day.status === 'CLOSED') return day;
    if (await this.blocker(branchId, date, 0, new Date(), true)) return day;
    const snapshot = await this.snapshot(branchId, date);
    return this.prisma.businessDay.update({
      where: { id: day.id },
      data: { status: 'CLOSED', closedAt: new Date(), snapshot: snapshot as unknown as Prisma.InputJsonValue },
    });
  }

  /** وصول طلب أو تعديله بعد إقفال يومه: يُعاد حساب الأرقام ويُحسب متأخرًا */
  async afterOrderChange(companyId: string, branchId: string, date: Date, isNew: boolean) {
    const day = await this.prisma.businessDay.findUnique({ where: { branchId_date: { branchId, date } } });
    if (!day) return this.touch(companyId, branchId, date);
    if (day.status !== 'CLOSED') return;
    const snapshot = await this.snapshot(branchId, date);
    await this.prisma.businessDay.update({
      where: { id: day.id },
      data: { snapshot: snapshot as unknown as Prisma.InputJsonValue, lateOrders: { increment: isNew ? 1 : 0 } },
    });
  }

  private async cashMoves(branchId: string, date: Date) {
    const g = await this.prisma.cashMovement.groupBy({ by: ['type', 'reason'], where: { branchId, businessDate: date }, _sum: { amount: true } });
    const sum = (t: string) => g.filter((x) => x.type === t).reduce((s, x) => s + (x._sum.amount ?? 0), 0);
    return {
      cashIn: sum('IN'), cashOut: sum('OUT'),
      cashOutByReason: Object.fromEntries(g.filter((x) => x.type === 'OUT').map((x) => [x.reason, x._sum.amount ?? 0])),
    };
  }

  async snapshot(branchId: string, date: Date): Promise<DaySnapshot> {
    const w = { branchId, businessDate: date };
    const [paid, refunds, voided, payPaid, payRefund, shifts] = await Promise.all([
      this.prisma.order.aggregate({ where: { ...w, status: 'PAID' }, _count: true, _sum: { total: true, subtotal: true, vatAmount: true, discount: true } }),
      this.prisma.order.aggregate({ where: { ...w, status: 'REFUNDED' }, _count: true, _sum: { total: true, vatAmount: true } }),
      this.prisma.order.aggregate({ where: { ...w, status: 'VOIDED' }, _count: true, _sum: { total: true } }),
      this.prisma.payment.groupBy({ by: ['method'], where: { order: { ...w, status: 'PAID' } }, _sum: { amount: true } }),
      this.prisma.payment.groupBy({ by: ['method'], where: { order: { ...w, status: 'REFUNDED' } }, _sum: { amount: true } }),
      this.prisma.shift.findMany({ where: { branchId, businessDate: date }, select: { openedAt: true, closedAt: true, openingCash: true, expectedCash: true, closingCash: true } }),
    ]);
    const byMethod: Record<string, number> = {};
    for (const p of payPaid) byMethod[p.method] = (byMethod[p.method] ?? 0) + (p._sum.amount ?? 0);
    for (const p of payRefund) byMethod[p.method] = (byMethod[p.method] ?? 0) - (p._sum.amount ?? 0);
    const closed = shifts.filter((s) => s.closedAt);
    const counted = closed.filter((s) => s.closingCash != null);
    const sum = (xs: (number | null)[]) => xs.reduce<number>((t, x) => t + (x ?? 0), 0);
    const opened = shifts.map((s) => s.openedAt.getTime());
    const ended = closed.map((s) => s.closedAt!.getTime());
    const sales = paid._sum.total ?? 0, refundTotal = refunds._sum.total ?? 0;
    return {
      orders: paid._count, sales, subtotal: paid._sum.subtotal ?? 0, vat: paid._sum.vatAmount ?? 0, discount: paid._sum.discount ?? 0,
      refundOrders: refunds._count, refunds: refundTotal, refundVat: refunds._sum.vatAmount ?? 0,
      voidedOrders: voided._count, voided: voided._sum.total ?? 0,
      net: sales - refundTotal, netVat: (paid._sum.vatAmount ?? 0) - (refunds._sum.vatAmount ?? 0),
      byMethod,
      byTender: await tenderTotals(this.prisma, { ...w, status: 'PAID' }, { ...w, status: 'REFUNDED' }),
      ...(await this.cashMoves(branchId, date)),
      shifts: shifts.length, openShifts: shifts.length - closed.length,
      openingCash: sum(shifts.map((s) => s.openingCash)),
      expectedCash: sum(counted.map((s) => s.expectedCash)),
      countedCash: sum(counted.map((s) => s.closingCash)),
      cashDifference: sum(counted.map((s) => (s.closingCash ?? 0) - (s.expectedCash ?? 0))),
      firstOpenedAt: opened.length ? new Date(Math.min(...opened)).toISOString() : null,
      lastClosedAt: ended.length ? new Date(Math.max(...ended)).toISOString() : null,
    };
  }

  /**
   * سبب بقاء اليوم مفتوحًا (أو null إن أمكن إقفاله الآن).
   * الأجهزة: أي جهاز للفرع عليه طلبات لم تُرسل، أو له وردية مفتوحة في هذا اليوم.
   */
  async blocker(branchId: string, date: Date, cutoffMinutes: number, now = new Date(), closeRequested = false): Promise<string | null> {
    const { end } = dayBounds(date, cutoffMinutes);
    if (!closeRequested && now < end) return 'اليوم لم ينتهِ بعد';
    const open = await this.prisma.shift.count({ where: { branchId, businessDate: date, closedAt: null } });
    if (open) return `${open} وردية لم تُغلق`;
    const pending = await this.prisma.device.count({ where: { branchId, apiTokenHash: { not: null }, pendingCount: { gt: 0 } } });
    if (pending) return `${pending} جهاز عليه طلبات لم تُرسل`;
    return null;
  }

  /** يُقفل كل يوم انتهى وأمكن إقفاله، وينشئ سجلات الأيام التي لها مبيعات ولم تُسجَّل (بيانات قديمة) */
  async closeEligible(now = new Date()) {
    if (this.running) return 0;
    this.running = true;
    let closed = 0;
    try {
      // أيام لها ورديات أو طلبات بلا سجل يوم
      await this.prisma.$executeRaw`
        INSERT INTO "BusinessDay" (id, "companyId", "branchId", date, status, "updatedAt")
        SELECT gen_random_uuid(), b."companyId", x."branchId", x.d, 'OPEN', now()
        FROM (SELECT DISTINCT "branchId", "businessDate" AS d FROM "Shift"
              UNION SELECT DISTINCT "branchId", "businessDate" FROM "Order") x
        JOIN "Branch" b ON b.id = x."branchId"
        ON CONFLICT ("branchId", date) DO NOTHING`;
      const open = await this.prisma.businessDay.findMany({
        where: { status: 'OPEN', date: { lt: new Date(now.getTime() + 24 * 3600_000) } },
        orderBy: { date: 'asc' },
        take: 2000,
      });
      const cutoffs = new Map<string, number>();
      for (const day of open) {
        let cutoff = cutoffs.get(day.companyId);
        if (cutoff === undefined) {
          cutoff = (await this.prisma.company.findUnique({ where: { id: day.companyId }, select: { dayCutoffMinutes: true } }))?.dayCutoffMinutes ?? 240;
          cutoffs.set(day.companyId, cutoff);
        }
        if (await this.blocker(day.branchId, day.date, cutoff, now, !!day.closeRequestedAt)) continue;
        const snapshot = await this.snapshot(day.branchId, day.date);
        await this.prisma.businessDay.update({
          where: { id: day.id },
          data: { status: 'CLOSED', closedAt: now, snapshot: snapshot as unknown as Prisma.InputJsonValue },
        });
        closed++;
      }
      if (closed) this.log.log(`أُقفل ${closed} يوم عمل`);
    } catch (e) {
      this.log.warn(`closeEligible: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
    return closed;
  }

  /** للعرض: الأيام في نطاق، مع أرقام حية للمفتوح وسبب بقائه مفتوحًا */
  async list(companyId: string, from: Date, to: Date, branchIds: string[] | null, since?: Record<string, string> | null) {
    const cutoff = (await this.prisma.company.findUnique({ where: { id: companyId }, select: { dayCutoffMinutes: true } }))?.dayCutoffMinutes ?? 240;
    const days = await this.prisma.businessDay.findMany({
      where: {
        companyId, date: { gte: from, lte: to }, ...(branchIds ? { branchId: { in: branchIds } } : {}),
        // فرع مشترى: أيامه قبل الشراء تخص المالك السابق
        ...(since && Object.keys(since).length ? { NOT: Object.entries(since).map(([b, d]) => ({ branchId: b, date: { lt: new Date(`${d}T00:00:00Z`) } })) } : {}),
      },
      orderBy: [{ date: 'desc' }],
    });
    const rows = [];
    for (const d of days) {
      const live = d.status === 'CLOSED' ? (d.snapshot as unknown as DaySnapshot) : await this.snapshot(d.branchId, d.date);
      const { start, end } = dayBounds(d.date, cutoff);
      rows.push({
        id: d.id, branchId: d.branchId, date: ymd(d.date), status: d.status, closedAt: d.closedAt, lateOrders: d.lateOrders,
        dayStart: start, dayEnd: end,
        waiting: d.status === 'OPEN' ? await this.blocker(d.branchId, d.date, cutoff, new Date(), !!d.closeRequestedAt) : null,
        closeRequestedAt: d.closeRequestedAt,
        ...live,
      });
    }
    return { cutoffMinutes: cutoff, days: rows };
  }
}
