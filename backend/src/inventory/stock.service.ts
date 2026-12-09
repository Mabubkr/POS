import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { OrderType, Prisma, StockDocType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { Fx } from './fx';
import { ACCOUNTS, JLine, journal, move, nextNumber } from './ledger';
import { withInterBranchRow } from './trial-balance';

const TX = { timeout: 60_000, maxWait: 10_000 };

/** مكوّن وصفة له بدائل: الخيارات بالترتيب (الأساسي أولًا)، وكمية كل خيار لكل وحدة × عدد الوحدات المباعة */
interface ChoiceGroup { key: string; options: { itemId: string; qty: Fx }[]; mult: number }
/** كمية سطر الوصفة بعد الهدر: الكمية × (1 + نسبة الهدر/100). هي ما يُخصم من المخزون ويدخل في التكلفة */
const withLoss = (r: { quantity: Prisma.Decimal | string; lossPct?: Prisma.Decimal | string | null }) =>
  Fx.of(r.quantity).mul(Fx.of(r.lossPct ?? 0).div(100).add(1));
const PREFIX: Record<StockDocType, string> = { PRODUCTION: 'MO', TRANSFER: 'TR', COUNT: 'SC', WASTE: 'WS', OPENING: 'OB' };

export interface StockDocInput {
  type: StockDocType;
  branchId: string;
  toBranchId?: string;
  date: string;
  reason?: string;
  outputItemId?: string;
  outputQty?: string;
  extraCost?: number;
  lines: { itemId: string; quantity: string; unitCost?: string }[];
}

@Injectable()
export class StockService {
  private readonly log = new Logger('Inventory');
  constructor(private readonly prisma: PrismaService) {}

  // ═════════════ الوصفات ═════════════

  async setRecipe(companyId: string, productId: string, lines: { itemId: string; quantity: string; lossPct?: string; substitutes?: { itemId: string; quantity: string }[] }[]) {
    const p = await this.prisma.product.findFirst({ where: { id: productId, companyId } });
    if (!p) throw new NotFoundException('المنتج غير موجود');
    await this.checkItems(companyId, [...lines.map((l) => l.itemId), ...lines.flatMap((l) => (l.substitutes ?? []).map((s) => s.itemId))]);
    const clean = lines.filter((l) => Fx.of(l.quantity).isPos());
    if (new Set(clean.map((l) => l.itemId)).size !== clean.length) throw new BadRequestException('مكوّن مكرر في الوصفة');
    for (const l of clean) {
      if (l.lossPct != null && l.lossPct !== '' && (Fx.of(l.lossPct).isNeg() || Fx.of(l.lossPct).cmp(1000) > 0)) throw new BadRequestException('نسبة الهدر بين 0 و1000%');
      const subs = (l.substitutes ?? []).filter((s) => Fx.of(s.quantity).isPos());
      if (subs.some((s) => s.itemId === l.itemId)) throw new BadRequestException('البديل لا يكون المكوّن نفسه');
      if (new Set(subs.map((s) => s.itemId)).size !== subs.length) throw new BadRequestException('بديل مكرر لنفس المكوّن');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.recipeLine.deleteMany({ where: { productId } });
      for (const l of clean) {
        const subs = (l.substitutes ?? []).filter((s) => Fx.of(s.quantity).isPos());
        await tx.recipeLine.create({
          data: {
            productId, itemId: l.itemId, quantity: Fx.of(l.quantity).toFixed(4), lossPct: Fx.of(l.lossPct || '0').toFixed(3),
            // الترتيب في القائمة هو الأولوية
            substitutes: subs.length ? { create: subs.map((s, k) => ({ itemId: s.itemId, quantity: Fx.of(s.quantity).toFixed(4), priority: k + 1 })) } : undefined,
          },
        });
      }
    }, TX);
    return this.recipeWithCost(companyId, productId);
  }

  // ───── وصفات الإضافات ─────

  /** متوسط تكلفة الوحدة لكل صنف (كل الفروع)، أو آخر تكلفة إن لم يكن له رصيد */
  private async unitCosts(itemIds: string[]) {
    const levels = await this.prisma.stockLevel.findMany({ where: { itemId: { in: itemIds } } });
    return (itemId: string) => {
      const ls = levels.filter((l) => l.itemId === itemId);
      const qty = ls.reduce((s, l) => s.add(l.quantity), Fx.ZERO);
      const val = ls.reduce((s, l) => s.add(l.value), Fx.ZERO);
      return qty.isPos() ? val.div(qty) : ls.reduce((m, l) => m.max(Fx.of(l.lastCost)), Fx.ZERO);
    };
  }

  /** كل الإضافات مع وصفاتها وتكلفتها الحالية ونسبتها من سعر الإضافة */
  async modifierRecipes(companyId: string) {
    const groups = await this.prisma.modifierGroup.findMany({
      where: { companyId },
      orderBy: { name: 'asc' },
      include: {
        modifiers: { where: { isActive: true }, orderBy: { name: 'asc' }, include: { recipe: { include: { item: true, replaces: true } } } },
        _count: { select: { products: true } },
      },
    });
    const cost = await this.unitCosts(groups.flatMap((g) => g.modifiers.flatMap((m) => m.recipe.map((r) => r.itemId))));
    return groups.flatMap((g) => g.modifiers.map((m) => {
      const lines = m.recipe.map((r) => ({
        itemId: r.itemId, name: r.item.name, baseUnit: r.item.baseUnit, quantity: r.quantity.toString(),
        replacesItemId: r.replacesItemId, replacesName: r.replaces?.name ?? null,
        // تكلفة الاستبدال تعتمد على كمية وصفة كل منتج، فلا تُحسب هنا
        cost: r.replacesItemId ? null : cost(r.itemId).mul(r.quantity).round(),
      }));
      const added = lines.reduce((s, l) => s + (l.cost ?? 0), 0);
      const netPrice = Math.round((m.price * 10000) / 11500);
      return {
        modifierId: m.id, name: m.name, group: g.name, groupId: g.id, products: g._count.products, price: m.price, netPrice, lines, cost: added,
        costPercent: netPrice && lines.some((l) => l.cost != null) ? Math.round((added / netPrice) * 1000) / 10 : null,
      };
    }));
  }

  async setModifierRecipe(companyId: string, modifierId: string, lines: { itemId: string; quantity?: string; replacesItemId?: string | null }[]) {
    const m = await this.prisma.modifier.findFirst({ where: { id: modifierId, group: { companyId } } });
    if (!m) throw new NotFoundException('الإضافة غير موجودة');
    await this.checkItems(companyId, [...lines.map((l) => l.itemId), ...lines.map((l) => l.replacesItemId).filter((x): x is string => !!x)]);
    const clean = lines.filter((l) => l.replacesItemId || Fx.of(l.quantity ?? '0').isPos());
    if (new Set(clean.map((l) => l.itemId)).size !== clean.length) throw new BadRequestException('الصنف مكرر في وصفة الإضافة');
    if (clean.some((l) => l.replacesItemId === l.itemId)) throw new BadRequestException('لا يُستبدل الصنف بنفسه');
    const replaced = clean.map((l) => l.replacesItemId).filter(Boolean);
    if (new Set(replaced).size !== replaced.length) throw new BadRequestException('المكوّن نفسه مستبدَل مرتين');
    await this.prisma.$transaction([
      this.prisma.modifierRecipeLine.deleteMany({ where: { modifierId } }),
      this.prisma.modifierRecipeLine.createMany({
        data: clean.map((l) => ({
          modifierId, itemId: l.itemId, replacesItemId: l.replacesItemId || null,
          quantity: l.replacesItemId ? '0' : Fx.of(l.quantity!).toFixed(4),
        })),
      }),
    ]);
    return { ok: true };
  }

  /** الوصفة مع تكلفتها الحالية (بمتوسط تكلفة الفرع أو متوسط كل الفروع) ونسبة التكلفة من سعر البيع */
  async recipeWithCost(companyId: string, productId: string, branchId?: string) {
    const p = await this.prisma.product.findFirst({
      where: { id: productId, companyId },
      include: { recipe: { include: { item: true, substitutes: { orderBy: { priority: 'asc' }, include: { item: { select: { name: true, baseUnit: true } } } } } } },
    });
    if (!p) throw new NotFoundException();
    const levels = await this.prisma.stockLevel.findMany({
      where: { itemId: { in: p.recipe.map((r) => r.itemId) }, ...(branchId ? { branchId } : {}) },
    });
    const lines = p.recipe.map((r) => {
      const ls = levels.filter((l) => l.itemId === r.itemId);
      const qty = ls.reduce((s, l) => s.add(l.quantity), Fx.ZERO);
      const val = ls.reduce((s, l) => s.add(l.value), Fx.ZERO);
      const last = ls.reduce((m, l) => m.max(Fx.of(l.lastCost)), Fx.ZERO);
      const unit = qty.isPos() ? val.div(qty) : last;
      return {
        itemId: r.itemId, name: r.item.name, baseUnit: r.item.baseUnit, quantity: r.quantity.toString(), lossPct: r.lossPct.toString(), unitCost: unit.toFixed(6),
        cost: unit.mul(withLoss(r)).round(),
        substitutes: r.substitutes.map((s) => ({ itemId: s.itemId, name: s.item.name, baseUnit: s.item.baseUnit, quantity: s.quantity.toString(), priority: s.priority })),
      };
    });
    const cost = lines.reduce((s, l) => s + l.cost, 0);
    const netPrice = Math.round((p.price * 10000) / (10000 + p.taxRateBp)); // سعر البيع قبل الضريبة
    return { productId, name: p.name, price: p.price, netPrice, lines, cost, costPercent: netPrice ? Math.round((cost / netPrice) * 1000) / 10 : null };
  }

  async setProductionRecipe(companyId: string, outputItemId: string, outputQty: string, lines: { itemId: string; quantity: string }[]) {
    const item = await this.prisma.inventoryItem.findFirst({ where: { id: outputItemId, companyId } });
    if (!item) throw new NotFoundException();
    if (item.type !== 'PREPARED') throw new BadRequestException('وصفة التصنيع للأصناف المُحضّرة فقط');
    if (!Fx.of(outputQty).isPos()) throw new BadRequestException('كمية الناتج يجب أن تكون موجبة');
    if (lines.some((l) => l.itemId === outputItemId)) throw new BadRequestException('لا يكون الصنف مكوّنًا لنفسه');
    await this.checkItems(companyId, lines.map((l) => l.itemId));
    return this.prisma.$transaction(async (tx) => {
      await tx.productionRecipe.deleteMany({ where: { outputItemId } });
      return tx.productionRecipe.create({
        data: {
          outputItemId,
          outputQty: Fx.of(outputQty).toFixed(4),
          lines: { create: lines.filter((l) => Fx.of(l.quantity).isPos()).map((l) => ({ itemId: l.itemId, quantity: Fx.of(l.quantity).toFixed(4) })) },
        },
        include: { lines: true },
      });
    });
  }

  private async checkItems(companyId: string, ids: string[]) {
    const n = await this.prisma.inventoryItem.count({ where: { companyId, id: { in: ids } } });
    if (n !== new Set(ids).size) throw new BadRequestException('صنف مخزون غير موجود');
  }

  // ═════════════ مستندات المخزون ═════════════

  async createDoc(companyId: string, userId: string, input: StockDocInput) {
    const branch = await this.prisma.branch.findFirst({ where: { id: input.branchId, companyId } });
    if (!branch) throw new BadRequestException('الفرع غير موجود');
    if (input.type === 'TRANSFER') {
      if (!input.toBranchId || input.toBranchId === input.branchId) throw new BadRequestException('اختر فرعًا مستلمًا مختلفًا');
      const to = await this.prisma.branch.findFirst({ where: { id: input.toBranchId, companyId } });
      if (!to) throw new BadRequestException('الفرع المستلم غير موجود');
    }
    if (input.type === 'PRODUCTION') {
      if (!input.outputItemId || !Fx.of(input.outputQty ?? 0).isPos()) throw new BadRequestException('حدد الصنف الناتج وكميته');
      await this.checkItems(companyId, [input.outputItemId]);
    }
    if (input.type === 'OPENING' && input.lines.some((l) => !Fx.of(l.unitCost ?? 0).isPos())) {
      throw new BadRequestException('الرصيد الافتتاحي يحتاج تكلفة وحدة موجبة لكل صنف');
    }
    const lines = input.lines.filter((l) => input.type === 'COUNT' ? !Fx.of(l.quantity).isNeg() : Fx.of(l.quantity).isPos());
    if (!lines.length) throw new BadRequestException('أضف صنفًا واحدًا على الأقل');
    await this.checkItems(companyId, lines.map((l) => l.itemId));

    return this.prisma.$transaction(async (tx) => {
      const number = await nextNumber(tx, companyId, `STOCK_${input.type}`, PREFIX[input.type]);
      return tx.stockDocument.create({
        data: {
          companyId, number, type: input.type, branchId: input.branchId, toBranchId: input.toBranchId,
          date: new Date(input.date), reason: input.reason, createdById: userId,
          outputItemId: input.outputItemId, outputQty: input.outputQty ? Fx.of(input.outputQty).toFixed(4) : undefined,
          extraCost: input.extraCost ?? 0,
          lines: {
            create: lines.map((l) => ({
              itemId: l.itemId,
              quantity: Fx.of(l.quantity).toFixed(4),
              unitCost: l.unitCost ? Fx.of(l.unitCost).toFixed(6) : undefined,
            })),
          },
        },
        include: { lines: true },
      });
    }, TX);
  }

  async deleteDocDraft(companyId: string, id: string) {
    const d = await this.prisma.stockDocument.findFirst({ where: { id, companyId } });
    if (!d) throw new NotFoundException();
    if (d.status !== 'DRAFT') throw new BadRequestException('المستند المرحّل لا يُحذف');
    await this.prisma.stockDocument.delete({ where: { id } });
    return { deleted: true };
  }

  /** ترحيل مستند مخزون: حركات + قيد متوازن */
  async postDoc(companyId: string, userId: string, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ status: string }[]>`
        SELECT status::text FROM "StockDocument" WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid FOR UPDATE`;
      if (!locked) throw new NotFoundException();
      if (locked.status !== 'DRAFT') throw new BadRequestException('المستند مرحّل مسبقًا');
      const doc = await tx.stockDocument.findUniqueOrThrow({ where: { id }, include: { lines: true } });
      const base = { companyId, refType: doc.type, refId: doc.id, userId };
      const jl: JLine[] = [];
      let total = 0;

      for (const l of doc.lines) {
        const m = { ...base, branchId: doc.branchId, itemId: l.itemId, refLineId: l.id };
        const qty = Fx.of(l.quantity);
        let value = 0;
        if (doc.type === 'OPENING') {
          const exact = qty.mul(l.unitCost!).round();
          const p = (await move(tx, { ...m, type: 'OPENING' }, { kind: 'receive', qty, unitCost: Fx.of(l.unitCost!), exactCounterpart: exact }))!;
          jl.push({ account: '1300', amount: p.inventory, branchId: doc.branchId, itemId: l.itemId });
          jl.push({ account: '5400', amount: p.variance, branchId: doc.branchId });
          jl.push({ account: '3900', amount: -p.counterpart, branchId: doc.branchId });
          value = p.counterpart;
        } else if (doc.type === 'WASTE') {
          const p = (await move(tx, { ...m, type: 'WASTE', note: doc.reason ?? undefined }, { kind: 'issueAvg', qty }))!;
          jl.push({ account: '1300', amount: p.inventory, branchId: doc.branchId, itemId: l.itemId });
          jl.push({ account: '5200', amount: -p.counterpart, branchId: doc.branchId });
          jl.push({ account: '5400', amount: p.variance, branchId: doc.branchId });
          value = -p.inventory;
        } else if (doc.type === 'COUNT') {
          const level = await tx.stockLevel.findUnique({ where: { itemId_branchId: { itemId: l.itemId, branchId: doc.branchId } } });
          await tx.stockDocumentLine.update({ where: { id: l.id }, data: { systemQty: level?.quantity ?? 0 } });
          const p = await move(tx, { ...m, type: 'COUNT_ADJUST' }, { kind: 'adjustTo', counted: qty });
          if (p) {
            jl.push({ account: '1300', amount: p.inventory, branchId: doc.branchId, itemId: l.itemId });
            jl.push({ account: '5300', amount: -p.counterpart, branchId: doc.branchId });
            jl.push({ account: '5400', amount: p.variance, branchId: doc.branchId });
            value = p.inventory;
          }
        } else if (doc.type === 'TRANSFER') {
          // يخرج من المرسل بمتوسطه، ويدخل للمستلم بنفس القيمة تمامًا (لا ربح ولا خسارة)
          const out = (await move(tx, { ...m, type: 'TRANSFER_OUT' }, { kind: 'issueAvg', qty }))!;
          const amount = -out.inventory;
          const inn = (await move(
            tx,
            { ...m, branchId: doc.toBranchId!, type: 'TRANSFER_IN' },
            { kind: 'receive', qty, unitCost: Fx.of(amount).div(qty), exactCounterpart: amount },
          ))!;
          jl.push({ account: '1300', amount: out.inventory, branchId: doc.branchId, itemId: l.itemId });
          jl.push({ account: '1300', amount: inn.inventory, branchId: doc.toBranchId!, itemId: l.itemId });
          jl.push({ account: '5400', amount: inn.variance, branchId: doc.toBranchId! });
          value = amount;
        } else if (doc.type === 'PRODUCTION') {
          // مكوّن قياسي لم يُستهلك فعليًا (كمية صفر) يبقى للمقارنة بدون حركة
          if (qty.isPos()) {
            const p = (await move(tx, { ...m, type: 'PRODUCTION_OUT' }, { kind: 'issueAvg', qty }))!;
            jl.push({ account: '1300', amount: p.inventory, branchId: doc.branchId, itemId: l.itemId });
            value = -p.inventory;
          }
        }
        await tx.stockDocumentLine.update({ where: { id: l.id }, data: { value } });
        total += value;
      }

      if (doc.type === 'PRODUCTION') {
        // تكلفة الناتج = تكلفة المكونات المستهلكة + التكاليف الإضافية
        const outputValue = total + doc.extraCost;
        const outQty = Fx.of(doc.outputQty!);
        const p = (await move(
          tx,
          { ...base, branchId: doc.branchId, itemId: doc.outputItemId!, type: 'PRODUCTION_IN' },
          { kind: 'receive', qty: outQty, unitCost: Fx.of(outputValue).div(outQty), exactCounterpart: outputValue },
        ))!;
        jl.push({ account: '1300', amount: p.inventory, branchId: doc.branchId, itemId: doc.outputItemId! });
        jl.push({ account: '5400', amount: p.variance, branchId: doc.branchId });
        jl.push({ account: '5500', amount: -doc.extraCost, branchId: doc.branchId });
        total = outputValue;

        // التكلفة القياسية للكمية الفعلية: كميات الوصفة (مُعدّلة للناتج الفعلي) × تكلفة الوحدة وقت الإنتاج
        if (doc.plannedQty && Fx.of(doc.plannedQty).isPos()) {
          const ratio = outQty.div(doc.plannedQty);
          const fresh = await tx.stockDocumentLine.findMany({ where: { documentId: doc.id } });
          let standard = Fx.of(doc.extraCost);
          for (const l of fresh) {
            if (!l.standardQty) continue;
            let unit = Fx.of(l.quantity).isPos() ? Fx.of(l.value).div(l.quantity) : null;
            if (!unit) {
              const lv = await tx.stockLevel.findUnique({ where: { itemId_branchId: { itemId: l.itemId, branchId: doc.branchId } } });
              unit = lv && Fx.of(lv.quantity).isPos() ? Fx.of(lv.value).div(lv.quantity) : Fx.of(lv?.lastCost ?? 0);
            }
            standard = standard.add(unit.mul(l.standardQty).mul(ratio));
          }
          await tx.stockDocument.update({ where: { id: doc.id }, data: { standardCost: standard.round() } });
        }
      }

      const labels: Record<StockDocType, string> = { PRODUCTION: 'أمر تصنيع', TRANSFER: 'تحويل مخزون', COUNT: 'جرد', WASTE: 'هالك', OPENING: 'رصيد افتتاحي' };
      await journal(tx, {
        companyId, branchId: doc.branchId, date: doc.date, refType: doc.type, refId: doc.id,
        memo: `${labels[doc.type]} ${doc.number}${doc.reason ? ` — ${doc.reason}` : ''}`,
        lines: jl,
      });
      return tx.stockDocument.update({
        where: { id },
        data: { status: 'POSTED', postedAt: new Date(), postedById: userId, totalValue: total },
        include: { lines: true },
      });
    }, TX);
  }

  // ═════════════ استهلاك المبيعات (من الكاشير) ═════════════

  /** يُستدعى بعد مزامنة طلب: يخصم مكونات الوصفات عند الدفع، ويعيدها بنفس تكلفتها عند الإلغاء. لا يرمي أخطاء. */
  async onOrderSynced(orderId: string) {
    try {
      await this.processOrder(orderId);
    } catch (e) {
      this.log.warn(`order ${orderId}: ${(e as Error).message}`);
    }
  }

  /** نفس onOrderSynced لكنه يرمي عند التعثّر (يعيد المحاولة طابور الطلبات — sync/order-post.service.ts) */
  async processOrder(orderId: string) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, include: { items: true } });
    if (!order) return;
    const consumed = await this.prisma.stockMovement.findMany({ where: { refType: 'ORDER', refId: orderId } });
    const hasSale = consumed.some((m) => m.type === 'SALE');
    const hasReversal = consumed.some((m) => m.type === 'SALE_REVERSAL');

    if (order.status === 'PAID' && !hasSale) await this.consume(order);
    if (order.status === 'VOIDED' && hasSale && !hasReversal) await this.reverse(order.id, order.companyId, order.branchId, consumed, order.businessDate);
    if (order.status === 'REFUNDED' && order.restock && order.refundOfId && !hasReversal) await this.restock(order);
  }

  /**
   * كميات المكونات لأصناف الطلب: وصفة المنتج، ثم ما تغيّره أو تضيفه الإضافات المختارة،
   * ثم التكلفة الإضافية لقناة البيع (استيكر المزوّد، كيس التوصيل…).
   * مكوّن له بدائل في الوصفة يعود «مجموعة اختيار» يُحسم بديلها لاحقًا برصيد الفرع (البيع) أو بما خُصم فعلًا (المرتجع).
   */
  private async needFor(
    items: { productId: string; quantity: number; modifiers?: Prisma.JsonValue | null }[],
    ctx?: { companyId: string; type: OrderType; providerId: string | null },
  ): Promise<{ need: Map<string, Fx>; groups: ChoiceGroup[] }> {
    const modIds = (i: { modifiers?: Prisma.JsonValue | null }) =>
      (Array.isArray(i.modifiers) ? i.modifiers : []).map((m) => (m as { id?: string } | null)?.id).filter((x): x is string => typeof x === 'string');
    const allMods = [...new Set(items.flatMap(modIds))];
    const productIds = [...new Set(items.map((i) => i.productId))];
    const [recipes, modRecipes, rules, parents] = await Promise.all([
      this.prisma.recipeLine.findMany({ where: { productId: { in: productIds } }, include: { substitutes: { orderBy: { priority: 'asc' } } } }),
      allMods.length ? this.prisma.modifierRecipeLine.findMany({ where: { modifierId: { in: allMods } } }) : [],
      ctx ? this.prisma.channelCost.findMany({
        where: { companyId: ctx.companyId, orderType: ctx.type, OR: [{ providerId: null }, ...(ctx.providerId ? [{ providerId: ctx.providerId }] : [])] },
      }) : [],
      ctx ? this.prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, parentId: true } }) : [],
    ]);
    const need = new Map<string, Fx>();
    const groups = new Map<string, ChoiceGroup>();
    if (!recipes.length && !modRecipes.length && !rules.length) return { need, groups: [] };
    const add = (itemId: string, q: Fx) => need.set(itemId, (need.get(itemId) ?? Fx.ZERO).add(q));
    // تجميع الاستهلاك لكل صنف مخزون: وصفة المنتج، ثم ما تغيّره أو تضيفه الإضافات المختارة
    for (const i of items) {
      const mine = recipes.filter((x) => x.productId === i.productId);
      const unit = new Map<string, Fx>(mine.map((r) => [r.itemId, withLoss(r)]));
      const lines = modIds(i).flatMap((id) => modRecipes.filter((l) => l.modifierId === id));
      // الاستبدال أولًا (حليب شوفان بدل العادي بنفس كمية وصفة المنتج)، ثم الإضافات بكمياتها
      for (const l of lines.filter((x) => x.replacesItemId)) {
        const q = unit.get(l.replacesItemId!);
        if (!q) continue; // المنتج لا يحتوي المكوّن المستبدَل، أو استبدلته إضافة أخرى
        unit.delete(l.replacesItemId!);
        unit.set(l.itemId, (unit.get(l.itemId) ?? Fx.ZERO).add(q));
      }
      for (const l of lines.filter((x) => !x.replacesItemId)) unit.set(l.itemId, (unit.get(l.itemId) ?? Fx.ZERO).add(Fx.of(l.quantity)));
      // مكوّن له بدائل ولم تستبدله إضافة: كمية الوصفة تذهب لمجموعة اختيار، وما زادته الإضافات يبقى على الأساسي
      for (const r of mine.filter((x) => x.substitutes.length)) {
        const q = unit.get(r.itemId);
        const base = withLoss(r);
        if (!q || q.cmp(base) < 0) continue;
        const rest = q.sub(base);
        if (rest.isZero()) unit.delete(r.itemId); else unit.set(r.itemId, rest);
        const g = groups.get(r.id) ?? { key: r.id, options: [{ itemId: r.itemId, qty: base }, ...r.substitutes.map((s) => ({ itemId: s.itemId, qty: Fx.of(s.quantity) }))], mult: 0 };
        g.mult += i.quantity;
        groups.set(r.id, g);
      }
      for (const [itemId, q] of unit) add(itemId, q.mul(i.quantity));
    }
    // تكلفة القناة: المنتج نفسه أو منتجه الأب (المقاسات)، أو كل المنتجات إن لم يُحدَّد منتج
    const matches = (ruleProduct: string | null, productId: string) =>
      !ruleProduct || ruleProduct === productId || parents.find((p) => p.id === productId)?.parentId === ruleProduct;
    for (const r of rules) {
      const hit = items.filter((i) => matches(r.productId, i.productId));
      if (!hit.length) continue;
      const units = r.per === 'ORDER' ? 1 : hit.reduce((s, i) => s + i.quantity, 0);
      add(r.itemId, Fx.of(r.quantity).mul(units));
    }
    return { need, groups: [...groups.values()] };
  }

  /**
   * يحسم مجموعات البدائل عند البيع: الأساسي إن كفى رصيد الفرع (بعد ما سيُخصم منه في الطلب نفسه)،
   * وإلا أول بديل يكفي رصيده بالترتيب؛ وإن لم يكفِ شيء فالأساسي.
   */
  private async resolveByStock(tx: Prisma.TransactionClient, branchId: string, need: Map<string, Fx>, groups: ChoiceGroup[]) {
    if (!groups.length) return;
    const ids = [...new Set(groups.flatMap((g) => g.options.map((o) => o.itemId)))];
    const levels = await tx.stockLevel.findMany({ where: { branchId, itemId: { in: ids } }, select: { itemId: true, quantity: true } });
    const onHand = new Map(levels.map((l) => [l.itemId, Fx.of(l.quantity)]));
    for (const g of [...groups].sort((a, b) => (a.key < b.key ? -1 : 1))) {
      const pick = g.options.find((o) => {
        const want = o.qty.mul(g.mult).add(need.get(o.itemId) ?? Fx.ZERO);
        return (onHand.get(o.itemId) ?? Fx.ZERO).cmp(want) >= 0;
      }) ?? g.options[0];
      need.set(pick.itemId, (need.get(pick.itemId) ?? Fx.ZERO).add(pick.qty.mul(g.mult)));
    }
  }

  private async consume(order: {
    id: string; companyId: string; branchId: string; createdAt: Date; businessDate: Date; orderNumber: number; type: OrderType; deliveryProviderId: string | null;
    items: { productId: string; quantity: number; modifiers?: Prisma.JsonValue | null }[];
  }) {
    const { need, groups } = await this.needFor(order.items, { companyId: order.companyId, type: order.type, providerId: order.deliveryProviderId });
    if (!need.size && !groups.length) return;
    await this.prisma.$transaction(async (tx) => {
      // قفل على الطلب: المزامنة والمعالجة الدورية قد تصلان له معًا — الثانية تنتظر ثم تجده مخصومًا فتتجاوزه
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'order:' + order.id}))`;
      if (await tx.stockMovement.count({ where: { refType: 'ORDER', refId: order.id, type: 'SALE' } })) return;
      await this.resolveByStock(tx, order.branchId, need, groups);
      const jl: JLine[] = [];
      // ترتيب ثابت للأصناف يمنع الجمود بين طلبين يخصمان نفس الأصناف في نفس اللحظة
      for (const [itemId, qty] of [...need].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const p = (await move(
          tx,
          { companyId: order.companyId, branchId: order.branchId, itemId, type: 'SALE', refType: 'ORDER', refId: order.id },
          { kind: 'issueAvg', qty },
        ))!;
        jl.push({ account: '1300', amount: p.inventory, branchId: order.branchId, itemId });
        jl.push({ account: '5100', amount: -p.counterpart, branchId: order.branchId });
      }
      await journal(tx, {
        // يوم عمل الطلب (لا وقت إنشائه): تكلفة طلب 3:30 ص تتبع يوم المبيعات نفسه في التقارير
        companyId: order.companyId, branchId: order.branchId, date: order.businessDate, refType: 'ORDER', refId: order.id,
        memo: `تكلفة مبيعات الطلب ${order.orderNumber}`, lines: jl,
      });
    }, TX);
  }

  private async reverse(orderId: string, companyId: string, branchId: string, consumed: { itemId: string; quantity: Prisma.Decimal; value: Prisma.Decimal; type: string }[], businessDate: Date) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'order:' + orderId}))`;
      if (await tx.stockMovement.count({ where: { refType: 'ORDER', refId: orderId, type: 'SALE_REVERSAL' } })) return;
      const jl: JLine[] = [];
      for (const m of consumed.filter((x) => x.type === 'SALE').sort((a, b) => (a.itemId < b.itemId ? -1 : 1))) {
        const qty = Fx.of(m.quantity).abs();
        const amount = Fx.of(m.value).abs().round();
        const p = (await move(
          tx,
          { companyId, branchId, itemId: m.itemId, type: 'SALE_REVERSAL', refType: 'ORDER', refId: orderId },
          { kind: 'receive', qty, unitCost: Fx.of(amount).div(qty), exactCounterpart: amount },
        ))!;
        jl.push({ account: '1300', amount: p.inventory, branchId, itemId: m.itemId });
        jl.push({ account: '5400', amount: p.variance, branchId });
        jl.push({ account: '5100', amount: -amount, branchId });
      }
      // يوم عمل الطلب الملغى: تكلفته وعكسها في اليوم نفسه، كما يُستبعد الطلب من مبيعات يومه
      await journal(tx, { companyId, branchId, date: businessDate, refType: 'ORDER', refId: orderId, memo: 'إلغاء طلب: إعادة المكونات', lines: jl });
    }, TX);
  }

  /**
   * مرتجع مع «إعادة للمخزون» (منتج مغلّف لم يُستهلك): تعود مكونات الأصناف المرتجعة
   * بنفس تكلفة خصمها في الطلب الأصلي، فتنخفض تكلفة المبيعات بقدرها.
   */
  private async restock(order: {
    id: string; companyId: string; branchId: string; businessDate: Date; orderNumber: number; refundOfId: string | null;
    items: { productId: string; quantity: number; modifiers?: Prisma.JsonValue | null }[];
  }) {
    // بلا تكلفة القناة: الاستيكر والكيس استُهلكا ولا يعودان للمخزون مع المنتج المرتجع
    const { need, groups } = await this.needFor(order.items);
    if (!need.size && !groups.length) return;
    const sold = await this.prisma.stockMovement.findMany({ where: { refType: 'ORDER', refId: order.refundOfId!, type: 'SALE' } });
    // البدائل: يعود ما خُصم فعلًا في الطلب الأصلي (الأساسي أو البديل)، وإلا الأساسي
    for (const g of groups) {
      const pick = g.options.find((o) => sold.some((m) => m.itemId === o.itemId)) ?? g.options[0];
      need.set(pick.itemId, (need.get(pick.itemId) ?? Fx.ZERO).add(pick.qty.mul(g.mult)));
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'order:' + order.id}))`;
      if (await tx.stockMovement.count({ where: { refType: 'ORDER', refId: order.id, type: 'SALE_REVERSAL' } })) return;
      const jl: JLine[] = [];
      for (const [itemId, qty] of [...need].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const orig = sold.find((m) => m.itemId === itemId);
        // تكلفة الوحدة كما خُصمت في الطلب الأصلي، وإلا متوسط الفرع الحالي
        let unitCost = orig && !Fx.of(orig.quantity).isZero() ? Fx.of(orig.value).div(Fx.of(orig.quantity)).abs() : null;
        if (!unitCost) {
          const lvl = await tx.stockLevel.findUnique({ where: { itemId_branchId: { itemId, branchId: order.branchId } } });
          unitCost = lvl && Fx.of(lvl.quantity).isPos() ? Fx.of(lvl.value).div(Fx.of(lvl.quantity)) : Fx.of(lvl?.lastCost ?? 0);
        }
        const amount = unitCost.mul(qty).round();
        const p = (await move(
          tx,
          { companyId: order.companyId, branchId: order.branchId, itemId, type: 'SALE_REVERSAL', refType: 'ORDER', refId: order.id },
          { kind: 'receive', qty, unitCost, exactCounterpart: amount },
        ))!;
        jl.push({ account: '1300', amount: p.inventory, branchId: order.branchId, itemId });
        jl.push({ account: '5400', amount: p.variance, branchId: order.branchId });
        jl.push({ account: '5100', amount: -amount, branchId: order.branchId });
      }
      // يوم عمل المرتجع نفسه (يوم ظهوره في تقارير المبيعات)
      await journal(tx, { companyId: order.companyId, branchId: order.branchId, date: order.businessDate, refType: 'ORDER', refId: order.id, memo: `مرتجع الطلب ${order.orderNumber}: إعادة للمخزون`, lines: jl });
    }, TX);
  }

  /** طلبات مدفوعة لم يُخصم مخزونها (تعثّر سابق) — يُستدعى دوريًا */
  async backfillConsumption() {
    // آخر 3 أيام لكل منشأة لها وصفات (فهرس companyId, createdAt): لا يمر على ملايين الطلبات القديمة
    const since = new Date(Date.now() - 3 * 86400_000);
    const companies = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT DISTINCT p."companyId" AS id FROM "RecipeLine" r JOIN "Product" p ON p.id = r."productId"
      UNION SELECT DISTINCT g."companyId" FROM "ModifierRecipeLine" mr JOIN "Modifier" m ON m.id = mr."modifierId" JOIN "ModifierGroup" g ON g.id = m."groupId"
      UNION SELECT DISTINCT "companyId" FROM "ChannelCost"`;
    for (const c of companies) {
      const orders = await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT o.id FROM "Order" o
        WHERE o."companyId" = ${c.id}::uuid AND o."createdAt" >= ${since} AND o.status = 'PAID' AND o."importedFrom" IS NULL
          AND (EXISTS (SELECT 1 FROM "OrderItem" oi JOIN "RecipeLine" r ON r."productId" = oi."productId" WHERE oi."orderId" = o.id)
            -- أو طلب فيه إضافة لها وصفة (المنتج نفسه قد يكون بلا وصفة)
            OR EXISTS (SELECT 1 FROM "OrderItem" oi, jsonb_array_elements(CASE WHEN jsonb_typeof(oi.modifiers) = 'array' THEN oi.modifiers ELSE '[]'::jsonb END) e
                       JOIN "ModifierRecipeLine" mr ON mr."modifierId"::text = e->>'id' WHERE oi."orderId" = o.id)
            -- أو تكلفة قناة لنوع هذا الطلب
            OR EXISTS (SELECT 1 FROM "ChannelCost" cc WHERE cc."companyId" = o."companyId" AND cc."orderType" = o.type))
          AND NOT EXISTS (SELECT 1 FROM "StockMovement" m WHERE m."refType" = 'ORDER' AND m."refId" = o.id)
        ORDER BY o."createdAt" LIMIT 200`;
      for (const o of orders) await this.onOrderSynced(o.id);
      // مرتجعات «للمخزون» لم تُعَد مكوناتها بعد
      const refunds = await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT o.id FROM "Order" o
        WHERE o."companyId" = ${c.id}::uuid AND o."createdAt" >= ${since} AND o.status = 'REFUNDED' AND o.restock = true
          AND NOT EXISTS (SELECT 1 FROM "StockMovement" m WHERE m."refType" = 'ORDER' AND m."refId" = o.id)
        ORDER BY o."createdAt" LIMIT 100`;
      for (const o of refunds) await this.onOrderSynced(o.id);
    }
  }

  // ═════════════ التقارير ═════════════

  /** تقييم المخزون: الكمية والمتوسط والقيمة لكل صنف في كل فرع */
  async valuation(companyId: string, branchId?: string) {
    const levels = await this.prisma.stockLevel.findMany({
      where: { item: { companyId }, ...(branchId ? { branchId } : {}) },
      include: { item: true, branch: { select: { name: true } } },
      orderBy: [{ item: { name: 'asc' } }],
    });
    const rows = levels.map((l) => {
      const q = Fx.of(l.quantity);
      return {
        itemId: l.itemId, item: l.item.name, group: l.item.group, baseUnit: l.item.baseUnit, branchId: l.branchId, branch: l.branch.name,
        quantity: q.toFixed(4), avgCost: (q.isPos() ? Fx.of(l.value).div(q) : Fx.of(l.lastCost)).toFixed(6),
        value: Fx.of(l.value).round(),
        belowReorder: l.item.reorderLevel != null && q.cmp(l.item.reorderLevel) < 0,
      };
    });
    return { rows, total: rows.reduce((s, r) => s + r.value, 0) };
  }

  /** كرت الصنف: كل الحركات مع الرصيد بعد كل حركة */
  async itemCard(companyId: string, itemId: string, branchId: string, from?: string, to?: string) {
    const item = await this.prisma.inventoryItem.findFirst({ where: { id: itemId, companyId } });
    if (!item) throw new NotFoundException();
    const movements = await this.prisma.stockMovement.findMany({
      where: {
        itemId, branchId,
        ...(from || to ? { createdAt: { ...(from ? { gte: new Date(from) } : {}), ...(to ? { lt: new Date(new Date(to).getTime() + 86400_000) } : {}) } } : {}),
      },
      orderBy: { createdAt: 'asc' },
      take: 2000,
    });
    return {
      item: { id: item.id, name: item.name, baseUnit: item.baseUnit },
      movements: movements.map((m) => ({
        id: m.id, date: m.createdAt, type: m.type, refType: m.refType, refId: m.refId, note: m.note,
        quantity: m.quantity.toString(), unitCost: m.unitCost.toString(), value: Fx.of(m.value).round(),
        qtyAfter: m.qtyAfter.toString(), valueAfter: Fx.of(m.valueAfter).round(),
        avgAfter: Fx.of(m.qtyAfter).isPos() ? Fx.of(m.valueAfter).div(m.qtyAfter).toFixed(6) : null,
      })),
    };
  }

  /** ميزان المراجعة لحسابات المخزون والمشتريات خلال فترة */
  async trialBalance(companyId: string, from?: string, to?: string, branchId?: string) {
    const rows = await this.prisma.journalLine.groupBy({
      by: ['account'],
      where: {
        entry: {
          companyId,
          ...(from || to ? { date: { ...(from ? { gte: new Date(from) } : {}), ...(to ? { lt: new Date(new Date(to).getTime() + 86400_000) } : {}) } } : {}),
        },
        ...(branchId ? { branchId } : {}),
      },
      _sum: { debit: true, credit: true },
      orderBy: { account: 'asc' },
    });
    const out = rows.map((r) => {
      const d = Fx.of(r._sum.debit ?? 0).round();
      const c = Fx.of(r._sum.credit ?? 0).round();
      return { account: r.account, name: ACCOUNTS[r.account] ?? r.account, debit: d, credit: c, balance: d - c };
    });
    // الإجماليات من المجاميع الدقيقة ثم تقريب واحد: تقريب كل حساب وحده قد يُظهر قيدًا متوازنًا «غير متوازن» بهللة
    const total = (k: 'debit' | 'credit') => rows.reduce((s, r) => s.add(r._sum[k] ?? 0), Fx.ZERO).round();
    const totalDebit = total('debit'), totalCredit = total('credit');
    // ميزان فرع واحد: التحويل بين فرعين يظهر منه جانب واحد، فنوازنه على «مخزون بالطريق» (SCRUM-6)
    if (branchId && totalDebit !== totalCredit) return withInterBranchRow(out);
    return { rows: out, totalDebit, totalCredit };
  }

  /** دفتر اليومية */
  async journalList(companyId: string, page = 1) {
    const take = 50;
    const [total, rows] = await Promise.all([
      this.prisma.journalEntry.count({ where: { companyId } }),
      this.prisma.journalEntry.findMany({
        where: { companyId }, orderBy: { date: 'desc' }, skip: (page - 1) * take, take, include: { lines: true },
      }),
    ]);
    return {
      total,
      rows: rows.map((e) => ({
        ...e,
        lines: e.lines.map((l) => ({ ...l, name: ACCOUNTS[l.account] ?? l.account, debit: Fx.of(l.debit).round(), credit: Fx.of(l.credit).round() })),
      })),
    };
  }
}
