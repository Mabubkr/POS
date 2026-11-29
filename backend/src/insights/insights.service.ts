import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { businessDateOf, ymd } from '../org/business-day';
import { sinceSql, sinceWhere } from '../auth/scope';
import { aggregateSql, F } from '../reports/engine';
import { InsightsWatchService } from './watch.service';
import { FLAG_LABEL, FlagKind } from '../sync/order-checks';

/**
 * التحليلات الذكية: إحصاء على بيانات المنشأة نفسها داخل الخادم، دون أي خدمة خارجية.
 *  ١) الحالات غير المعتادة: إلغاء/مرتجع/خصم/عجز صندوق أعلى بوضوح من الزملاء ومن المعتاد.
 *  ٢) هندسة المنيو: تصنيف الأصناف حسب الشعبية وربح الوحدة داخل كل فئة.
 *  ٣) الملخص اليومي: أبرز ما تغيّر أمس وما يحتاج انتباهًا، بقوالب نصية ثابتة.
 */

/** since: فروع اشترتها شركة الامتياز ← تاريخ الشراء (لا ترى مبيعات المالك السابق) */
export interface Scope { companyId: string; branchIds: string[] | null; since?: Record<string, string> | null }

export type Severity = 'high' | 'medium';
export interface Finding {
  level: 'cashier' | 'branch';
  id: string;
  name: string;
  branch: string | null;
  metric: 'void' | 'refund' | 'discount' | 'cash' | 'removal';
  metricLabel: string;
  severity: Severity;
  value: number;        // النسبة (0..1) أو مبلغ العجز بالهللة
  peer: number | null;  // الوسيط لدى الزملاء/الفروع
  usual: number | null; // معدله في الأسابيع الأربعة السابقة
  events: number;
  amount: number;       // بالهللة
  selfApproved: number; // عمليات وافق عليها بنفسه
  text: string;
}

const sar = (h: number) => `${Math.round(h / 100).toLocaleString('en-US')} ر.س`;
const pct = (r: number) => `${(r * 100).toFixed(r < 0.1 ? 1 : 0)}%`;
const median = (a: number[]) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
/** انحراف مطلق وسيط مُعاير (يقارب الانحراف المعياري دون تأثر بالقيم الشاذة) */
const mad = (a: number[], m: number) => 1.4826 * median(a.map((x) => Math.abs(x - m)));

// حدود دنيا حتى لا تُرصد حالات بسبب عدد صغير من العمليات
const MIN_ORDERS = 30;
const MIN_EVENTS = 3;
// نسب واضحة تُرصد ولو لم توجد مقارنة كافية بين الزملاء
const ABS: Record<'void' | 'refund' | 'discount' | 'removal', number> = { void: 0.05, refund: 0.03, discount: 0.1, removal: 0.2 };
const LABEL = { void: 'الإلغاء', refund: 'المرتجعات', discount: 'الخصومات', cash: 'عجز الصندوق', removal: 'حذف الأصناف قبل الدفع' } as const;
const NOUN = { void: 'طلبًا', refund: 'طلبًا', discount: 'طلبًا مخصومًا', removal: 'حذفًا' } as const;

const cache = new Map<string, { at: number; v: unknown }>();
async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.v as T;
  const v = await fn();
  cache.set(key, { at: Date.now(), v });
  if (cache.size > 500) cache.clear();
  return v;
}

interface Row {
  key: string; cur: boolean; paid: number; voided: number; voidedTotal: number; selfVoided: number;
  refunds: number; refundTotal: number; discount: number; gross: number; discOrders: number; selfDisc: number;
  removals: number; removalValue: number; // أصناف حُذفت من طلبات لم تُدفع (عدد الحذفات وقيمتها)
}

@Injectable()
export class InsightsService {
  constructor(private readonly prisma: PrismaService, private readonly watch: InsightsWatchService) {}

