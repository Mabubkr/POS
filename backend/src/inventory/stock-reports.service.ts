import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { dateOnly, dayBounds } from '../org/business-day';
import { sinceSql } from '../auth/scope';

type Since = Record<string, string> | null | undefined;

/** تقارير المخزون التحليلية: حركة الخامات، فروقات الجرد، تحت حد إعادة الطلب، الهدر، الأصناف الراكدة */

const DAY = 86400_000;
/** لحظة مطلقة تُقارَن بأعمدة timestamp (مخزَّنة UTC) بلا تأثر بمنطقة جلسة قاعدة البيانات */
const ts = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
const n = (v: unknown) => Number(v ?? 0);
const money = (v: unknown) => Math.round(n(v));

@Injectable()
export class StockReportsService {
  constructor(private readonly prisma: PrismaService) {}

  /** نطاق الفترة بالوقت الفعلي: من بداية يوم العمل الأول (حسب إعداد المنشأة، 4:00 ص افتراضيًا) إلى بداية ما بعد آخر يوم، لا بأيام UTC */
  private async bounds(companyId: string, from: string, to: string) {
    const co = await this.prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { dayCutoffMinutes: true } });
    return { a: dayBounds(dateOnly(from), co.dayCutoffMinutes).start, b: dayBounds(dateOnly(to), co.dayCutoffMinutes).end };
  }

  /**
   * الفروع المطلوبة، وحركات الفروع التي اشترتها شركة الامتياز من تاريخ الشراء فقط
   * (الأرصدة لا تُقيَّد: المخزون المستلَم مع الفرع صار ملكها).
   */
  private branchSql(branchIds?: string[], since?: Since) {
    const b = branchIds ? Prisma.sql`AND m."branchId" = ANY(${branchIds}::uuid[])` : Prisma.empty;
    return Prisma.sql`${b}${sinceSql(since, 'm."branchId"', 'm."createdAt"')}`;
  }

  /**
   * حركة الخامات: لكل صنف رصيد أول المدة، مجاميع الحركات حسب النوع، ورصيد آخر المدة.
   * الرصيدان من آخر حركة قبل/داخل المدة (qtyAfter)، فيُجمعان عبر الفروع المطلوبة.
   */
  async movementSummary(companyId: string, from: string, to: string, branchIds?: string[], since?: Since) {
    const { a, b } = await this.bounds(companyId, from, to);
    const br = this.branchSql(branchIds);
    const mv = this.branchSql(branchIds, since);
    const balance = (until: Date) => this.prisma.$queryRaw<{ itemId: string; q: Prisma.Decimal; v: Prisma.Decimal }[]>`
      SELECT "itemId"::text AS "itemId", SUM("qtyAfter") AS q, SUM("valueAfter") AS v FROM (
        SELECT DISTINCT ON (m."itemId", m."branchId") m."itemId", m."branchId", m."qtyAfter", m."valueAfter"
        FROM "StockMovement" m
        WHERE m."companyId" = ${companyId}::uuid AND m."createdAt" < ${ts(until)} ${br}
        ORDER BY m."itemId", m."branchId", m."createdAt" DESC, m.id DESC
      ) x GROUP BY 1`;
    const [opening, closing, moves] = await Promise.all([
      balance(a),
      balance(b),
      this.prisma.$queryRaw<{ itemId: string; type: string; q: Prisma.Decimal; v: Prisma.Decimal }[]>`
        SELECT m."itemId"::text AS "itemId", m.type::text AS type, SUM(m.quantity) AS q, SUM(m.value) AS v
        FROM "StockMovement" m
        WHERE m."companyId" = ${companyId}::uuid AND m."createdAt" >= ${ts(a)} AND m."createdAt" < ${ts(b)} ${mv}
        GROUP BY 1, 2`,
    ]);

    type Row = { itemId: string; openingQty: number; openingValue: number; closingQty: number; closingValue: number; types: Record<string, { qty: number; value: number }> };
    const rows = new Map<string, Row>();
    const row = (id: string): Row => {
      let r = rows.get(id);
      if (!r) rows.set(id, (r = { itemId: id, openingQty: 0, openingValue: 0, closingQty: 0, closingValue: 0, types: {} }));
      return r;
    };
    for (const o of opening) { const r = row(o.itemId); r.openingQty = n(o.q); r.openingValue = money(o.v); }
    for (const c of closing) { const r = row(c.itemId); r.closingQty = n(c.q); r.closingValue = money(c.v); }
    for (const m of moves) row(m.itemId).types[m.type] = { qty: n(m.q), value: money(m.v) };

    const items = await this.prisma.inventoryItem.findMany({
      where: { companyId, id: { in: [...rows.keys()] } }, select: { id: true, name: true, group: true, baseUnit: true },
    });
    const meta = new Map(items.map((i) => [i.id, i]));
    const out = [...rows.values()]
      .filter((r) => r.openingQty !== 0 || r.closingQty !== 0 || Object.keys(r.types).length)
      .map((r) => ({ ...r, item: meta.get(r.itemId)?.name ?? '—', group: meta.get(r.itemId)?.group ?? null, baseUnit: meta.get(r.itemId)?.baseUnit ?? '' }))
      .sort((x, y) => x.item.localeCompare(y.item, 'ar'));
    return {
      from, to, rows: out,
      totals: { openingValue: out.reduce((s, r) => s + r.openingValue, 0), closingValue: out.reduce((s, r) => s + r.closingValue, 0) },
    };
  }

  /** فروقات الجرد: تسويات الجرد (COUNT_ADJUST) لكل صنف — السالب نقص والموجب زيادة */
  async countVariance(companyId: string, from: string, to: string, branchIds?: string[], since?: Since) {
    const { a, b } = await this.bounds(companyId, from, to);
    const rows = await this.prisma.$queryRaw<{ itemId: string; branch: string; q: Prisma.Decimal; v: Prisma.Decimal; c: number; last: Date }[]>`
      SELECT m."itemId"::text AS "itemId", br.name AS branch, SUM(m.quantity) AS q, SUM(m.value) AS v, COUNT(*)::int AS c, MAX(m."createdAt") AS last
      FROM "StockMovement" m JOIN "Branch" br ON br.id = m."branchId"
      WHERE m."companyId" = ${companyId}::uuid AND m.type = 'COUNT_ADJUST' AND m."createdAt" >= ${ts(a)} AND m."createdAt" < ${ts(b)} ${this.branchSql(branchIds, since)}
      GROUP BY 1, 2`;
    const items = await this.prisma.inventoryItem.findMany({ where: { companyId, id: { in: rows.map((r) => r.itemId) } }, select: { id: true, name: true, baseUnit: true } });
    const meta = new Map(items.map((i) => [i.id, i]));
    const out = rows
      .map((r) => ({ itemId: r.itemId, item: meta.get(r.itemId)?.name ?? '—', baseUnit: meta.get(r.itemId)?.baseUnit ?? '', branch: r.branch, qty: n(r.q), value: money(r.v), counts: r.c, last: r.last }))
      .sort((x, y) => x.value - y.value); // الأكبر نقصًا أولًا
    return {
      from, to, rows: out,
      shortage: out.filter((r) => r.value < 0).reduce((s, r) => s + r.value, 0),
      surplus: out.filter((r) => r.value > 0).reduce((s, r) => s + r.value, 0),
    };
  }

  /** أصناف تحت حد إعادة الطلب (أو تحت الحد الأدنى للفرع) مع حجم النقص */
  async belowReorder(companyId: string, branchIds?: string[]) {
    const levels = await this.prisma.stockLevel.findMany({
      where: { item: { companyId, isActive: true }, ...(branchIds ? { branchId: { in: branchIds } } : {}) },
      include: { item: { select: { name: true, baseUnit: true, reorderLevel: true, group: true } }, branch: { select: { name: true } } },
    });
    const pars = await this.prisma.parLevel.findMany({
      where: { companyId, ...(branchIds ? { branchId: { in: branchIds } } : {}) }, select: { branchId: true, itemId: true, minQty: true, maxQty: true },
    });
    const par = new Map(pars.map((p) => [`${p.branchId}:${p.itemId}`, p]));
    const rows = levels.flatMap((l) => {
      const q = n(l.quantity);
      const p = par.get(`${l.branchId}:${l.itemId}`);
      // الحد المعتمد: مستوى الفرع إن وُجد، وإلا حد إعادة الطلب العام للصنف
      const min = p ? n(p.minQty) : l.item.reorderLevel != null ? n(l.item.reorderLevel) : null;
      if (min == null || q >= min) return [];
      const target = p ? n(p.maxQty) : min;
      const avg = q > 0 ? n(l.value) / q : n(l.lastCost);
      return [{
        itemId: l.itemId, item: l.item.name, group: l.item.group, baseUnit: l.item.baseUnit, branchId: l.branchId, branch: l.branch.name,
        quantity: q, min, source: p ? 'par' : 'item', shortfall: Math.max(0, target - q), shortfallValue: money(Math.max(0, target - q) * avg),
      }];
    });
    rows.sort((x, y) => y.shortfallValue - x.shortfallValue);
    return { rows, totalShortfallValue: rows.reduce((s, r) => s + r.shortfallValue, 0) };
  }

  /** هدر الخامات: حركات WASTE لكل صنف، ونسبته من إجمالي قيمة الاستهلاك (البيع + الهدر) في المدة */
  async waste(companyId: string, from: string, to: string, branchIds?: string[], since?: Since) {
    const { a, b } = await this.bounds(companyId, from, to);
    const br = this.branchSql(branchIds, since);
    const [byItem, byReason, sold] = await Promise.all([
      this.prisma.$queryRaw<{ itemId: string; q: Prisma.Decimal; v: Prisma.Decimal; c: number }[]>`
        SELECT m."itemId"::text AS "itemId", SUM(m.quantity) AS q, SUM(m.value) AS v, COUNT(*)::int AS c
        FROM "StockMovement" m WHERE m."companyId" = ${companyId}::uuid AND m.type = 'WASTE' AND m."createdAt" >= ${ts(a)} AND m."createdAt" < ${ts(b)} ${br} GROUP BY 1`,
      this.prisma.$queryRaw<{ reason: string; v: Prisma.Decimal; c: number }[]>`
        SELECT COALESCE(NULLIF(TRIM(m.note), ''), 'بلا سبب') AS reason, SUM(m.value) AS v, COUNT(*)::int AS c
        FROM "StockMovement" m WHERE m."companyId" = ${companyId}::uuid AND m.type = 'WASTE' AND m."createdAt" >= ${ts(a)} AND m."createdAt" < ${ts(b)} ${br}
        GROUP BY 1 ORDER BY SUM(m.value) ASC LIMIT 10`,
      this.prisma.$queryRaw<{ v: Prisma.Decimal }[]>`
        SELECT COALESCE(SUM(m.value), 0) AS v FROM "StockMovement" m
        WHERE m."companyId" = ${companyId}::uuid AND m.type IN ('SALE', 'SALE_REVERSAL') AND m."createdAt" >= ${ts(a)} AND m."createdAt" < ${ts(b)} ${br}`,
    ]);
    const items = await this.prisma.inventoryItem.findMany({ where: { companyId, id: { in: byItem.map((r) => r.itemId) } }, select: { id: true, name: true, baseUnit: true } });
    const meta = new Map(items.map((i) => [i.id, i]));
    // القيم في الحركات سالبة للخروج: نعرضها موجبة
    const rows = byItem
      .map((r) => ({ itemId: r.itemId, item: meta.get(r.itemId)?.name ?? '—', baseUnit: meta.get(r.itemId)?.baseUnit ?? '', qty: Math.abs(n(r.q)), value: Math.abs(money(r.v)), entries: r.c }))
      .sort((x, y) => y.value - x.value);
    const wasteValue = rows.reduce((s, r) => s + r.value, 0);
    const consumed = Math.abs(money(sold[0]?.v));
    return {
      from, to, rows, wasteValue, consumedValue: consumed,
      wastePct: consumed + wasteValue > 0 ? Math.round((wasteValue / (consumed + wasteValue)) * 1000) / 10 : 0,
      reasons: byReason.map((r) => ({ reason: r.reason, value: Math.abs(money(r.v)), entries: r.c })),
    };
  }

  /** أصناف لها رصيد ولم يخرج منها شيء (بيع/هدر/تصنيع/تحويل) منذ N يومًا: مال راكد */
  async unused(companyId: string, days: number, branchIds?: string[]) {
    const since = new Date(Date.now() - days * DAY);
    const rows = await this.prisma.$queryRaw<{ itemId: string; branch: string; q: Prisma.Decimal; v: Prisma.Decimal; last: Date | null }[]>`
      SELECT s."itemId"::text AS "itemId", br.name AS branch, s.quantity AS q, s.value AS v,
        (SELECT MAX(m."createdAt") FROM "StockMovement" m
          WHERE m."itemId" = s."itemId" AND m."branchId" = s."branchId"
            AND m.type IN ('SALE', 'WASTE', 'PRODUCTION_OUT', 'TRANSFER_OUT', 'SUPPLY_SALE')) AS last
      FROM "StockLevel" s
      JOIN "InventoryItem" i ON i.id = s."itemId" AND i."companyId" = ${companyId}::uuid AND i."isActive"
      JOIN "Branch" br ON br.id = s."branchId"
      WHERE s.quantity > 0 ${branchIds ? Prisma.sql`AND s."branchId" = ANY(${branchIds}::uuid[])` : Prisma.empty}`;
    const idle = rows.filter((r) => !r.last || r.last < since);
    const items = await this.prisma.inventoryItem.findMany({ where: { companyId, id: { in: idle.map((r) => r.itemId) } }, select: { id: true, name: true, baseUnit: true, group: true } });
    const meta = new Map(items.map((i) => [i.id, i]));
    const out = idle
      .map((r) => ({
        itemId: r.itemId, item: meta.get(r.itemId)?.name ?? '—', group: meta.get(r.itemId)?.group ?? null, baseUnit: meta.get(r.itemId)?.baseUnit ?? '',
        branch: r.branch, quantity: n(r.q), value: money(r.v), lastOut: r.last, idleDays: r.last ? Math.floor((Date.now() - +r.last) / DAY) : null,
      }))
      .sort((x, y) => y.value - x.value);
    return { days, rows: out, totalValue: out.reduce((s, r) => s + r.value, 0) };
  }
}
