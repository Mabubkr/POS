import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { Fx } from './fx';
import { journal, move, nextNumber } from './ledger';
import { computeInvoice, computeReturnLine } from './purchase-calc';

export interface InvoiceInput {
  branchId: string;
  supplierId: string;
  supplierInvoiceNo?: string;
  date: string;
  discount?: number;
  otherCharges?: number;
  chargesVat?: number;
  notes?: string;
  lines: { itemId: string; quantity: string; unit: 'BASE' | 'PURCHASE'; unitPrice: string; lineDiscount?: number; taxRateBp?: number; poLineId?: string | null; expiryDate?: string | null }[];
}

const TX = { timeout: 60_000, maxWait: 10_000 };

@Injectable()
export class PurchasesService {
  constructor(private readonly prisma: PrismaService) {}

  // ═════════════ فواتير المشتريات ═════════════

  /** يحسب الأسطر من بيانات الأصناف (الوحدة ومعامل التحويل) */
  private async buildLines(companyId: string, input: InvoiceInput) {
    const items = await this.prisma.inventoryItem.findMany({
      where: { companyId, id: { in: input.lines.map((l) => l.itemId) } },
    });
    const byId = new Map(items.map((i) => [i.id, i]));
    const raw = input.lines.map((l, i) => {
      const item = byId.get(l.itemId);
      if (!item) throw new BadRequestException(`السطر ${i + 1}: الصنف غير موجود`);
      const usePurchase = l.unit === 'PURCHASE' && item.purchaseUnit;
      return {
        itemId: item.id,
        unit: usePurchase ? item.purchaseUnit! : item.baseUnit,
        factor: usePurchase ? item.purchaseFactor.toString() : '1',
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        lineDiscount: l.lineDiscount ?? 0,
        taxRateBp: l.taxRateBp ?? 1500,
        poLineId: l.poLineId || null,
        expiryDate: l.expiryDate ? new Date(`${l.expiryDate.slice(0, 10)}T00:00:00Z`) : null,
      };
    });
    await this.checkPoLines(companyId, input.branchId, raw);
    let calc;
    try {
      calc = computeInvoice(raw, input.discount ?? 0, input.otherCharges ?? 0, input.chargesVat ?? 0);
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
    const lines = raw.map((r, i) => ({
      itemId: r.itemId,
      quantity: Fx.of(r.quantity).toFixed(4),
      unit: r.unit,
      factor: Fx.of(r.factor).toFixed(4),
      baseQty: calc.lines[i].baseQty.toFixed(4),
      unitPrice: Fx.of(r.unitPrice).toFixed(6),
      lineDiscount: r.lineDiscount,
      taxRateBp: r.taxRateBp,
      lineNet: calc.lines[i].lineNet,
      allocDiscount: calc.lines[i].allocDiscount,
      allocCharges: calc.lines[i].allocCharges,
      vatAmount: calc.lines[i].vatAmount,
      landedCost: calc.lines[i].landedCost,
      unitCost: calc.lines[i].unitCost.toFixed(6),
      poLineId: r.poLineId,
      expiryDate: r.expiryDate,
    }));
    return { lines, subtotal: calc.subtotal, vatAmount: calc.vatAmount, total: calc.total };
  }

  /** سطر من أمر شراء مستلم: نفس الصنف والفرع، والكمية المستلمة نفسها، ولم يُفوتر بعد */
  private async checkPoLines(companyId: string, branchId: string, raw: { itemId: string; quantity: string; factor: string; poLineId: string | null }[]) {
    const ids = raw.map((r) => r.poLineId).filter((x): x is string => !!x);
    if (!ids.length) return;
    if (new Set(ids).size !== ids.length) throw new BadRequestException('سطر أمر الشراء مكرر في الفاتورة');
    const po = await this.prisma.purchaseOrderLine.findMany({ where: { id: { in: ids }, order: { companyId } } });
    for (const r of raw.filter((x) => x.poLineId)) {
      const l = po.find((x) => x.id === r.poLineId);
      if (!l || l.branchId !== branchId || l.itemId !== r.itemId) throw new BadRequestException('سطر أمر شراء لا يطابق الفاتورة');
      if (l.receivedQty == null) throw new BadRequestException('سطر أمر الشراء لم يُستلم بعد');
      if (l.invoiceLineId) throw new BadRequestException('سطر أمر الشراء مُفوتر مسبقًا');
      if (Fx.of(r.quantity).mul(r.factor).cmp(l.receivedQty) !== 0) throw new BadRequestException('كمية سطر أمر الشراء في الفاتورة هي المستلمة في الفرع');
    }
  }

  private async checkRefs(companyId: string, branchId: string, supplierId: string) {
    const [b, s] = await Promise.all([
      this.prisma.branch.findFirst({ where: { id: branchId, companyId } }),
      this.prisma.supplier.findFirst({ where: { id: supplierId, companyId } }),
    ]);
    if (!b) throw new BadRequestException('الفرع غير موجود');
    if (!s) throw new BadRequestException('المورد غير موجود');
  }

  async createInvoice(companyId: string, userId: string, input: InvoiceInput) {
    await this.checkRefs(companyId, input.branchId, input.supplierId);
    const built = await this.buildLines(companyId, input);
    return this.prisma.$transaction(async (tx) => {
      const number = await nextNumber(tx, companyId, 'PURCHASE_INVOICE', 'PI');
      return tx.purchaseInvoice.create({
        data: {
          companyId, number, branchId: input.branchId, supplierId: input.supplierId,
          supplierInvoiceNo: input.supplierInvoiceNo, date: new Date(input.date), notes: input.notes,
          discount: input.discount ?? 0, otherCharges: input.otherCharges ?? 0, chargesVat: input.chargesVat ?? 0,
          subtotal: built.subtotal, vatAmount: built.vatAmount, total: built.total, createdById: userId,
          lines: { create: built.lines },
        },
        include: { lines: true },
      });
    }, TX);
  }

  async updateInvoice(companyId: string, id: string, input: InvoiceInput) {
    const inv = await this.prisma.purchaseInvoice.findFirst({ where: { id, companyId } });
    if (!inv) throw new NotFoundException();
    if (inv.status !== 'DRAFT') throw new BadRequestException('لا يمكن تعديل فاتورة مرحّلة — استخدم مرتجع المشتريات');
    await this.checkRefs(companyId, input.branchId, input.supplierId);
    // مسودة من أمر شراء: الشاشة لا تحمل رابط السطر بالأمر، فيبقى الرابط بالصنف (لكل صنف سطر واحد في الفرع)
    const old = await this.prisma.purchaseInvoiceLine.findMany({ where: { invoiceId: id, poLineId: { not: null } }, select: { itemId: true, poLineId: true } });
    if (old.length) {
      input = { ...input, lines: input.lines.map((l) => (l.poLineId ? l : { ...l, poLineId: old.find((o) => o.itemId === l.itemId)?.poLineId ?? null })) };
    }
    const built = await this.buildLines(companyId, input);
    return this.prisma.$transaction(async (tx) => {
      await tx.purchaseInvoiceLine.deleteMany({ where: { invoiceId: id } });
      return tx.purchaseInvoice.update({
        where: { id },
        data: {
          branchId: input.branchId, supplierId: input.supplierId, supplierInvoiceNo: input.supplierInvoiceNo,
          date: new Date(input.date), notes: input.notes,
          discount: input.discount ?? 0, otherCharges: input.otherCharges ?? 0, chargesVat: input.chargesVat ?? 0,
          subtotal: built.subtotal, vatAmount: built.vatAmount, total: built.total,
          lines: { create: built.lines },
        },
        include: { lines: true },
      });
    }, TX);
  }

  async deleteDraft(companyId: string, id: string) {
    const inv = await this.prisma.purchaseInvoice.findFirst({ where: { id, companyId } });
    if (!inv) throw new NotFoundException();
    if (inv.status !== 'DRAFT') throw new BadRequestException('الفاتورة المرحّلة لا تُحذف');
    await this.prisma.purchaseInvoice.delete({ where: { id } });
    return { deleted: true };
  }

  /**
   * ترحيل الفاتورة: كل سطر يدخل المخزون بتكلفته الداخلة (يُحدّث المتوسط المرجّح)،
   * والقيد: مدين المخزون + مدين ضريبة المدخلات / دائن المورد.
   */
  async postInvoice(companyId: string, userId: string, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ status: string }[]>`
        SELECT status::text FROM "PurchaseInvoice" WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid FOR UPDATE`;
      if (!locked) throw new NotFoundException();
      if (locked.status !== 'DRAFT') throw new BadRequestException('الفاتورة مرحّلة مسبقًا');
      const inv = await tx.purchaseInvoice.findUniqueOrThrow({ where: { id }, include: { lines: true, supplier: true } });

      const jl: { account: string; amount: number; branchId?: string; supplierId?: string; itemId?: string }[] = [];
      for (const l of inv.lines) {
        if (l.poLineId) {
          // استُلم في الفرع ودخل المخزون بسعر الأمر: الفاتورة تُقفل «بانتظار الفاتورة»، والفرق فرق سعر
          const po = await tx.purchaseOrderLine.findUniqueOrThrow({ where: { id: l.poLineId } });
          if (po.invoiceLineId) throw new BadRequestException('سطر أمر الشراء مُفوتر مسبقًا');
          if (po.priceStatus === 'PENDING') throw new BadRequestException('في الفاتورة صنف سعر استلامه بانتظار الاعتماد؛ اعتمده أو ارفضه من صفحة أوامر الشراء أولًا');
          jl.push({ account: '2150', amount: po.receivedValue, branchId: inv.branchId, supplierId: inv.supplierId });
          jl.push({ account: '5400', amount: l.landedCost - po.receivedValue, branchId: inv.branchId, itemId: l.itemId });
          await tx.purchaseOrderLine.update({ where: { id: po.id }, data: { invoiceLineId: l.id } });
          continue;
        }
        const p = (await move(
          tx,
          { companyId, branchId: inv.branchId, itemId: l.itemId, type: 'PURCHASE', refType: 'PURCHASE_INVOICE', refId: inv.id, refLineId: l.id, userId, expiryDate: l.expiryDate },
          { kind: 'receive', qty: Fx.of(l.baseQty), unitCost: Fx.of(l.unitCost), exactCounterpart: l.landedCost },
        ))!;
        jl.push({ account: '1300', amount: p.inventory, branchId: inv.branchId, itemId: l.itemId });
        // تغطية رصيد سالب سابق: فرق تكلفة المبيعات السابقة
        jl.push({ account: '5400', amount: p.variance, branchId: inv.branchId, itemId: l.itemId });
      }
      jl.push({ account: '1410', amount: inv.vatAmount, branchId: inv.branchId });
      jl.push({ account: '2100', amount: -inv.total, branchId: inv.branchId, supplierId: inv.supplierId });

      await journal(tx, {
        companyId, branchId: inv.branchId, date: inv.date, refType: 'PURCHASE_INVOICE', refId: inv.id,
        memo: `فاتورة مشتريات ${inv.number} — ${inv.supplier.name}${inv.supplierInvoiceNo ? ` (${inv.supplierInvoiceNo})` : ''}`,
        lines: jl,
      });
      // أمر شراء فُوترت كل أسطره المستلمة: يُقفل
      const orders = await tx.purchaseOrderLine.findMany({ where: { id: { in: inv.lines.map((l) => l.poLineId).filter((x): x is string => !!x) } }, select: { orderId: true } });
      for (const orderId of new Set(orders.map((o) => o.orderId))) {
        const open = await tx.purchaseOrderLine.count({ where: { orderId, invoiceLineId: null, OR: [{ receivedQty: null }, { receivedQty: { gt: 0 } }] } });
        if (!open) await tx.purchaseOrder.update({ where: { id: orderId }, data: { status: 'CLOSED' } });
      }
      return tx.purchaseInvoice.update({
        where: { id },
        data: { status: 'POSTED', postedAt: new Date(), postedById: userId },
        include: { lines: true },
      });
    }, TX);
  }

  // ═════════════ مرتجع المشتريات ═════════════

  /** الأسطر القابلة للإرجاع من فاتورة: الكمية المتبقية وتكلفتها الأصلية */
  async returnable(companyId: string, invoiceId: string) {
    const inv = await this.prisma.purchaseInvoice.findFirst({
      where: { id: invoiceId, companyId },
      include: { lines: true, supplier: true },
    });
    if (!inv) throw new NotFoundException();
    const items = await this.prisma.inventoryItem.findMany({ where: { id: { in: inv.lines.map((l) => l.itemId) } } });
    const levels = await this.prisma.stockLevel.findMany({
      where: { branchId: inv.branchId, itemId: { in: inv.lines.map((l) => l.itemId) } },
    });
    return {
      invoice: { id: inv.id, number: inv.number, supplier: inv.supplier.name, status: inv.status, date: inv.date },
      lines: inv.lines.map((l) => {
        const item = items.find((i) => i.id === l.itemId)!;
        const level = levels.find((x) => x.itemId === l.itemId);
        return {
          invoiceLineId: l.id,
          itemId: l.itemId,
          itemName: item.name,
          baseUnit: item.baseUnit,
          purchasedBaseQty: l.baseQty.toString(),
          returnedBaseQty: l.returnedBaseQty.toString(),
          remainingBaseQty: Fx.of(l.baseQty).sub(l.returnedBaseQty).toFixed(4),
          unitCost: l.unitCost.toString(),
          onHand: level ? level.quantity.toString() : '0',
        };
      }),
    };
  }

  async createReturn(companyId: string, userId: string, invoiceId: string, input: { date: string; reason?: string; lines: { invoiceLineId: string; baseQty: string }[] }) {
    const inv = await this.prisma.purchaseInvoice.findFirst({ where: { id: invoiceId, companyId }, include: { lines: true } });
    if (!inv) throw new NotFoundException();
    if (inv.status !== 'POSTED') throw new BadRequestException('لا يُرجع إلا من فاتورة مرحّلة');
    const lines = input.lines.filter((l) => Fx.of(l.baseQty).isPos());
    if (!lines.length) throw new BadRequestException('حدد كمية مرتجعة لسطر واحد على الأقل');
    for (const l of lines) {
      const il = inv.lines.find((x) => x.id === l.invoiceLineId);
      if (!il) throw new BadRequestException('سطر غير موجود في الفاتورة');
      if (Fx.of(l.baseQty).cmp(Fx.of(il.baseQty).sub(il.returnedBaseQty)) > 0) {
        throw new BadRequestException('الكمية المرتجعة أكبر من المتبقي في الفاتورة');
      }
    }
    return this.prisma.$transaction(async (tx) => {
      const number = await nextNumber(tx, companyId, 'PURCHASE_RETURN', 'PR');
      return tx.purchaseReturn.create({
        data: {
          companyId, number, invoiceId, branchId: inv.branchId, supplierId: inv.supplierId,
          date: new Date(input.date), reason: input.reason,
          lines: {
            create: lines.map((l) => ({
              invoiceLineId: l.invoiceLineId,
              itemId: inv.lines.find((x) => x.id === l.invoiceLineId)!.itemId,
              baseQty: Fx.of(l.baseQty).toFixed(4),
              supplierAmount: 0, vatAmount: 0, costValue: 0, inventoryCredit: 0, // تُحسب عند الترحيل
            })),
          },
        },
        include: { lines: true },
      });
    }, TX);
  }

  /**
   * ترحيل المرتجع — بسعر وتكلفة سطر الفاتورة الأصلية:
   *  مدين المورد (المبلغ قبل الضريبة + ضريبته) / دائن ضريبة المدخلات / دائن المخزون
   *  والفرق (مصاريف شحن غير مستردة، أو حماية المتوسط) → حساب فروق الأسعار.
   */
  async postReturn(companyId: string, userId: string, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ status: string }[]>`
        SELECT status::text FROM "PurchaseReturn" WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid FOR UPDATE`;
      if (!locked) throw new NotFoundException();
      if (locked.status !== 'DRAFT') throw new BadRequestException('المرتجع مرحّل مسبقًا');
      const ret = await tx.purchaseReturn.findUniqueOrThrow({ where: { id }, include: { lines: true, supplier: true, invoice: true } });

      let subtotal = 0, vat = 0, credit = 0;
      const jl: { account: string; amount: number; branchId?: string; supplierId?: string; itemId?: string }[] = [];
      for (const rl of ret.lines) {
        // قفل سطر الفاتورة لمنع مرتجعين متزامنين يتجاوزان الكمية
        await tx.$queryRaw`SELECT id FROM "PurchaseInvoiceLine" WHERE id = ${rl.invoiceLineId}::uuid FOR UPDATE`;
        const il = await tx.purchaseInvoiceLine.findUniqueOrThrow({ where: { id: rl.invoiceLineId } });
        const prev = await tx.purchaseReturnLine.aggregate({
          where: { invoiceLineId: il.id, ret: { status: 'POSTED' } },
          _sum: { supplierAmount: true, vatAmount: true, costValue: true },
        });
        let amounts;
        try {
          amounts = computeReturnLine(
            {
              baseQty: Fx.of(il.baseQty), lineNet: il.lineNet, allocDiscount: il.allocDiscount, allocCharges: il.allocCharges,
              vatAmount: il.vatAmount, landedCost: il.landedCost, returnedBaseQty: Fx.of(il.returnedBaseQty),
            },
            Fx.of(rl.baseQty),
            {
              supplierAmount: prev._sum.supplierAmount ?? 0,
              vatAmount: prev._sum.vatAmount ?? 0,
              costValue: prev._sum.costValue ?? 0,
            },
          );
        } catch (e) {
          throw new BadRequestException((e as Error).message);
        }
        const p = (await move(
          tx,
          { companyId, branchId: ret.branchId, itemId: rl.itemId, type: 'PURCHASE_RETURN', refType: 'PURCHASE_RETURN', refId: ret.id, refLineId: rl.id, userId },
          { kind: 'issueCost', qty: Fx.of(rl.baseQty), unitCost: Fx.of(il.unitCost), exactCounterpart: -amounts.costValue },
        ))!;
        const lineCredit = -p.inventory;
        await tx.purchaseReturnLine.update({
          where: { id: rl.id },
          data: { ...amounts, inventoryCredit: lineCredit },
        });
        await tx.purchaseInvoiceLine.update({
          where: { id: il.id },
          data: { returnedBaseQty: Fx.of(il.returnedBaseQty).add(rl.baseQty).toFixed(4) },
        });
        subtotal += amounts.supplierAmount;
        vat += amounts.vatAmount;
        credit += lineCredit;
        jl.push({ account: '1300', amount: p.inventory, branchId: ret.branchId, itemId: rl.itemId });
      }
      const total = subtotal + vat;
      // ما خُصم من المخزون − ما يرده المورد = فرق (مصاريف غير مستردة أو حماية المتوسط)
      const variance = credit - subtotal;
      jl.push({ account: '2100', amount: total, branchId: ret.branchId, supplierId: ret.supplierId });
      jl.push({ account: '1410', amount: -vat, branchId: ret.branchId });
      jl.push({ account: '5400', amount: variance, branchId: ret.branchId });

      await journal(tx, {
        companyId, branchId: ret.branchId, date: ret.date, refType: 'PURCHASE_RETURN', refId: ret.id,
        memo: `مرتجع مشتريات ${ret.number} من الفاتورة ${ret.invoice.number} — ${ret.supplier.name}`,
        lines: jl,
      });
      return tx.purchaseReturn.update({
        where: { id },
        data: { status: 'POSTED', postedAt: new Date(), postedById: userId, subtotal, vatAmount: vat, total, inventoryCredit: credit, variance },
        include: { lines: true },
      });
    }, TX);
  }

  async deleteReturnDraft(companyId: string, id: string) {
    const r = await this.prisma.purchaseReturn.findFirst({ where: { id, companyId } });
    if (!r) throw new NotFoundException();
    if (r.status !== 'DRAFT') throw new BadRequestException('المرتجع المرحّل لا يُحذف');
    await this.prisma.purchaseReturn.delete({ where: { id } });
    return { deleted: true };
  }

  // ═════════════ مدفوعات وكشف حساب المورد ═════════════

  async addPayment(companyId: string, userId: string, input: { supplierId: string; date: string; amount: number; method: 'CASH' | 'BANK'; reference?: string; notes?: string }) {
    const s = await this.prisma.supplier.findFirst({ where: { id: input.supplierId, companyId } });
    if (!s) throw new NotFoundException('المورد غير موجود');
    if (!(input.amount > 0)) throw new BadRequestException('المبلغ يجب أن يكون موجبًا');
    return this.prisma.$transaction(async (tx) => {
      const number = await nextNumber(tx, companyId, 'SUPPLIER_PAYMENT', 'SP');
      const pay = await tx.supplierPayment.create({
        data: { companyId, number, supplierId: s.id, date: new Date(input.date), amount: input.amount, method: input.method, reference: input.reference, notes: input.notes, createdById: userId },
      });
      await journal(tx, {
        companyId, date: pay.date, refType: 'SUPPLIER_PAYMENT', refId: pay.id, memo: `سداد للمورد ${s.name} ${number}`,
        lines: [
          { account: '2100', amount: input.amount, supplierId: s.id },
          { account: '1100', amount: -input.amount },
        ],
      });
      return pay;
    }, TX);
  }

  /** كشف حساب المورد: فواتير (دائن) − مرتجعات − مدفوعات (مدين) مع الرصيد الجاري */
  async statement(companyId: string, supplierId: string) {
    const s = await this.prisma.supplier.findFirst({ where: { id: supplierId, companyId } });
    if (!s) throw new NotFoundException();
    const [invoices, returns, payments] = await Promise.all([
      this.prisma.purchaseInvoice.findMany({ where: { supplierId, status: 'POSTED' } }),
      this.prisma.purchaseReturn.findMany({ where: { supplierId, status: 'POSTED' }, include: { invoice: { select: { number: true } } } }),
      this.prisma.supplierPayment.findMany({ where: { supplierId } }),
    ]);
    const rows = [
      ...invoices.map((i) => ({ date: i.date, type: 'INVOICE', number: i.number, ref: i.supplierInvoiceNo, debit: 0, credit: i.total })),
      ...returns.map((r) => ({ date: r.date, type: 'RETURN', number: r.number, ref: r.invoice.number, debit: r.total, credit: 0 })),
      ...payments.map((p) => ({ date: p.date, type: 'PAYMENT', number: p.number, ref: p.reference, debit: p.amount, credit: 0 })),
    ].sort((a, b) => a.date.getTime() - b.date.getTime());
    let balance = 0;
    const lines = rows.map((r) => ({ ...r, balance: (balance += r.credit - r.debit) }));
    return { supplier: s, lines, balance };
  }
}

export type { Prisma };