  /** آخر يوم عمل مكتمل وفترة N يومًا تنتهي به، وفترة أساس 28 يومًا قبلها */
  private async period(companyId: string, days: number) {
    const co = await this.prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { dayCutoffMinutes: true } });
    const today = businessDateOf(new Date(), co.dayCutoffMinutes);
    const to = new Date(+today - 86400_000);
    const from = new Date(+to - (days - 1) * 86400_000);
    const baseFrom = new Date(+from - 28 * 86400_000);
    return { to, from, baseFrom, cutoff: co.dayCutoffMinutes };
  }

  private branchCond(s: Scope, col = Prisma.sql`o."branchId"`, raw: [string, string] = ['o."branchId"', 'o."businessDate"']) {
    const scope = s.branchIds ? Prisma.sql`AND ${col} = ANY(${s.branchIds}::uuid[])` : Prisma.empty;
    return Prisma.sql`${scope}${sinceSql(s.since, raw[0], raw[1])}`;
  }

  private async orderStats(s: Scope, by: 'userId' | 'branchId', baseFrom: Date, from: Date, to: Date): Promise<Row[]> {
    const key = Prisma.raw(`o."${by}"`);
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT ${key}::text AS key, (o."businessDate" >= ${ymd(from)}::date) AS cur,
        COUNT(*) FILTER (WHERE o.status = 'PAID')::int AS paid,
        COUNT(*) FILTER (WHERE o.status = 'VOIDED')::int AS voided,
        COALESCE(SUM(o.total) FILTER (WHERE o.status = 'VOIDED'), 0)::int AS "voidedTotal",
        COUNT(*) FILTER (WHERE o.status = 'VOIDED' AND o."voidedById" = o."userId")::int AS "selfVoided",
        COUNT(*) FILTER (WHERE o.status = 'REFUNDED')::int AS refunds,
        COALESCE(SUM(o.total) FILTER (WHERE o.status = 'REFUNDED'), 0)::int AS "refundTotal",
        COALESCE(SUM(o.discount) FILTER (WHERE o.status = 'PAID'), 0)::bigint AS discount,
        COALESCE(SUM(o.subtotal + o.discount) FILTER (WHERE o.status = 'PAID'), 0)::bigint AS gross,
        COUNT(*) FILTER (WHERE o.status = 'PAID' AND o.discount > 0)::int AS "discOrders",
        COUNT(*) FILTER (WHERE o.status = 'PAID' AND o.discount > 0 AND o."discountById" = o."userId")::int AS "selfDisc"
      FROM "Order" o
      WHERE o."companyId" = ${s.companyId}::uuid AND o."businessDate" BETWEEN ${ymd(baseFrom)}::date AND ${ymd(to)}::date
        ${this.branchCond(s)}
      GROUP BY 1, 2`;
    const col = Prisma.raw(`r."${by}"`);
    const rem = await this.prisma.$queryRaw<{ key: string; cur: boolean; n: number; v: bigint }[]>`
      SELECT ${col}::text AS key, (r."businessDate" >= ${ymd(from)}::date) AS cur, COUNT(*)::int AS n, COALESCE(SUM(r."unitPrice" * r.quantity), 0)::bigint AS v
      FROM "CartRemoval" r
      WHERE r."companyId" = ${s.companyId}::uuid AND r."businessDate" BETWEEN ${ymd(baseFrom)}::date AND ${ymd(to)}::date AND ${col} IS NOT NULL
        ${this.branchCond(s, Prisma.sql`r."branchId"`, ['r."branchId"', 'r."businessDate"'])}
      GROUP BY 1, 2`;
    const remOf = new Map(rem.map((x) => [`${x.key}|${!!x.cur}`, x]));
    return rows.map((r) => ({
      removals: Number(remOf.get(`${String(r.key)}|${!!r.cur}`)?.n ?? 0), removalValue: Number(remOf.get(`${String(r.key)}|${!!r.cur}`)?.v ?? 0),
      key: String(r.key), cur: !!r.cur, paid: Number(r.paid), voided: Number(r.voided), voidedTotal: Number(r.voidedTotal),
      selfVoided: Number(r.selfVoided), refunds: Number(r.refunds), refundTotal: Number(r.refundTotal), discount: Number(r.discount),
      gross: Number(r.gross), discOrders: Number(r.discOrders), selfDisc: Number(r.selfDisc),
    }));
  }

  /** الحالات غير المعتادة خلال آخر [days] يومًا مكتملًا */
  anomalies(s: Scope, days = 7) {
    return cached(`an:${s.companyId}:${s.branchIds?.join(',') ?? '*'}:${days}`, 30 * 60_000, () => this.computeAnomalies(s, days));
  }

  private async computeAnomalies(s: Scope, days: number) {
    const { from, to, baseFrom } = await this.period(s.companyId, days);
    const [byUser, byBranch, cash] = await Promise.all([
      this.orderStats(s, 'userId', baseFrom, from, to),
      this.orderStats(s, 'branchId', baseFrom, from, to),
      this.prisma.$queryRaw<{ uid: string; bid: string; shifts: number; short: number; shortShifts: number }[]>`
        SELECT sh."userId"::text AS uid, MIN(sh."branchId"::text) AS bid, COUNT(*)::int AS shifts,
          COALESCE(SUM(GREATEST(sh."expectedCash" - sh."closingCash", 0)), 0)::int AS short,
          COUNT(*) FILTER (WHERE sh."expectedCash" - sh."closingCash" > 1000)::int AS "shortShifts"
        FROM "Shift" sh JOIN "Branch" b ON b.id = sh."branchId"
        WHERE b."companyId" = ${s.companyId}::uuid AND sh."closedAt" IS NOT NULL AND sh."closingCash" IS NOT NULL AND sh."expectedCash" IS NOT NULL
          AND sh."businessDate" BETWEEN ${ymd(from)}::date AND ${ymd(to)}::date ${this.branchCond(s, Prisma.sql`sh."branchId"`, ['sh."branchId"', 'sh."businessDate"'])}
        GROUP BY 1`,
    ]);
    const ids = [...new Set([...byUser.map((r) => r.key), ...cash.map((c) => c.uid)])];
    const [users, branches, mainBranch] = await Promise.all([
      this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
      this.prisma.branch.findMany({ where: { companyId: s.companyId }, select: { id: true, name: true } }),
      // الفرع الذي يعمل فيه الكاشير غالبًا خلال الفترة
      this.prisma.$queryRaw<{ uid: string; bid: string }[]>`
        SELECT DISTINCT ON (o."userId") o."userId"::text AS uid, o."branchId"::text AS bid
        FROM "Order" o WHERE o."companyId" = ${s.companyId}::uuid AND o."businessDate" BETWEEN ${ymd(from)}::date AND ${ymd(to)}::date ${this.branchCond(s)}
        GROUP BY o."userId", o."branchId" ORDER BY o."userId", COUNT(*) DESC`,
    ]);
    const uName = new Map(users.map((u) => [u.id, u.name]));
    const bName = new Map(branches.map((b) => [b.id, b.name]));
    const uBranch = new Map(mainBranch.map((m) => [m.uid, m.bid]));

    const findings: Finding[] = [];
    const scan = (rows: Row[], level: 'cashier' | 'branch') => {
      const cur = rows.filter((r) => r.cur && r.paid >= MIN_ORDERS);
      const base = new Map(rows.filter((r) => !r.cur).map((r) => [r.key, r]));
      const metrics: { k: 'void' | 'refund' | 'discount' | 'removal'; rate: (r: Row) => number; events: (r: Row) => number; amount: (r: Row) => number; self: (r: Row) => number }[] = [
        { k: 'void', rate: (r) => r.voided / Math.max(1, r.paid + r.voided), events: (r) => r.voided, amount: (r) => r.voidedTotal, self: (r) => r.selfVoided },
        { k: 'refund', rate: (r) => r.refunds / Math.max(1, r.paid), events: (r) => r.refunds, amount: (r) => r.refundTotal, self: () => 0 },
        { k: 'discount', rate: (r) => (r.gross ? r.discount / r.gross : 0), events: (r) => r.discOrders, amount: (r) => r.discount, self: (r) => r.selfDisc },
        // قيمة ما حُذف من السلال قبل الدفع نسبةً إلى المبيعات: ارتفاعها عن الزملاء قد يعني قبض ثمن بلا تسجيل
        { k: 'removal', rate: (r) => r.removalValue / Math.max(1, r.gross), events: (r) => r.removals, amount: (r) => r.removalValue, self: () => 0 },
      ];
      for (const m of metrics) {
        const rates = cur.map(m.rate);
        const med = median(rates);
        // أرضية للتشتت حتى لا تُضخَّم الفروق حين يتشابه الجميع تقريبًا
        const spread = Math.max(mad(rates, med), med * 0.25, m.k === 'discount' ? 0.005 : 0.002);
        const peersOk = cur.length >= 5;
        for (const r of cur) {
          const rate = m.rate(r);
          const ev = m.events(r);
          if (ev < MIN_EVENTS) continue;
          const z = (rate - med) / spread;
          const b = base.get(r.key);
          const usual = b && b.paid >= MIN_ORDERS ? m.rate(b) : null;
          const vsPeers = peersOk && z >= 3 && rate >= med * 2;
          const vsSelf = usual != null && rate >= Math.max(usual * 3, ABS[m.k] / 2);
          const absolute = rate >= ABS[m.k] && (!peersOk || rate >= med * 2);
          if (!vsPeers && !vsSelf && !absolute) continue;
          const self = m.self(r);
          const high = (peersOk && z >= 6) || (usual != null && usual > 0 && rate >= usual * 5) || (self >= MIN_EVENTS && self / ev >= 0.5) || rate >= ABS[m.k] * 2;
          const name = level === 'cashier' ? uName.get(r.key) ?? '—' : bName.get(r.key) ?? '—';
          const branch = level === 'cashier' ? bName.get(uBranch.get(r.key) ?? '') ?? null : null;
          const parts = [`نسبة ${LABEL[m.k]} ${pct(rate)} (${ev} ${NOUN[m.k]} بقيمة ${sar(m.amount(r))})`];
          const cmp: string[] = [];
          if (peersOk) cmp.push(`${pct(med)} لدى ${level === 'cashier' ? 'الزملاء' : 'الفروع الأخرى'}`);
          if (usual != null) cmp.push(`${pct(usual)} في الأسابيع الأربعة السابقة`);
          if (cmp.length) parts.push(`مقابل ${cmp.join(' و')}`);
          if (self > 0 && level === 'cashier') parts.push(`${self} منها بموافقة الكاشير نفسه`);
          findings.push({
            level, id: r.key, name, branch, metric: m.k, metricLabel: LABEL[m.k], severity: high ? 'high' : 'medium',
            value: rate, peer: peersOk ? med : null, usual, events: ev, amount: m.amount(r), selfApproved: self, text: parts.join('، ') + '.',
          });
        }
      }
    };
    scan(byUser, 'cashier');
    scan(byBranch, 'branch');

    // عجز الصندوق: مبلغ ملموس ومتكرر في أكثر من وردية
    const shorts = cash.filter((c) => c.shifts > 0).map((c) => c.short / c.shifts);
    const medShort = median(shorts);
    for (const c of cash) {
      if (c.shortShifts < 2 || c.short < 5000) continue;
      const perShift = c.short / c.shifts;
      if (shorts.length >= 5 && perShift < medShort * 3) continue;
      findings.push({
        level: 'cashier', id: c.uid, name: uName.get(c.uid) ?? '—', branch: bName.get(uBranch.get(c.uid) ?? c.bid) ?? null,
        metric: 'cash', metricLabel: LABEL.cash, severity: c.short >= 20000 || c.shortShifts >= 4 ? 'high' : 'medium',
        value: c.short, peer: shorts.length >= 5 ? medShort : null, usual: null, events: c.shortShifts, amount: c.short, selfApproved: 0,
        text: `عجز في ${c.shortShifts} من ${c.shifts} ورديات بإجمالي ${sar(c.short)}${shorts.length >= 5 ? ` (الوسيط ${sar(medShort)} للوردية لدى الزملاء)` : ''}.`,
      });
    }
    findings.sort((a, b) => (a.severity === b.severity ? b.amount - a.amount : a.severity === 'high' ? -1 : 1));
    return {
      from: ymd(from), to: ymd(to), days,
      checked: { cashiers: byUser.filter((r) => r.cur && r.paid >= MIN_ORDERS).length, branches: byBranch.filter((r) => r.cur && r.paid >= MIN_ORDERS).length },
      findings,
    };
  }

  /** تنبيهات سلامة الطلبات خلال آخر [days] يومًا (المفتوحة فقط، أو الكل) — في نطاق فروع المستخدم */
  async flags(s: Scope, days: number, onlyOpen: boolean) {
    const since = new Date(Date.now() - days * 86400_000);
    const where = {
      companyId: s.companyId,
      createdAt: { gte: since },
      ...(s.branchIds ? { branchId: { in: s.branchIds } } : {}),
      ...(s.since ? { order: sinceWhere(s.since) } : {}),
      ...(onlyOpen ? { reviewedAt: null } : {}),
    };
    const rows = await this.prisma.orderFlag.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 500,
      include: { order: { select: { id: true, orderNumber: true, invoiceNumber: true, total: true, status: true, createdAt: true } } },
    });
    const ids = [...new Set(rows.flatMap((r) => [r.userId, r.reviewedById]).filter((x): x is string => !!x))];
    const [users, branches, open] = await Promise.all([
      this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
      this.prisma.branch.findMany({ where: { companyId: s.companyId }, select: { id: true, name: true } }),
      this.prisma.orderFlag.groupBy({ by: ['kind'], where: { ...where, reviewedAt: null }, _count: true, _sum: { amount: true } }),
    ]);
    const uName = new Map(users.map((u) => [u.id, u.name]));
    const bName = new Map(branches.map((b) => [b.id, b.name]));
    return {
      days,
      open: open.map((g) => ({ kind: g.kind, label: FLAG_LABEL[g.kind as FlagKind] ?? g.kind, count: g._count, amount: g._sum.amount ?? 0 })),
      items: rows.map((r) => ({
        id: r.id, kind: r.kind, label: FLAG_LABEL[r.kind as FlagKind] ?? r.kind, amount: r.amount, text: r.text, createdAt: r.createdAt,
        branch: bName.get(r.branchId) ?? null, cashier: r.userId ? uName.get(r.userId) ?? null : null,
        reviewedAt: r.reviewedAt, reviewedBy: r.reviewedById ? uName.get(r.reviewedById) ?? null : null, reviewNote: r.reviewNote,
        order: r.order,
      })),
    };
  }

  async reviewFlag(s: Scope, id: string, by: string, note: string | null) {
    const r = await this.prisma.orderFlag.updateMany({
      where: { id, companyId: s.companyId, ...(s.branchIds ? { branchId: { in: s.branchIds } } : {}), ...(s.since ? { order: sinceWhere(s.since) } : {}) },
      data: { reviewedAt: new Date(), reviewedById: by, reviewNote: note },
    });
    return r.count > 0;
  }

  /** هندسة المنيو لآخر [days] يومًا مكتملًا: داخل كل فئة، الشعبية × ربح الوحدة */
  menu(s: Scope, days = 30) {
    return cached(`me:${s.companyId}:${s.branchIds?.join(',') ?? '*'}:${days}`, 30 * 60_000, () => this.computeMenu(s, days));
  }

  private async computeMenu(s: Scope, days: number) {
    const { from, to } = await this.period(s.companyId, days);
    const f: F = { companyId: s.companyId, from, to, branchIds: s.branchIds, since: s.since, includeRefunds: true };
    const q = aggregateSql({ fact: 'line', dims: ['productId', 'product', 'categoryId', 'category'], measures: ['qty', 'net', 'cost'] }, f);
    const rows = (await this.prisma.$queryRaw<Record<string, unknown>[]>(q.sql)).map((r) => ({
      productId: String(r.productId), product: String(r.product), categoryId: r.categoryId ? String(r.categoryId) : '-', category: String(r.category),
      qty: Number(r.qty), net: Number(r.net), cost: Number(r.cost),
    })).filter((r) => r.qty > 0);
    type Item = (typeof rows)[number] & { unitPrice: number; unitCost: number; unitMargin: number; marginPct: number | null; share: number; class: string; advice: string };
    const items: Item[] = [];
    const groups = new Map<string, typeof rows>();
    for (const r of rows) groups.set(r.categoryId, [...(groups.get(r.categoryId) ?? []), r]);
    for (const [, g] of groups) {
      const costed = g.filter((r) => r.cost > 0);
      const totalQty = g.reduce((t, r) => t + r.qty, 0);
      // عتبة الشعبية التقليدية: 70% من الحصة المتساوية داخل الفئة
      const popLine = (1 / g.length) * 0.7;
      const cqty = costed.reduce((t, r) => t + r.qty, 0);
      const avgMargin = cqty ? costed.reduce((t, r) => t + (r.net - r.cost), 0) / cqty : 0;
      for (const r of g) {
        const share = totalQty ? r.qty / totalQty : 0;
        const unitPrice = r.net / r.qty;
        const unitCost = r.cost / r.qty;
        const unitMargin = unitPrice - unitCost;
        const popular = share >= popLine;
        let cls: string, advice: string;
        if (r.cost <= 0) { cls = 'UNKNOWN'; advice = 'لا توجد وصفة بتكلفة لهذا الصنف — أضف وصفته ليُقيَّم ربحه.'; }
        else if (g.length < 2) { cls = popular && unitMargin >= avgMargin ? 'STAR' : 'UNKNOWN'; advice = 'الصنف الوحيد في فئته — المقارنة غير ممكنة.'; }
        else if (popular && unitMargin >= avgMargin) { cls = 'STAR'; advice = 'نجم: حافظ على جودته وموقعه البارز، وتجنّب خفض سعره.'; }
        else if (popular) { cls = 'PLOWHORSE'; advice = 'مطلوب لكن ربحه أقل: جرّب رفع السعر قليلًا أو خفض تكلفة الوصفة أو تقليل الحصة.'; }
        else if (unitMargin >= avgMargin) { cls = 'PUZZLE'; advice = 'مربح لكن قليل الطلب: روّج له (موقع أبرز، توصية الكاشير، عرض مع صنف شائع).'; }
        else { cls = 'DOG'; advice = 'قليل الطلب وقليل الربح: فكّر في إعادة تسعيره أو استبداله أو حذفه من المنيو.'; }
        items.push({ ...r, unitPrice, unitCost, unitMargin, marginPct: unitPrice > 0 && r.cost > 0 ? unitMargin / unitPrice : null, share, class: cls, advice });
      }
    }
    const order = { STAR: 0, PLOWHORSE: 1, PUZZLE: 2, DOG: 3, UNKNOWN: 4 } as Record<string, number>;
    items.sort((a, b) => a.category.localeCompare(b.category, 'ar') || order[a.class] - order[b.class] || b.net - a.net);
    const count = (c: string) => items.filter((i) => i.class === c).length;
    return {
      from: ymd(from), to: ymd(to), days,
      summary: { STAR: count('STAR'), PLOWHORSE: count('PLOWHORSE'), PUZZLE: count('PUZZLE'), DOG: count('DOG'), UNKNOWN: count('UNKNOWN') },
      items: items.map((i) => ({ ...i, unitPrice: Math.round(i.unitPrice), unitCost: Math.round(i.unitCost), unitMargin: Math.round(i.unitMargin), cost: Math.round(i.cost), net: Math.round(i.net) })),
    };
  }

  /** الملخص اليومي: أمس مقارنة بنفس اليوم من الأسابيع الأربعة السابقة + الحالات والمنيو */
  digest(s: Scope) {
    return cached(`dg:${s.companyId}:${s.branchIds?.join(',') ?? '*'}`, 30 * 60_000, () => this.computeDigest(s));
  }

  private async computeDigest(s: Scope) {
    const { to: day } = await this.period(s.companyId, 1);
    const weeks = [1, 2, 3, 4].map((w) => ymd(new Date(+day - w * 7 * 86400_000)));
    const rows = await this.prisma.$queryRaw<{ bid: string; d: Date; net: bigint; inv: number }[]>`
      SELECT o."branchId"::text AS bid, o."businessDate" AS d,
        SUM(CASE WHEN o.status = 'REFUNDED' THEN -o.subtotal ELSE o.subtotal END)::bigint AS net,
        COUNT(*) FILTER (WHERE o.status = 'PAID')::int AS inv
      FROM "Order" o
      WHERE o."companyId" = ${s.companyId}::uuid AND o.status IN ('PAID', 'REFUNDED')
        AND o."businessDate" = ANY(${[ymd(day), ...weeks]}::date[]) ${this.branchCond(s)}
      GROUP BY 1, 2`;
    const branches = await this.prisma.branch.findMany({
      where: { companyId: s.companyId, isActive: true, ...(s.branchIds ? { id: { in: s.branchIds } } : {}) }, select: { id: true, name: true },
    });
    const dkey = ymd(day);
    const sum = (pred: (r: (typeof rows)[number]) => boolean) => rows.filter(pred).reduce((t, r) => ({ net: t.net + Number(r.net), inv: t.inv + r.inv }), { net: 0, inv: 0 });
    const y = sum((r) => ymd(r.d) === dkey);
    const lastWeek = sum((r) => ymd(r.d) === weeks[0]);
    const avg4 = (() => { const t = sum((r) => weeks.includes(ymd(r.d))); return { net: t.net / 4, inv: t.inv / 4 }; })();
    const ch = (a: number, b: number) => (b > 0 ? (a - b) / b : null);

    const lines: { tone: 'good' | 'bad' | 'info'; text: string; link?: string }[] = [];
    const dayName = new Date(+day + 12 * 3600_000).toLocaleDateString('ar-SA-u-nu-latn', { weekday: 'long', timeZone: 'UTC' });
    const c4 = ch(y.net, avg4.net);
    if (y.inv === 0 && avg4.inv === 0) lines.push({ tone: 'info', text: `لا مبيعات يوم ${dayName} ولا في نفس اليوم من الأسابيع السابقة.` });
    else {
      const cw = ch(y.net, lastWeek.net);
      lines.push({
        tone: c4 == null ? 'info' : c4 >= 0.03 ? 'good' : c4 <= -0.03 ? 'bad' : 'info',
        text: `مبيعات ${dayName} (${dkey}): ${sar(y.net)} صافي من ${y.inv.toLocaleString('en-US')} فاتورة`
          + (c4 != null ? `، ${c4 >= 0 ? 'أعلى' : 'أقل'} بـ ${pct(Math.abs(c4))} من متوسط نفس اليوم في الأسابيع الأربعة السابقة` : '')
          + (cw != null ? ` (${cw >= 0 ? '+' : '−'}${pct(Math.abs(cw))} عن الأسبوع الماضي)` : '') + '.',
        link: '/reports',
      });
      const tY = y.inv ? y.net / y.inv : 0, tA = avg4.inv ? avg4.net / avg4.inv : 0;
      const ct = ch(tY, tA);
      if (y.inv > 0 && ct != null && Math.abs(ct) >= 0.05) lines.push({ tone: ct > 0 ? 'good' : 'bad', text: `متوسط الفاتورة ${sar(tY)}، ${ct > 0 ? 'أعلى' : 'أقل'} بـ ${pct(Math.abs(ct))} من المعتاد.` });
    }

    // المزامنة تُحسب قبل الفروع: الفروع التي لها تنبيه مزامنة لا تتكرر في سطر «بلا مبيعات»
    const sy = await this.watch.sync(s).catch(() => null);
    const syncBranches = new Set((sy?.alerts ?? []).map((x) => x.branch));
    // الفروع: من باع على غير عادته، ومن لم يبع إطلاقًا وهو يبيع عادةً
    const per = branches.map((b) => {
      const yy = sum((r) => r.bid === b.id && ymd(r.d) === dkey).net;
      const base = sum((r) => r.bid === b.id && weeks.includes(ymd(r.d))).net / 4;
      return { name: b.name, y: yy, base, c: ch(yy, base) };
    }).filter((b) => b.base >= 50000);
    const silent = per.filter((b) => b.y <= 0 && !syncBranches.has(b.name));
    if (silent.length) lines.push({ tone: 'bad', text: `${silent.length === 1 ? 'فرع' : `${silent.length} فروع`} بلا مبيعات أمس رغم أنها تبيع عادةً: ${silent.slice(0, 5).map((b) => b.name).join('، ')}${silent.length > 5 ? '…' : ''}. تحقق من الإغلاق أو اتصال الأجهزة.`, link: '/periods' });
    // وردية مفتوحة من يوم عمل سابق: طلباتها تُنسب ليوم فتحها فتغيب مبيعات اليوم الحالي عن اللوحة
    const stale = await this.prisma.shift.findMany({
      where: {
        closedAt: null, businessDate: { lte: day }, openedAt: { lt: new Date(Date.now() - 12 * 3600_000) },
        branch: { companyId: s.companyId, ...(s.branchIds ? { id: { in: s.branchIds } } : {}) },
      },
      select: { openedAt: true, branch: { select: { name: true } } },
      orderBy: { openedAt: 'asc' },
    });
    if (stale.length) {
      const days = Math.max(1, Math.floor((Date.now() - +stale[0].openedAt) / 86400_000));
      const names = [...new Set(stale.map((x) => x.branch.name))];
      lines.push({
        tone: 'bad',
        text: `${stale.length === 1 ? 'وردية مفتوحة' : `${stale.length} ورديات مفتوحة`} من يوم سابق (منذ ${days === 1 ? 'يوم' : `${days} أيام`}) في ${names.slice(0, 3).join('، ')}. `
          + 'مبيعات اليوم تُسجَّل على يوم الوردية القديمة فلا تظهر في لوحة اليوم؛ أغلقها من الكاشير.',
        link: '/days',
      });
    }
    const moving = per.filter((b) => b.y > 0 && b.c != null && Math.abs(b.c) >= 0.25);
    const down = moving.filter((b) => b.c! < 0).sort((a, b) => a.c! - b.c!).slice(0, 3);
    const up = moving.filter((b) => b.c! > 0).sort((a, b) => b.c! - a.c!).slice(0, 3);
    if (down.length) lines.push({ tone: 'bad', text: `تراجع واضح: ${down.map((b) => `${b.name} (−${pct(Math.abs(b.c!))})`).join('، ')}.` });
    if (up.length) lines.push({ tone: 'good', text: `أداء أعلى من المعتاد: ${up.map((b) => `${b.name} (+${pct(b.c!)})`).join('، ')}.` });

    // المزامنة: بيانات ناقصة تجعل باقي الأرقام مضللة
    if (sy?.alerts.length) {
      const hi = sy.alerts.filter((x) => x.severity === 'high');
      lines.push({
        tone: hi.length ? 'bad' : 'info',
        text: `${sy.alerts.length} تنبيه مزامنة${hi.length ? ` (${hi.length} مهم)` : ''} في ${[...new Set(sy.alerts.map((x) => x.branch))].length} فرع: `
          + [...new Set(sy.alerts.map((x) => x.branch))].slice(0, 4).join('، ') + '.',
        link: '/insights?tab=sync',
      });
    }
    const an = await this.anomalies(s, 7);
    const high = an.findings.filter((f) => f.severity === 'high');
    if (an.findings.length) {
      lines.push({
        tone: high.length ? 'bad' : 'info',
        text: `${an.findings.length} حالة غير معتادة خلال 7 أيام${high.length ? ` (${high.length} مهمة)` : ''}: `
          + an.findings.slice(0, 3).map((f) => `${f.metricLabel} — ${f.name}${f.branch ? ` (${f.branch})` : ''}`).join('؛ ') + '.',
        link: '/insights',
      });
    } else lines.push({ tone: 'good', text: 'لا حالات غير معتادة في الإلغاء والمرتجعات والخصومات وعجز الصندوق خلال 7 أيام.', link: '/insights' });

    const me = await this.menu(s, 30);
    const plow = me.items.filter((i) => i.class === 'PLOWHORSE').sort((a, b) => b.qty - a.qty)[0];
    const dogs = me.items.filter((i) => i.class === 'DOG');
    if (plow) lines.push({ tone: 'info', text: `فرصة تسعير: «${plow.product}» من أكثر أصناف ${plow.category} طلبًا لكن ربح الوحدة أقل من متوسط فئته (${sar(plow.unitMargin)}).`, link: '/insights?tab=menu' });
    if (dogs.length) lines.push({ tone: 'info', text: `${dogs.length} ${dogs.length === 1 ? 'صنف' : 'أصناف'} قليلة الطلب وقليلة الربح خلال 30 يومًا، تستحق المراجعة.`, link: '/insights?tab=menu' });
    if (me.summary.UNKNOWN > 0 && me.summary.UNKNOWN >= me.items.length / 2) lines.push({ tone: 'info', text: `${me.summary.UNKNOWN} صنفًا بلا وصفة بتكلفة، فلا يمكن تقييم ربحها. أكمل الوصفات لتحليل أدق.`, link: '/inventory/recipes' });

    const fr = await this.watch.franchise(s, 28).catch(() => null);
    if (fr?.findings.length) {
      const risk = fr.findings.reduce((t, x) => t + x.atRisk, 0);
      lines.push({
        tone: 'bad',
        text: `${fr.findings.length} ${fr.findings.length === 1 ? 'فرع امتياز يحتاج' : 'فروع امتياز تحتاج'} مراجعة خلال 28 يومًا: ${fr.findings.slice(0, 3).map((x) => x.branch).join('، ')}${risk ? `. أثر محتمل على الرسوم ${Math.round(risk / 100).toLocaleString('en-US')} ر.س` : ''}.`,
        link: '/insights?tab=franchise',
      });
    }
    const mg = await this.watch.margin(s).catch(() => null);
    if (mg?.products.length) {
      const t = mg.products[0];
      lines.push({
        tone: 'bad',
        text: `ارتفعت تكلفة ${mg.products.length} ${mg.products.length === 1 ? 'صنف' : 'أصناف'} بسبب أسعار الموردين؛ أكبرها «${t.product}» (+${Math.round(t.costChange * 100)}%، أثر شهري ${Math.round(t.monthlyImpact / 100).toLocaleString('en-US')} ر.س).`,
        link: '/insights?tab=margin',
      });
    }
    const bm = await this.watch.benchmark(s, 28).catch(() => null);
    if (bm && bm.totalOpportunity >= 100000) {
      const top = bm.branches.filter((b) => b.opportunity > 0).slice(0, 3);
      lines.push({
        tone: 'info',
        text: `لو وصل متوسط الفاتورة في الفروع الأضعف إلى مستوى مثيلاتها لزادت المبيعات نحو ${Math.round(bm.totalOpportunity / 100).toLocaleString('en-US')} ر.س في 28 يومًا (أكبرها: ${top.map((b) => b.name).join('، ')}).`,
        link: '/insights?tab=benchmark',
      });
    }
    return { day: dkey, generatedAt: new Date().toISOString(), lines };
  }
}
