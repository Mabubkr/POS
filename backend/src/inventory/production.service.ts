import { sinceOn } from '../common/list-window';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { Fx } from './fx';
import { nextNumber } from './ledger';
import { StockService } from './stock.service';

/**
 * دورة التصنيع (المطبخ المركزي):
 *  1) تخطيط: أمر بكمية مخططة ← المكونات القياسية من وصفة التصنيع (standardQty)
 *  2) توفر المكونات: الرصيد في الفرع، والنقص، وإنشاء أوامر فرعية للمكونات المحضّرة الناقصة (متعدد المستويات)
 *  3) الإكمال: إدخال الاستهلاك الفعلي والكمية الفعلية المنتجة والتكاليف الإضافية ← ترحيل بالتكلفة الفعلية
 *  4) التحليل: نسبة الإنتاجية (الفعلي ÷ المخطط)، وانحراف التكلفة عن القياسي، لكل أمر ولكل صنف
 */
@Injectable()
export class ProductionService {
  constructor(private readonly prisma: PrismaService, private readonly stock: StockService) {}

  private async recipeLines(companyId: string, outputItemId: string, plannedQty: Fx) {
    const item = await this.prisma.inventoryItem.findFirst({
      where: { id: outputItemId, companyId },
      include: { productionOutputs: { include: { lines: true } } },
    });
    if (!item) throw new NotFoundException('الصنف غير موجود');
    if (item.type !== 'PREPARED') throw new BadRequestException('التصنيع للأصناف المُحضّرة فقط');
    const r = item.productionOutputs[0];
    if (!r || !r.lines.length) throw new BadRequestException(`لا توجد وصفة تصنيع لـ "${item.name}" — أضفها من صفحة أصناف المخزون`);
    const scale = plannedQty.div(r.outputQty);
    return { item, lines: r.lines.map((l) => ({ itemId: l.itemId, standardQty: Fx.of(l.quantity).mul(scale) })) };
  }

  async create(companyId: string, userId: string, dto: { branchId: string; date: string; outputItemId: string; plannedQty: string; reason?: string; parentId?: string }) {
    const planned = Fx.of(dto.plannedQty);
    if (!planned.isPos()) throw new BadRequestException('الكمية المخططة يجب أن تكون موجبة');
    const branch = await this.prisma.branch.findFirst({ where: { id: dto.branchId, companyId } });
    if (!branch) throw new BadRequestException('الفرع غير موجود');
    const { lines } = await this.recipeLines(companyId, dto.outputItemId, planned);
    return this.prisma.$transaction(async (tx) => {
      const number = await nextNumber(tx, companyId, 'STOCK_PRODUCTION', 'MO');
      return tx.stockDocument.create({
        data: {
          companyId, number, type: 'PRODUCTION', branchId: dto.branchId, date: new Date(dto.date), reason: dto.reason,
          createdById: userId, outputItemId: dto.outputItemId, plannedQty: planned.toFixed(4), outputQty: planned.toFixed(4),
          parentId: dto.parentId,
          lines: {
            create: lines.map((l) => ({ itemId: l.itemId, standardQty: l.standardQty.toFixed(4), quantity: l.standardQty.toFixed(4) })),
          },
        },
        include: { lines: true },
      });
    });
  }

