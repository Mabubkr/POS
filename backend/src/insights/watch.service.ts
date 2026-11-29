import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { businessDateOf, ymd } from '../org/business-day';
import { aggregateSql, F } from '../reports/engine';
import type { Scope } from './insights.service';
import { certExpiry } from '../zatca/cert-expiry';

/**
 * التحليلات الذكية (الدفعة الثانية):
 *  ١) إنذار المزامنة المبكر  ٢) مراقبة فروع الامتياز  ٣) تآكل الهامش  ٤) مقارنة الفروع المتشابهة  ٥) ربحية القنوات
 * كلها إحصاء على بيانات المنشأة داخل الخادم.
 */

const RIYADH_MS = 3 * 3600_000;
const DAY = 86400_000;
const sar = (h: number) => `${Math.round(h / 100).toLocaleString('en-US')} ر.س`;
const pct = (r: number) => `${(r * 100).toFixed(Math.abs(r) < 0.1 ? 1 : 0)}%`;
const pp = (r: number) => `${Math.round(r * 100)} نقطة`;
const median = (a: number[]) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const ago = (d: Date | null) => {
  if (!d) return 'لم يتصل أبدًا';
  const m = Math.round((Date.now() - +d) / 60000);
  if (m < 60) return `منذ ${m} دقيقة`;
  if (m < 48 * 60) return `منذ ${Math.round(m / 60)} ساعة`;
  return `منذ ${Math.round(m / 1440)} يومًا`;
};

const cache = new Map<string, { at: number; v: unknown }>();
async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.v as T;
  const v = await fn();
  cache.set(key, { at: Date.now(), v });
  if (cache.size > 500) cache.clear();
  return v;
}
const skey = (s: Scope) => `${s.companyId}:${s.branchIds?.join(',') ?? '*'}`;

export interface Alert { severity: 'high' | 'medium'; kind: string; branch: string; device?: string; text: string }

@Injectable()
export class InsightsWatchService {
  constructor(private readonly prisma: PrismaService) {}

  private branchCond(s: Scope, col = Prisma.sql`o."branchId"`) {
    return s.branchIds ? Prisma.sql`AND ${col} = ANY(${s.branchIds}::uuid[])` : Prisma.empty;
  }

