import { TenderTotal, tenderTotals } from '../org/tenders';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { businessDateOf, dayBounds, ymd } from '../org/business-day';
import { rollupDays } from '../reports/rollup';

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
    // ON CONFLICT بدل upsert: جهازان في نفس الفرع يفتحان وردية اليوم في نفس اللحظة (upsert في Prisma ليس ذريًا)
    await this.prisma.$executeRaw`
      INSERT INTO "BusinessDay" (id, "companyId", "branchId", date, status, "updatedAt")
      VALUES (gen_random_uuid(), ${companyId}::uuid, ${branchId}::uuid, ${ymd(date)}::date, 'OPEN', now())
      ON CONFLICT ("branchId", date) DO NOTHING`;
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
    const closedDay = await this.prisma.businessDay.update({
      where: { id: day.id },
      data: { status: 'CLOSED', closedAt: new Date(), snapshot: snapshot as unknown as Prisma.InputJsonValue },
    });
    await rollupDays(this.prisma, [closedDay]).catch((e) => this.log.warn(`rollup ${day.id}: ${(e as Error).message}`));
    return closedDay;
  }

  /** وصول طلب أو تعديله بعد إقفال يومه: يُعاد حساب الأرقام ويُحسب متأخرًا */
  async afterOrderChange(companyId: string, branchId: string, date: Date, added: boolean | number) {
    const isNew = typeof added === 'number' ? added : added ? 1 : 0;
    const day = await this.prisma.businessDay.findUnique({ where: { branchId_date: { branchId, date } } });
    if (!day) return this.touch(companyId, branchId, date);
    if (day.status !== 'CLOSED') return;
    const snapshot = await this.snapshot(branchId, date);
    // التجميعات قديمة الآن: التقارير تقرأ اليوم من الطلبات حتى يُعاد تجميعه
    await this.prisma.businessDay.update({
      where: { id: day.id },
      data: { snapshot: snapshot as unknown as Prisma.InputJsonValue, lateOrders: { increment: isNew }, rolledAt: null },
    });
    await rollupDays(this.prisma, [day]).catch((e) => this.log.warn(`rollup ${day.id}: ${(e as Error).message}`));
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
   * نفس snapshot() لعدة أيام دفعة واحدة (4 استعلامات بدل ~10 لكل يوم) — لعرض أيام 500 فرع.
   * المفتاح: `${branchId}|YYYY-MM-DD`.
   */
  async snapshotMany(companyId: string, pairs: { branchId: string; date: Date }[]): Promise<Map<string, DaySnapshot>> {
    const out = new Map<string, DaySnapshot>();
    if (!pairs.length) return out;
    const vals = Prisma.join(pairs.map((x) => Prisma.sql`(${x.branchId}::uuid, ${ymd(x.date)}::date)`));
    const P = Prisma.sql`p(b, d) AS (VALUES ${vals})`;
    const [ord, pay, sh, cash, tenders] = await Promise.all([
      this.prisma.$queryRaw<{ b: string; d: string; status: string; n: number; total: bigint | null; subtotal: bigint | null; vat: bigint | null; discount: bigint | null }[]>`
        WITH ${P} SELECT o."branchId" AS b, to_char(o."businessDate", 'YYYY-MM-DD') AS d, o.status::text AS status, COUNT(*)::int AS n,
          SUM(o.total) AS total, SUM(o.subtotal) AS subtotal, SUM(o."vatAmount") AS vat, SUM(o.discount) AS discount
        FROM "Order" o JOIN p ON o."branchId" = p.b AND o."businessDate" = p.d
        WHERE o.status IN ('PAID', 'REFUNDED', 'VOIDED') GROUP BY 1, 2, 3`,
      this.prisma.$queryRaw<{ b: string; d: string; status: string; tenderId: string | null; method: string; n: number; amount: bigint | null }[]>`
        WITH ${P} SELECT o."branchId" AS b, to_char(o."businessDate", 'YYYY-MM-DD') AS d, o.status::text AS status, pay."tenderId", pay.method::text AS method,
          COUNT(*)::int AS n, SUM(pay.amount) AS amount
        FROM "Order" o JOIN p ON o."branchId" = p.b AND o."businessDate" = p.d JOIN "Payment" pay ON pay."orderId" = o.id
        WHERE o.status IN ('PAID', 'REFUNDED') GROUP BY 1, 2, 3, 4, 5`,
      this.prisma.$queryRaw<{ b: string; d: string; openedAt: Date; closedAt: Date | null; openingCash: number; expectedCash: number | null; closingCash: number | null }[]>`
        WITH ${P} SELECT s."branchId" AS b, to_char(s."businessDate", 'YYYY-MM-DD') AS d, s."openedAt", s."closedAt", s."openingCash", s."expectedCash", s."closingCash"
        FROM "Shift" s JOIN p ON s."branchId" = p.b AND s."businessDate" = p.d`,
      this.prisma.$queryRaw<{ b: string; d: string; type: string; reason: string; amount: bigint | null }[]>`
        WITH ${P} SELECT m."branchId" AS b, to_char(m."businessDate", 'YYYY-MM-DD') AS d, m.type::text AS type, m.reason, SUM(m.amount) AS amount
        FROM "CashMovement" m JOIN p ON m."branchId" = p.b AND m."businessDate" = p.d GROUP BY 1, 2, 3, 4`,
      this.prisma.tender.findMany({ where: { companyId }, select: { id: true, code: true, name: true, kind: true, sortOrder: true } }),
    ]);
    const N = (v: bigint | number | null | undefined) => Number(v ?? 0);
    const group = <T extends { b: string; d: string }>(rows: T[]) => {
      const m = new Map<string, T[]>();
      for (const r of rows) { const k = `${r.b}|${r.d}`; (m.get(k) ?? m.set(k, []).get(k)!).push(r); }
      return m;
    };
    const gO = group(ord), gP = group(pay), gS = group(sh), gC = group(cash);
    for (const x of pairs) {
      const k = `${x.branchId}|${ymd(x.date)}`;
      const o = gO.get(k) ?? [];
      const st = (s: string) => o.find((r) => r.status === s);
      const paid = st('PAID'), refunds = st('REFUNDED'), voided = st('VOIDED');
      const byMethod: Record<string, number> = {};
      const rows = new Map<string, TenderTotal & { sort: number }>();
      for (const r of gP.get(k) ?? []) {
        const sign = r.status === 'REFUNDED' ? -1 : 1;
        byMethod[r.method] = (byMethod[r.method] ?? 0) + sign * N(r.amount);
        const t = r.tenderId ? tenders.find((y) => y.id === r.tenderId) : undefined;
        const key = r.tenderId ?? `-${r.method}`;
        const row = rows.get(key) ?? { tenderId: r.tenderId, code: t?.code ?? r.method, name: t?.name ?? r.method, kind: t?.kind ?? r.method, count: 0, total: 0, sort: t?.sortOrder ?? 99 };
        row.total += sign * N(r.amount);
        if (sign === 1) row.count += r.n;
        rows.set(key, row);
      }
      const shifts = gS.get(k) ?? [];
      const closed = shifts.filter((s) => s.closedAt);
      const counted = closed.filter((s) => s.closingCash != null);
      const sum = (xs: (number | null)[]) => xs.reduce<number>((t, v) => t + (v ?? 0), 0);
      const opened = shifts.map((s) => s.openedAt.getTime());
      const ended = closed.map((s) => s.closedAt!.getTime());
      const cm = gC.get(k) ?? [];
      const cs = (t: string) => cm.filter((r) => r.type === t).reduce((s2, r) => s2 + N(r.amount), 0);
      const sales = N(paid?.total), refundTotal = N(refunds?.total);
      out.set(k, {
        orders: paid?.n ?? 0, sales, subtotal: N(paid?.subtotal), vat: N(paid?.vat), discount: N(paid?.discount),
        refundOrders: refunds?.n ?? 0, refunds: refundTotal, refundVat: N(refunds?.vat),
        voidedOrders: voided?.n ?? 0, voided: N(voided?.total),
        net: sales - refundTotal, netVat: N(paid?.vat) - N(refunds?.vat),
        byMethod,
        byTender: [...rows.values()].sort((a, b) => a.sort - b.sort || b.total - a.total).map(({ sort: _s, ...t }) => t),
        cashIn: cs('IN'), cashOut: cs('OUT'),
        cashOutByReason: Object.fromEntries(cm.filter((r) => r.type === 'OUT').map((r) => [r.reason, N(r.amount)])),
        shifts: shifts.length, openShifts: shifts.length - closed.length,
        openingCash: sum(shifts.map((s) => s.openingCash)),
        expectedCash: sum(counted.map((s) => s.expectedCash)),
        countedCash: sum(counted.map((s) => s.closingCash)),
        cashDifference: sum(counted.map((s) => (s.closingCash ?? 0) - (s.expectedCash ?? 0))),
        firstOpenedAt: opened.length ? new Date(Math.min(...opened)).toISOString() : null,
        lastClosedAt: ended.length ? new Date(Math.max(...ended)).toISOString() : null,
      });
    }
    return out;
  }

  /** سبب بقاء الأيام المفتوحة دفعة واحدة (نفس قواعد blocker) */
  async blockers(days: { branchId: string; date: Date; closeRequestedAt: Date | null }[], cutoffMinutes: number, now = new Date()) {
    const out = new Map<string, string | null>();
    if (!days.length) return out;
    const vals = Prisma.join(days.map((x) => Prisma.sql`(${x.branchId}::uuid, ${ymd(x.date)}::date)`));
    const branchIds = [...new Set(days.map((x) => x.branchId))];
    const [openShifts, pending] = await Promise.all([
      this.prisma.$queryRaw<{ b: string; d: string; n: number }[]>`
        WITH p(b, d) AS (VALUES ${vals})
        SELECT s."branchId" AS b, to_char(s."businessDate", 'YYYY-MM-DD') AS d, COUNT(*)::int AS n
        FROM "Shift" s JOIN p ON s."branchId" = p.b AND s."businessDate" = p.d WHERE s."closedAt" IS NULL GROUP BY 1, 2`,
      this.prisma.device.groupBy({ by: ['branchId'], where: { branchId: { in: branchIds }, apiTokenHash: { not: null }, pendingCount: { gt: 0 } }, _count: true }),
    ]);
    for (const x of days) {
      const k = `${x.branchId}|${ymd(x.date)}`;
      const { end } = dayBounds(x.date, cutoffMinutes);
      const open = openShifts.find((r) => r.b === x.branchId && r.d === ymd(x.date))?.n ?? 0;
      const pend = pending.find((r) => r.branchId === x.branchId)?._count ?? 0;
      out.set(k, !x.closeRequestedAt && now < end ? 'اليوم لم ينتهِ بعد'
        : open ? `${open} وردية لم تُغلق`
          : pend ? `${pend} جهاز عليه طلبات لم تُرسل` : null);
    }
    return out;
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
  async closeEligible(now = new Date(), companyId?: string, maxDays = Infinity) {
    if (this.running) return 0;
    this.running = true;
    let closed = 0;
    let seen = 0;
    try {
      // أيام لها ورديات حديثة بلا سجل يوم (سجل اليوم يُنشأ أصلًا مع أول وردية أو طلب؛ هذا احتياط)
      await this.prisma.$executeRaw`
        INSERT INTO "BusinessDay" (id, "companyId", "branchId", date, status, "updatedAt")
        SELECT gen_random_uuid(), b."companyId", x."branchId", x.d, 'OPEN', now()
        FROM (SELECT DISTINCT "branchId", "businessDate" AS d FROM "Shift" WHERE "openedAt" > now() - interval '3 days') x
        JOIN "Branch" b ON b.id = x."branchId"
        ON CONFLICT ("branchId", date) DO NOTHING`;
      const cutoffs = new Map<string, number>();
      // كل الأيام المفتوحة على صفحات (يوم عالق لا يحجب ما بعده)
      let cursor: string | undefined;
      for (;;) {
        const open = await this.prisma.businessDay.findMany({
          where: {
            status: 'OPEN', date: { lt: new Date(now.getTime() + 24 * 3600_000) },
            ...(companyId ? { companyId } : {}), ...(cursor ? { id: { gt: cursor } } : {}),
          },
          orderBy: { id: 'asc' },
          take: 500,
          select: { id: true, companyId: true, branchId: true, date: true, closeRequestedAt: true },
        });
        if (!open.length || seen >= maxDays) break;
        seen += open.length;
        cursor = open[open.length - 1].id;
        // دفعة واحدة لكل منشأة في الصفحة: أسباب البقاء مفتوحًا، ثم لقطات ما يمكن إقفاله
        for (const companyId of [...new Set(open.map((d) => d.companyId))]) {
          let cutoff = cutoffs.get(companyId);
          if (cutoff === undefined) {
            cutoff = (await this.prisma.company.findUnique({ where: { id: companyId }, select: { dayCutoffMinutes: true } }))?.dayCutoffMinutes ?? 240;
            cutoffs.set(companyId, cutoff);
          }
          const mine = open.filter((d) => d.companyId === companyId);
          const waits = await this.blockers(mine, cutoff, now);
          const ready = mine.filter((d) => !waits.get(`${d.branchId}|${ymd(d.date)}`));
          if (!ready.length) continue;
          const snaps = await this.snapshotMany(companyId, ready);
          for (const day of ready) {
            await this.prisma.businessDay.update({
              where: { id: day.id },
              data: { status: 'CLOSED', closedAt: now, snapshot: snaps.get(`${day.branchId}|${ymd(day.date)}`) as unknown as Prisma.InputJsonValue },
            });
            closed++;
          }
          await rollupDays(this.prisma, ready).catch((e) => this.log.warn(`rollup: ${(e as Error).message}`));
        }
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
    // الأيام المفتوحة: أرقام حية وأسباب البقاء مفتوحًا دفعة واحدة لكل الفروع
    const openDays = days.filter((d) => d.status !== 'CLOSED');
    const [live, waits] = await Promise.all([
      this.snapshotMany(companyId, openDays),
      this.blockers(openDays, cutoff),
    ]);
    const rows = days.map((d) => {
      const k = `${d.branchId}|${ymd(d.date)}`;
      const { start, end } = dayBounds(d.date, cutoff);
      return {
        id: d.id, branchId: d.branchId, date: ymd(d.date), status: d.status, closedAt: d.closedAt, lateOrders: d.lateOrders,
        dayStart: start, dayEnd: end,
        waiting: d.status === 'OPEN' ? waits.get(k) ?? null : null,
        closeRequestedAt: d.closeRequestedAt,
        ...(d.status === 'CLOSED' ? (d.snapshot as unknown as DaySnapshot) : live.get(k)!),
      };
    });
    return { cutoffMinutes: cutoff, days: rows };
  }
}