  async list(companyId: string, q: { status?: string; branchId?: string; from?: string; to?: string; skip?: number; take?: number; since?: Record<string, string> | null }) {
    const docs = await this.prisma.stockDocument.findMany({
      where: {
        companyId, type: 'PRODUCTION',
        ...(q.status === 'DRAFT' || q.status === 'POSTED' ? { status: q.status } : {}),
        ...(q.branchId ? { branchId: q.branchId } : {}),
        ...(q.from || q.to ? { date: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(`${q.to}T23:59:59Z`) } : {}) } } : {}),
        ...sinceOn(q.since),
      },
      orderBy: [{ date: 'desc' }, { number: 'desc' }],
      skip: q.skip ?? 0,
      take: q.take ?? 300,
      include: { lines: true },
    });
    return docs.map((d) => this.shape(d));
  }

  private shape(d: Prisma.StockDocumentGetPayload<{ include: { lines: true } }>) {
    const planned = d.plannedQty ? Fx.of(d.plannedQty) : null;
    const actual = d.outputQty ? Fx.of(d.outputQty) : null;
    const posted = d.status === 'POSTED';
    return {
      ...d,
      plannedQty: d.plannedQty?.toString() ?? null,
      outputQty: d.outputQty?.toString() ?? null,
      yieldPct: posted && planned?.isPos() && actual ? Number(actual.mul(10000).div(planned).round()) / 100 : null,
      unitCost: posted && actual?.isPos() ? Fx.of(d.totalValue).div(actual).toFixed(6) : null,
      variance: posted && d.standardCost != null ? d.totalValue - d.standardCost : null,
      lines: d.lines.map((l) => ({
        ...l, quantity: l.quantity.toString(), standardQty: l.standardQty?.toString() ?? null, systemQty: l.systemQty?.toString() ?? null,
        unitCost: l.unitCost?.toString() ?? null,
      })),
    };
  }

  /** توفر المكونات في الفرع للكميات الحالية في الأمر */
  async availability(companyId: string, id: string) {
    const d = await this.prisma.stockDocument.findFirst({ where: { id, companyId, type: 'PRODUCTION' }, include: { lines: true } });
    if (!d) throw new NotFoundException();
    const ids = d.lines.map((l) => l.itemId);
    const [items, levels] = await Promise.all([
      this.prisma.inventoryItem.findMany({ where: { id: { in: ids } }, include: { productionOutputs: { select: { id: true } } } }),
      this.prisma.stockLevel.findMany({ where: { branchId: d.branchId, itemId: { in: ids } } }),
    ]);
    return d.lines.map((l) => {
      const it = items.find((x) => x.id === l.itemId)!;
      const lv = levels.find((x) => x.itemId === l.itemId);
      const onHand = Fx.of(lv?.quantity ?? 0);
      const need = Fx.of(l.quantity);
      const short = need.sub(onHand);
      const unit = lv && onHand.isPos() ? Fx.of(lv.value).div(onHand) : Fx.of(lv?.lastCost ?? 0);
      return {
        lineId: l.id, itemId: l.itemId, name: it.name, baseUnit: it.baseUnit, type: it.type,
        canProduce: it.type === 'PREPARED' && it.productionOutputs.length > 0,
        required: need.toFixed(4), onHand: onHand.toFixed(4), shortage: short.isPos() ? short.toFixed(4) : '0',
        unitCost: unit.toFixed(6), estCost: unit.mul(need).round(),
      };
    });
  }

  /** أمر فرعي لمكوّن محضّر ناقص (التصنيع متعدد المستويات) */
  async createSubOrder(companyId: string, userId: string, id: string, itemId: string) {
    const av = await this.availability(companyId, id);
    const line = av.find((x) => x.itemId === itemId);
    if (!line) throw new NotFoundException();
    if (!line.canProduce) throw new BadRequestException('هذا المكوّن ليس صنفًا محضّرًا له وصفة تصنيع');
    if (!Fx.of(line.shortage).isPos()) throw new BadRequestException('لا يوجد نقص في هذا المكوّن');
    const parent = await this.prisma.stockDocument.findUniqueOrThrow({ where: { id } });
    return this.create(companyId, userId, {
      branchId: parent.branchId, date: parent.date.toISOString().slice(0, 10), outputItemId: itemId, plannedQty: line.shortage,
      reason: `لأمر التصنيع ${parent.number}`, parentId: parent.id,
    });
  }

  /** إكمال الأمر: الاستهلاك الفعلي + الناتج الفعلي، ثم الترحيل بالتكلفة الفعلية */
  async complete(companyId: string, userId: string, id: string, dto: { outputQty: string; extraCost?: number; reason?: string; lines: { itemId: string; quantity: string }[] }) {
    const d = await this.prisma.stockDocument.findFirst({ where: { id, companyId, type: 'PRODUCTION' }, include: { lines: true } });
    if (!d) throw new NotFoundException();
    if (d.status !== 'DRAFT') throw new BadRequestException('الأمر مكتمل مسبقًا');
    const out = Fx.of(dto.outputQty);
    if (!out.isPos()) throw new BadRequestException('أدخل الكمية الفعلية المنتجة');
    if (dto.lines.some((l) => Fx.of(l.quantity).isNeg())) throw new BadRequestException('كميات الاستهلاك لا تكون سالبة');
    if (dto.lines.some((l) => l.itemId === d.outputItemId)) throw new BadRequestException('لا يكون الصنف مكوّنًا لنفسه');
    const ids = Array.from(new Set(dto.lines.map((l) => l.itemId)));
    const n = await this.prisma.inventoryItem.count({ where: { companyId, id: { in: ids } } });
    if (n !== ids.length) throw new BadRequestException('صنف مخزون غير موجود');

    // دمج: لكل صنف سطر واحد؛ الأسطر القياسية تبقى (ولو بصفر) للمقارنة، والإضافية بدون كمية قياسية
    const actual = new Map<string, Fx>();
    for (const l of dto.lines) actual.set(l.itemId, (actual.get(l.itemId) ?? Fx.ZERO).add(Fx.of(l.quantity)));
    if (![...actual.values()].some((q) => q.isPos())) throw new BadRequestException('أدخل الكميات المستهلكة فعليًا');

    await this.prisma.$transaction(async (tx) => {
      for (const l of d.lines) {
        const q = actual.get(l.itemId) ?? Fx.ZERO;
        if (!l.standardQty && !q.isPos()) await tx.stockDocumentLine.delete({ where: { id: l.id } });
        else await tx.stockDocumentLine.update({ where: { id: l.id }, data: { quantity: q.toFixed(4) } });
        actual.delete(l.itemId);
      }
      for (const [itemId, q] of actual) {
        if (q.isPos()) await tx.stockDocumentLine.create({ data: { documentId: d.id, itemId, quantity: q.toFixed(4) } });
      }
      await tx.stockDocument.update({
        where: { id: d.id },
        data: { outputQty: out.toFixed(4), extraCost: dto.extraCost ?? d.extraCost, reason: dto.reason ?? d.reason },
      });
    });
    await this.stock.postDoc(companyId, userId, id);
    const done = await this.prisma.stockDocument.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    return this.shape(done);
  }

  /** تقرير التصنيع: لكل صنف ناتج، ولكل مكوّن، ولكل أمر */
  async report(companyId: string, from: string, to: string, branchId?: string) {
    const docs = await this.prisma.stockDocument.findMany({
      where: {
        companyId, type: 'PRODUCTION', status: 'POSTED', ...(branchId ? { branchId } : {}),
        date: { gte: new Date(from), lte: new Date(`${to}T23:59:59Z`) },
      },
      include: { lines: true },
      orderBy: { date: 'asc' },
    });
    const itemIds = Array.from(new Set(docs.flatMap((d) => [d.outputItemId!, ...d.lines.map((l) => l.itemId)])));
    const items = await this.prisma.inventoryItem.findMany({ where: { id: { in: itemIds } }, select: { id: true, name: true, baseUnit: true } });
    const nm = (id: string) => items.find((i) => i.id === id);

    const byOutput = new Map<string, { orders: number; planned: Fx; actual: Fx; cost: number; standard: number; hasStd: boolean }>();
    const byInput = new Map<string, { standard: Fx; actual: Fx; value: number }>();
    for (const d of docs) {
      const o = byOutput.get(d.outputItemId!) ?? { orders: 0, planned: Fx.ZERO, actual: Fx.ZERO, cost: 0, standard: 0, hasStd: false };
      o.orders++;
      o.planned = o.planned.add(d.plannedQty ?? d.outputQty ?? 0);
      o.actual = o.actual.add(d.outputQty ?? 0);
      o.cost += d.totalValue;
      if (d.standardCost != null) { o.standard += d.standardCost; o.hasStd = true; } else o.standard += d.totalValue;
      byOutput.set(d.outputItemId!, o);
      const ratio = d.plannedQty && Fx.of(d.plannedQty).isPos() ? Fx.of(d.outputQty ?? 0).div(d.plannedQty) : Fx.of(1);
      for (const l of d.lines) {
        const x = byInput.get(l.itemId) ?? { standard: Fx.ZERO, actual: Fx.ZERO, value: 0 };
        x.standard = x.standard.add(l.standardQty ? Fx.of(l.standardQty).mul(ratio) : 0);
        x.actual = x.actual.add(l.quantity);
        x.value += l.value;
        byInput.set(l.itemId, x);
      }
    }
    const pctOf = (a: Fx, b: Fx) => (b.isPos() ? Number(a.mul(10000).div(b).round()) / 100 : null);
    return {
      totals: {
        orders: docs.length,
        cost: docs.reduce((s, d) => s + d.totalValue, 0),
        variance: docs.reduce((s, d) => s + (d.standardCost != null ? d.totalValue - d.standardCost : 0), 0),
        extraCost: docs.reduce((s, d) => s + d.extraCost, 0),
      },
      byOutput: [...byOutput.entries()].map(([id, o]) => ({
        itemId: id, name: nm(id)?.name ?? '', baseUnit: nm(id)?.baseUnit ?? '', orders: o.orders,
        planned: o.planned.toFixed(4), actual: o.actual.toFixed(4), yieldPct: pctOf(o.actual, o.planned),
        cost: o.cost, unitCost: o.actual.isPos() ? Fx.of(o.cost).div(o.actual).toFixed(6) : null,
        standard: o.standard, variance: o.cost - o.standard,
      })).sort((a, b) => b.cost - a.cost),
      byInput: [...byInput.entries()].map(([id, x]) => ({
        itemId: id, name: nm(id)?.name ?? '', baseUnit: nm(id)?.baseUnit ?? '',
        standard: x.standard.toFixed(4), actual: x.actual.toFixed(4), diff: x.actual.sub(x.standard).toFixed(4),
        diffPct: pctOf(x.actual.sub(x.standard), x.standard), value: x.value,
        diffValue: x.actual.isPos() ? Fx.of(x.value).div(x.actual).mul(x.actual.sub(x.standard)).round() : 0,
      })).sort((a, b) => Math.abs(b.diffValue) - Math.abs(a.diffValue)),
      orders: docs.map((d) => this.shape(d)).reverse(),
    };
  }
}