  private async cutoff(companyId: string) {
    const co = await this.prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { dayCutoffMinutes: true } });
    const today = businessDateOf(new Date(), co.dayCutoffMinutes);
    return { cutoff: co.dayCutoffMinutes, today };
  }

  private branches(s: Scope) {
    return this.prisma.branch.findMany({
      where: { companyId: s.companyId, isActive: true, status: 'ACTIVE', ...(s.branchIds ? { id: { in: s.branchIds } } : {}) },
      select: { id: true, name: true, ownership: true, regionId: true, franchiseeId: true, region: { select: { name: true } }, franchisee: { select: { name: true, royaltyBp: true } } },
    });
  }

  // ───────────────────────── ١) إنذار المزامنة المبكر ─────────────────────────

  sync(s: Scope) {
    return cached(`sync:${skey(s)}`, 5 * 60_000, () => this.computeSync(s));
  }

  private async computeSync(s: Scope) {
    const { cutoff, today } = await this.cutoff(s.companyId);
    const now = Date.now();
    // الدقائق المنقضية من يوم العمل الحالي (بتوقيت الرياض)
    const elapsed = Math.floor((now + RIYADH_MS - +today) / 60000) - cutoff;
    const nowHour = new Date(now + RIYADH_MS).getUTCHours();
    const from = new Date(+today - 28 * DAY);
    const sameDays = [1, 2, 3, 4].map((w) => ymd(new Date(+today - w * 7 * DAY)));
    const [branches, devices, hours, byNow, gaps] = await Promise.all([
      this.branches(s),
      this.prisma.device.findMany({
        where: { type: 'CASHIER', apiTokenHash: { not: null }, branch: { companyId: s.companyId, isActive: true, status: 'ACTIVE' }, ...(s.branchIds ? { branchId: { in: s.branchIds } } : {}) },
        select: {
          id: true, name: true, branchId: true, lastSeenAt: true, lastSyncAt: true, pendingCount: true, oldestPendingAt: true,
          zatcaStatus: true, zatcaCsidExpires: true, zatcaKeyOnDevice: true,
        },
      }),
      // كم يومًا من نفس اليوم في الأسابيع الأربعة باع الفرع في هذه الساعة؟
      this.prisma.$queryRaw<{ bid: string; days: number }[]>`
        SELECT o."branchId"::text AS bid, COUNT(DISTINCT o."businessDate")::int AS days
        FROM "Order" o
        WHERE o."companyId" = ${s.companyId}::uuid AND o."businessDate" = ANY(${sameDays}::date[])
          AND EXTRACT(HOUR FROM o."createdAt" + interval '3 hours') = ${nowHour} ${this.branchCond(s)}
        GROUP BY 1`,
      // الطلبات حتى هذه اللحظة من يوم العمل: اليوم مقابل متوسط نفس اليوم في الأسابيع الأربعة
      this.prisma.$queryRaw<{ bid: string; today: number; usual: number }[]>`
        SELECT o."branchId"::text AS bid,
          COUNT(*) FILTER (WHERE o."businessDate" = ${ymd(today)}::date)::int AS today,
          (COUNT(*) FILTER (WHERE o."businessDate" = ANY(${sameDays}::date[]) AND
            EXTRACT(EPOCH FROM (o."createdAt" + interval '3 hours' - o."businessDate"::timestamp)) / 60 - ${cutoff} <= ${elapsed}) / 4.0)::float AS usual
        FROM "Order" o
        WHERE o."companyId" = ${s.companyId}::uuid AND o."businessDate" = ANY(${[ymd(today), ...sameDays]}::date[]) ${this.branchCond(s)}
        GROUP BY 1`,
      // أيام هذا الشهر حتى أمس: أيام بلا أي طلب لفرع يبيع عادةً في ذلك اليوم من الأسبوع
      this.prisma.$queryRaw<{ bid: string; d: Date; n: number }[]>`
        SELECT o."branchId"::text AS bid, o."businessDate" AS d, COUNT(*)::int AS n
        FROM "Order" o
        WHERE o."companyId" = ${s.companyId}::uuid AND o."businessDate" BETWEEN ${ymd(from)}::date AND ${ymd(new Date(+today - DAY))}::date ${this.branchCond(s)}
        GROUP BY 1, 2`,
    ]);
    const bName = new Map(branches.map((b) => [b.id, b.name]));
    const openNow = new Map(hours.map((h) => [h.bid, h.days]));
    const alerts: Alert[] = [];

    // أ) طلبات عالقة على الجهاز لم تصل للخادم
    for (const d of devices) {
      if (!bName.has(d.branchId)) continue;
      if (d.pendingCount > 0 && d.oldestPendingAt && now - +d.oldestPendingAt > 2 * 3600_000) {
        const hrs = (now - +d.oldestPendingAt) / 3600_000;
        alerts.push({
          severity: hrs > 24 || d.pendingCount >= 50 ? 'high' : 'medium', kind: 'pending', branch: bName.get(d.branchId)!, device: d.name,
          text: `${d.pendingCount} طلب على الجهاز لم يصل للخادم، أقدمها ${ago(d.oldestPendingAt)}. آخر اتصال ${ago(d.lastSeenAt)}. شغّل الجهاز واتصل بالإنترنت قبل إقفال الشهر.`,
        });
      }
    }
    // ب) جهاز غير متصل والفرع يعمل عادةً في هذه الساعة
    for (const d of devices) {
      if (!bName.has(d.branchId)) continue;
      const usuallyOpen = (openNow.get(d.branchId) ?? 0) >= 3;
      const recentlyUsed = d.lastSeenAt && now - +d.lastSeenAt < 14 * DAY;
      if (usuallyOpen && recentlyUsed && now - +d.lastSeenAt! > 60 * 60_000 && !alerts.some((a) => a.device === d.name && a.branch === bName.get(d.branchId))) {
        alerts.push({
          severity: now - +d.lastSeenAt! > 4 * 3600_000 ? 'high' : 'medium', kind: 'silent', branch: bName.get(d.branchId)!, device: d.name,
          text: `الجهاز غير متصل (آخر اتصال ${ago(d.lastSeenAt)}) والفرع يبيع عادةً في هذه الساعة. ${d.pendingCount ? `عليه ${d.pendingCount} طلب لم يُرسل.` : 'قد يكون مطفأً أو بلا إنترنت.'}`,
        });
      }
    }
    // ج) مبيعات اليوم أقل بكثير من المعتاد حتى الآن
    for (const r of byNow) {
      if (!bName.has(r.bid) || r.usual < 10 || r.today >= r.usual * 0.3) continue;
      if (alerts.some((a) => a.branch === bName.get(r.bid))) continue;
      alerts.push({
        severity: r.today === 0 ? 'high' : 'medium', kind: 'low', branch: bName.get(r.bid)!,
        text: `${r.today} طلبًا حتى الآن مقابل ${Math.round(r.usual)} في المعتاد بهذا الوقت. قد يكون الفرع مغلقًا أو أجهزته لا ترسل البيانات.`,
      });
    }
    // د) أيام بلا بيانات خلال آخر 28 يومًا لفرع يبيع عادةً في ذلك اليوم
    const sold = new Map<string, Map<string, number>>();
    for (const g of gaps) {
      if (!sold.has(g.bid)) sold.set(g.bid, new Map());
      sold.get(g.bid)!.set(ymd(g.d), g.n);
    }
    const missing: { branch: string; days: string[] }[] = [];
    for (const [bid, m] of sold) {
      if (!bName.has(bid)) continue;
      const first = [...m.keys()].sort()[0];
      const days: string[] = [];
      for (let t = +today - DAY; t >= +from && ymd(new Date(t)) >= first; t -= DAY) {
        const d = ymd(new Date(t));
        if (m.has(d)) continue;
        // يبيع عادةً في نفس اليوم من الأسبوع؟
        const same = [1, 2, 3].map((w) => ymd(new Date(t - w * 7 * DAY))).filter((x) => x >= first);
        if (same.length >= 2 && same.every((x) => m.has(x))) days.push(d);
      }
      if (days.length) missing.push({ branch: bName.get(bid)!, days: days.sort() });
    }
    for (const g of missing) {
      alerts.push({
        severity: g.days.length >= 2 ? 'high' : 'medium', kind: 'gap', branch: g.branch,
        text: `لا توجد أي مبيعات في ${g.days.length === 1 ? 'يوم' : `${g.days.length} أيام`}: ${g.days.join('، ')}، رغم أن الفرع يبيع عادةً في هذه الأيام. تأكد قبل إقفال الشهر: إغلاق فعلي أم بيانات لم تصل؟`,
      });
    }
    // هـ) م8: شهادة جهاز الفوترة منتهية أو تنتهي خلال 30 يومًا
    for (const d of devices) {
      if (!bName.has(d.branchId)) continue;
      const c = certExpiry(d, now);
      if (c) alerts.push({ severity: c.level === 'soon' ? 'medium' : 'high', kind: 'cert', branch: bName.get(d.branchId)!, device: d.name, text: c.text });
    }
    alerts.sort((a, b) => (a.severity === b.severity ? a.branch.localeCompare(b.branch, 'ar') : a.severity === 'high' ? -1 : 1));
    return {
      at: new Date().toISOString(),
      devices: { total: devices.length, online: devices.filter((d) => d.lastSeenAt && now - +d.lastSeenAt < 15 * 60_000).length, pending: devices.filter((d) => d.pendingCount > 0).length },
      alerts,
    };
  }

  // ───────────────────────── ٢) مراقبة فروع الامتياز ─────────────────────────

  franchise(s: Scope, days = 28) {
    return cached(`fr:${skey(s)}:${days}`, 30 * 60_000, () => this.computeFranchise(s, days));
  }

  private async computeFranchise(s: Scope, days: number) {
    const { today } = await this.cutoff(s.companyId);
    const to = new Date(+today - DAY);
    const from = new Date(+to - (days - 1) * DAY);
    const prevFrom = new Date(+from - days * DAY);
    const [branches, orders, pays] = await Promise.all([
      this.branches(s),
      this.prisma.$queryRaw<{ bid: string; cur: boolean; net: bigint; paid: number; voided: number; refunds: number; discount: bigint; gross: bigint }[]>`
        SELECT o."branchId"::text AS bid, (o."businessDate" >= ${ymd(from)}::date) AS cur,
          COALESCE(SUM(CASE WHEN o.status = 'REFUNDED' THEN -o.subtotal WHEN o.status = 'PAID' THEN o.subtotal ELSE 0 END), 0)::bigint AS net,
          COUNT(*) FILTER (WHERE o.status = 'PAID')::int AS paid,
          COUNT(*) FILTER (WHERE o.status = 'VOIDED')::int AS voided,
          COUNT(*) FILTER (WHERE o.status = 'REFUNDED')::int AS refunds,
          COALESCE(SUM(o.discount) FILTER (WHERE o.status = 'PAID'), 0)::bigint AS discount,
          COALESCE(SUM(o.subtotal + o.discount) FILTER (WHERE o.status = 'PAID'), 0)::bigint AS gross
        FROM "Order" o
        WHERE o."companyId" = ${s.companyId}::uuid AND o."businessDate" BETWEEN ${ymd(prevFrom)}::date AND ${ymd(to)}::date ${this.branchCond(s)}
        GROUP BY 1, 2`,
      this.prisma.$queryRaw<{ bid: string; cur: boolean; cash: bigint; total: bigint }[]>`
        SELECT o."branchId"::text AS bid, (o."businessDate" >= ${ymd(from)}::date) AS cur,
          COALESCE(SUM(p.amount) FILTER (WHERE p.method = 'CASH'), 0)::bigint AS cash, COALESCE(SUM(p.amount), 0)::bigint AS total
        FROM "Order" o JOIN "Payment" p ON p."orderId" = o.id
        WHERE o."companyId" = ${s.companyId}::uuid AND o.status = 'PAID' AND o."businessDate" BETWEEN ${ymd(prevFrom)}::date AND ${ymd(to)}::date ${this.branchCond(s)}
        GROUP BY 1, 2`,
    ]);
    type M = { net: number; paid: number; voidRate: number; refundRate: number; discRate: number; cash: number | null };
    const metric = (bid: string, cur: boolean): M | null => {
      const o = orders.find((x) => x.bid === bid && x.cur === cur);
      if (!o || o.paid === 0) return null;
      const p = pays.find((x) => x.bid === bid && x.cur === cur);
      return {
        net: Number(o.net), paid: o.paid, voidRate: o.voided / (o.paid + o.voided), refundRate: o.refunds / o.paid,
        discRate: Number(o.gross) ? Number(o.discount) / Number(o.gross) : 0, cash: p && Number(p.total) ? Number(p.cash) / Number(p.total) : null,
      };
    };
    const rows = branches.map((b) => ({ b, cur: metric(b.id, true), prev: metric(b.id, false) })).filter((r) => r.cur && r.cur.paid >= 30);
    const owned = rows.filter((r) => r.b.ownership !== 'FRANCHISE');
    const fr = rows.filter((r) => r.b.ownership === 'FRANCHISE');
    const change = (r: (typeof rows)[number]) => (r.prev && r.prev.net > 0 ? (r.cur!.net - r.prev.net) / r.prev.net : null);
    const ownedChange = owned.map(change).filter((x): x is number => x != null);
    const base = {
      change: ownedChange.length >= 3 ? median(ownedChange) : null,
      cash: owned.length >= 3 ? median(owned.map((r) => r.cur!.cash).filter((x): x is number => x != null)) : null,
      voidRate: owned.length >= 3 ? median(owned.map((r) => r.cur!.voidRate)) : null,
      refundRate: owned.length >= 3 ? median(owned.map((r) => r.cur!.refundRate)) : null,
      discRate: owned.length >= 3 ? median(owned.map((r) => r.cur!.discRate)) : null,
    };
    const findings: { severity: 'high' | 'medium'; branch: string; franchisee: string; signals: string[]; atRisk: number }[] = [];
    for (const r of fr) {
      const c = r.cur!;
      const signals: string[] = [];
      let atRisk = 0;
      let high = false;
      const ch = change(r);
      const market = base.change ?? 0;
      if (ch != null && ch <= market - 0.2 && r.prev!.net - c.net >= 500000) {
        const expected = r.prev!.net * (1 + market);
        const gap = expected - c.net;
        atRisk = Math.round(gap * ((r.b.franchisee?.royaltyBp ?? 0) / 10000));
        signals.push(`المبيعات ${ch < 0 ? 'تراجعت' : 'زادت'} ${pct(Math.abs(ch))} عن الفترة السابقة${base.change != null ? `، بينما ${base.change >= 0 ? 'نمت' : 'تراجعت'} الفروع المملوكة ${pct(Math.abs(base.change))}` : ''} (فرق ${sar(gap)} عن المتوقع${atRisk ? `، أثره على الرسوم ${sar(atRisk)}` : ''})`);
        high = ch <= market - 0.35;
      }
      if (c.cash != null && base.cash != null && c.cash <= base.cash - 0.15) {
        signals.push(`حصة النقد ${pct(c.cash)} مقابل ${pct(base.cash)} في الفروع المملوكة (أقل بـ ${pp(base.cash - c.cash)}) — انخفاض النقد المسجّل قد يعني مبيعات نقدية لم تُسجَّل`);
        high = high || c.cash <= base.cash - 0.25;
      }
      if (c.cash != null && r.prev?.cash != null && c.cash <= r.prev.cash - 0.15) {
        signals.push(`حصة النقد انخفضت من ${pct(r.prev.cash)} إلى ${pct(c.cash)} عن الفترة السابقة`);
      }
      const rate = (k: 'voidRate' | 'refundRate' | 'discRate', label: string, abs: number) => {
        const v = c[k], b = base[k];
        if ((b != null && v >= Math.max(b * 2, abs)) || (b == null && v >= abs * 1.5)) {
          signals.push(`نسبة ${label} ${pct(v)}${b != null ? ` مقابل ${pct(b)} في الفروع المملوكة` : ''}`);
          if (b != null && v >= b * 4) high = true;
        }
      };
      rate('voidRate', 'الإلغاء', 0.03);
      rate('refundRate', 'المرتجعات', 0.02);
      rate('discRate', 'الخصومات', 0.08);
      if (signals.length) findings.push({ severity: high || signals.length >= 2 ? 'high' : 'medium', branch: r.b.name, franchisee: r.b.franchisee?.name ?? '—', signals, atRisk });
    }
    findings.sort((a, b) => (a.severity === b.severity ? b.atRisk - a.atRisk : a.severity === 'high' ? -1 : 1));
    return {
      from: ymd(from), to: ymd(to), days,
      compared: { franchise: fr.length, owned: owned.length },
      baseline: base,
      findings,
      note: owned.length < 3 ? 'عدد الفروع المملوكة ذات البيانات الكافية أقل من 3، فالمقارنة تعتمد على الفترة السابقة للفرع نفسه وحدود ثابتة.' : null,
    };
  }

  // ───────────────────────── ٣) تآكل الهامش ─────────────────────────

  margin(s: Scope) {
    return cached(`mg:${skey(s)}`, 30 * 60_000, () => this.computeMargin(s));
  }

  private async computeMargin(s: Scope) {
    const { today } = await this.cutoff(s.companyId);
    const curFrom = new Date(+today - 30 * DAY);
    const prevFrom = new Date(+today - 120 * DAY);
    // متوسط تكلفة الوحدة الأساسية من فواتير الشراء المرحّلة: آخر 30 يومًا مقابل الـ 90 يومًا قبلها
    const prices = await this.prisma.$queryRaw<{ itemId: string; name: string; unit: string; cur: number | null; prev: number | null }[]>`
      SELECT l."itemId"::text AS "itemId", it.name, it."baseUnit" AS unit,
        (SUM(l."unitCost" * l."baseQty") FILTER (WHERE pi.date >= ${curFrom}) / NULLIF(SUM(l."baseQty") FILTER (WHERE pi.date >= ${curFrom}), 0))::float AS cur,
        (SUM(l."unitCost" * l."baseQty") FILTER (WHERE pi.date < ${curFrom}) / NULLIF(SUM(l."baseQty") FILTER (WHERE pi.date < ${curFrom}), 0))::float AS prev
      FROM "PurchaseInvoiceLine" l JOIN "PurchaseInvoice" pi ON pi.id = l."invoiceId" JOIN "InventoryItem" it ON it.id = l."itemId"
      WHERE pi."companyId" = ${s.companyId}::uuid AND pi.status = 'POSTED' AND pi.date >= ${prevFrom}
      GROUP BY 1, 2, 3`;
    const changed = prices.filter((p) => p.cur != null && p.prev != null && p.prev > 0 && p.cur / p.prev - 1 >= 0.05);
    const items = changed.map((p) => ({ itemId: p.itemId, name: p.name, unit: p.unit, prev: p.prev!, cur: p.cur!, change: p.cur! / p.prev! - 1 }))
      .sort((a, b) => b.change - a.change);
    if (!items.length) return { from: ymd(curFrom), items: [], products: [], purchasesSeen: prices.length };

    const ids = items.map((i) => i.itemId);
    const recipes = await this.prisma.recipeLine.findMany({
      where: { product: { companyId: s.companyId, recipe: { some: { itemId: { in: ids } } } } },
      select: { productId: true, itemId: true, quantity: true, lossPct: true, product: { select: { name: true } } },
    });
    // التكلفة الحالية لكل مادة: متوسط المخزون (نفس مصدر تقارير الربح)
    const avg = await this.prisma.$queryRaw<{ itemId: string; avg: number }[]>`
      SELECT "itemId"::text AS "itemId", (CASE WHEN SUM(quantity) > 0 THEN SUM(value) / SUM(quantity) ELSE MAX("lastCost") END)::float AS avg
      FROM "StockLevel" WHERE "itemId" = ANY(${[...new Set(recipes.map((r) => r.itemId))]}::uuid[]) GROUP BY 1`;
    const avgOf = new Map(avg.map((a) => [a.itemId, a.avg]));
    const chg = new Map(items.map((i) => [i.itemId, i]));
    // سعر البيع الصافي والكمية من مبيعات آخر 30 يومًا (في نطاق فروع المستخدم)
    const f: F = { companyId: s.companyId, from: curFrom, to: new Date(+today - DAY), branchIds: s.branchIds, includeRefunds: true };
    const q = aggregateSql({ fact: 'line', dims: ['productId'], measures: ['qty', 'net'] }, f);
    const sales = new Map((await this.prisma.$queryRaw<Record<string, unknown>[]>(q.sql)).map((r) => [String(r.productId), { qty: Number(r.qty), net: Number(r.net) }]));

    const byProduct = new Map<string, { name: string; before: number; now: number; drivers: string[] }>();
    for (const r of recipes) {
      const qty = Number(r.quantity) * (1 + Number(r.lossPct) / 100);
      const c = chg.get(r.itemId);
      const nowCost = c ? c.cur : avgOf.get(r.itemId) ?? 0;
      const beforeCost = c ? c.prev : nowCost;
      const p = byProduct.get(r.productId) ?? { name: r.product.name, before: 0, now: 0, drivers: [] };
      p.before += qty * beforeCost;
      p.now += qty * nowCost;
      if (c) p.drivers.push(`${c.name} +${pct(c.change)}`);
      byProduct.set(r.productId, p);
    }
    const products = [...byProduct.entries()].map(([id, p]) => {
      const sl = sales.get(id);
      const price = sl && sl.qty > 0 ? sl.net / sl.qty : null;
      const qty = sl?.qty ?? 0;
      const mBefore = price ? (price - p.before) / price : null;
      const mNow = price ? (price - p.now) / price : null;
      // السعر الذي يعيد الهامش السابق، شامل الضريبة ومقرّب لأقرب نصف ريال
      const suggested = mBefore != null && mBefore < 0.95 ? Math.ceil((p.now / (1 - mBefore)) * 1.15 / 50) * 50 : null;
      return {
        productId: id, product: p.name, drivers: p.drivers, unitCostBefore: Math.round(p.before), unitCostNow: Math.round(p.now),
        costChange: p.before > 0 ? p.now / p.before - 1 : 0, unitPrice: price != null ? Math.round(price) : null,
        marginBefore: mBefore, marginNow: mNow, qty30: Math.round(qty), monthlyImpact: Math.round((p.now - p.before) * qty), suggestedPrice: suggested,
      };
    }).filter((p) => p.costChange >= 0.02).sort((a, b) => b.monthlyImpact - a.monthlyImpact);
    return {
      from: ymd(curFrom), purchasesSeen: prices.length,
      items: items.map((i) => ({ ...i, prev: Math.round(i.prev * 100) / 100, cur: Math.round(i.cur * 100) / 100 })),
      products,
    };
  }

  // ───────────────────────── ٤) مقارنة الفروع المتشابهة ─────────────────────────

  benchmark(s: Scope, days = 28) {
    return cached(`bm:${skey(s)}:${days}`, 30 * 60_000, () => this.computeBenchmark(s, days));
  }

  private async computeBenchmark(s: Scope, days: number) {
    const { today } = await this.cutoff(s.companyId);
    const to = new Date(+today - DAY);
    const from = new Date(+to - (days - 1) * DAY);
    const [branches, rows] = await Promise.all([
      this.branches(s),
      this.prisma.$queryRaw<{ bid: string; inv: number; net: bigint; items: bigint; withMods: number; dt: number; dtSec: number | null }[]>`
        WITH o AS (
          SELECT o.id, o."branchId", o.subtotal, o.type, o."startedAt", o."deliveredAt"
          FROM "Order" o
          WHERE o."companyId" = ${s.companyId}::uuid AND o.status = 'PAID'
            AND o."businessDate" BETWEEN ${ymd(from)}::date AND ${ymd(to)}::date ${this.branchCond(s)}
        ), li AS (
          SELECT i."orderId", SUM(i.quantity) AS q,
            BOOL_OR(i.modifiers IS NOT NULL AND jsonb_typeof(i.modifiers) = 'array' AND jsonb_array_length(i.modifiers) > 0) AS mods
          FROM "OrderItem" i WHERE i."orderId" IN (SELECT id FROM o) GROUP BY 1
        )
        SELECT o."branchId"::text AS bid, COUNT(*)::int AS inv, SUM(o.subtotal)::bigint AS net, COALESCE(SUM(li.q), 0)::bigint AS items,
          COUNT(*) FILTER (WHERE li.mods)::int AS "withMods",
          COUNT(*) FILTER (WHERE o.type = 'DRIVE_THRU' AND o."startedAt" IS NOT NULL AND o."deliveredAt" IS NOT NULL)::int AS dt,
          AVG(EXTRACT(EPOCH FROM (o."deliveredAt" - o."startedAt"))) FILTER (WHERE o.type = 'DRIVE_THRU' AND o."startedAt" IS NOT NULL
            AND o."deliveredAt" IS NOT NULL AND o."deliveredAt" > o."startedAt" AND o."deliveredAt" - o."startedAt" < interval '1 hour')::float AS "dtSec"
        FROM o LEFT JOIN li ON li."orderId" = o.id
        GROUP BY 1`,
    ]);
    const stats = rows.map((r) => {
      const b = branches.find((x) => x.id === r.bid);
      return b && r.inv >= 100 ? {
        id: b.id, name: b.name, region: b.region?.name ?? null, regionId: b.regionId, invoices: r.inv, net: Number(r.net),
        ticket: Number(r.net) / r.inv, itemsPerOrder: Number(r.items) / r.inv, attach: r.withMods / r.inv,
        dtSeconds: r.dt >= 50 ? r.dtSec : null, perDay: r.inv / days,
      } : null;
    }).filter((x): x is NonNullable<typeof x> => !!x);
    // المجموعة المماثلة: نفس المنطقة إن كان فيها 4 فروع فأكثر، وإلا كل الفروع؛ ثم نفس شريحة الحجم (أقل من نصف أو أكثر من ضعف الوسيط يُستبعد)
    const peersOf = (x: (typeof stats)[number]) => {
      const region = stats.filter((y) => y.regionId && y.regionId === x.regionId);
      const pool = region.length >= 4 ? region : stats;
      const vol = median(pool.map((y) => y.perDay));
      const sized = pool.filter((y) => y.perDay >= vol / 2 && y.perDay <= vol * 2);
      return { list: sized.length >= 4 ? sized : pool, label: region.length >= 4 ? `فروع ${x.region}` : 'كل الفروع' };
    };
    const out = stats.map((x) => {
      const peers = peersOf(x);
      const others = peers.list.filter((y) => y.id !== x.id);
      const m = {
        ticket: median(others.map((y) => y.ticket)), items: median(others.map((y) => y.itemsPerOrder)), attach: median(others.map((y) => y.attach)),
        dt: median(others.map((y) => y.dtSeconds).filter((v): v is number => v != null)),
      };
      const gaps: string[] = [];
      let opportunity = 0;
      if (others.length >= 3) {
        if (x.ticket < m.ticket * 0.95) {
          opportunity = Math.round((m.ticket - x.ticket) * x.invoices);
          gaps.push(`متوسط الفاتورة ${sar(x.ticket)} مقابل ${sar(m.ticket)}`);
        }
        if (x.itemsPerOrder < m.items * 0.9) gaps.push(`الأصناف في الطلب ${x.itemsPerOrder.toFixed(2)} مقابل ${m.items.toFixed(2)}`);
        if (x.attach < m.attach - 0.08) gaps.push(`الطلبات بإضافات ${pct(x.attach)} مقابل ${pct(m.attach)}`);
        if (x.dtSeconds != null && m.dt && x.dtSeconds > m.dt * 1.2) gaps.push(`وقت خدمة الدرايف ثرو ${Math.round(x.dtSeconds / 60 * 10) / 10} د مقابل ${Math.round(m.dt / 60 * 10) / 10} د`);
      }
      return {
        ...x, ticket: Math.round(x.ticket), peers: peers.label, peerCount: others.length,
        peer: { ticket: Math.round(m.ticket), items: m.items, attach: m.attach, dtSeconds: m.dt || null }, gaps, opportunity,
      };
    }).sort((a, b) => b.opportunity - a.opportunity || b.gaps.length - a.gaps.length);
    return { from: ymd(from), to: ymd(to), days, branches: out, totalOpportunity: out.reduce((t, x) => t + x.opportunity, 0) };
  }

  // ───────────────────────── ٥) ربحية القنوات ─────────────────────────

  channels(s: Scope, days = 30) {
    return cached(`ch:${skey(s)}:${days}`, 30 * 60_000, () => this.computeChannels(s, days));
  }

  private async computeChannels(s: Scope, days: number) {
    const { today } = await this.cutoff(s.companyId);
    const to = new Date(+today - DAY);
    const from = new Date(+to - (days - 1) * DAY);
    const f: F = { companyId: s.companyId, from, to, branchIds: s.branchIds, includeRefunds: true };
    const q = aggregateSql({ fact: 'line', dims: ['typeKey', 'providerId', 'productId', 'product'], measures: ['qty', 'net', 'cost'] }, f);
    const [rows, providers] = await Promise.all([
      this.prisma.$queryRaw<Record<string, unknown>[]>(q.sql),
      this.prisma.deliveryProvider.findMany({ where: { companyId: s.companyId }, select: { id: true, name: true, commissionBp: true } }),
    ]);
    const prov = new Map(providers.map((p) => [p.id, p]));
    const TYPES: Record<string, string> = { DRIVE_THRU: 'درايف ثرو', TAKEAWAY: 'سفري', DINE_IN: 'محلي', DELIVERY: 'توصيل' };
    const chName = (type: string, pid: string | null) => (pid && prov.get(pid) ? prov.get(pid)!.name : TYPES[type] ?? type);
    const lines = rows.map((r) => {
      const pid = r.providerId ? String(r.providerId) : null;
      const net = Number(r.net), cost = Number(r.cost), qty = Number(r.qty);
      const commission = pid ? Math.round(net * ((prov.get(pid)?.commissionBp ?? 0) / 10000)) : 0;
      return { channel: `${r.typeKey}:${pid ?? ''}`, name: chName(String(r.typeKey), pid), productId: String(r.productId), product: String(r.product), qty, net, cost, commission, costed: cost > 0 };
    }).filter((l) => l.qty > 0);
    const chMap = new Map<string, { name: string; net: number; cost: number; commission: number; costedNet: number; bp: number }>();
    for (const l of lines) {
      const c = chMap.get(l.channel) ?? { name: l.name, net: 0, cost: 0, commission: 0, costedNet: 0, bp: 0 };
      c.net += l.net;
      c.commission += l.commission;
      if (l.costed) { c.cost += l.cost; c.costedNet += l.net; }
      chMap.set(l.channel, c);
    }
    const channels = [...chMap.entries()].map(([k, c]) => {
      const pid = k.split(':')[1];
      // الهامش على الأصناف ذات الوصفات فقط حتى لا يضخّمه ما لا تكلفة له
      const margin = c.costedNet ? (c.costedNet - c.cost - c.commission * (c.costedNet / c.net)) / c.costedNet : null;
      return { key: k, name: c.name, net: Math.round(c.net), cost: Math.round(c.cost), commission: c.commission, commissionBp: pid ? prov.get(pid)?.commissionBp ?? 0 : 0, margin, coverage: c.net ? c.costedNet / c.net : 0 };
    }).sort((a, b) => b.net - a.net);
    // أصناف تكاد لا تربح في قناة معيّنة بعد العمولة
    const weak = lines.filter((l) => l.costed && l.qty >= 10).map((l) => {
      const profit = l.net - l.cost - l.commission;
      return { channel: l.name, product: l.product, qty: Math.round(l.qty), unitPrice: Math.round(l.net / l.qty), unitCost: Math.round(l.cost / l.qty), unitCommission: Math.round(l.commission / l.qty), margin: profit / l.net, profit: Math.round(profit) };
    }).filter((w) => w.margin < 0.15).sort((a, b) => a.margin - b.margin).slice(0, 50);
    return { from: ymd(from), to: ymd(to), days, channels, weak, providersWithoutCommission: providers.filter((p) => p.commissionBp === 0).map((p) => p.name) };
  }
}
