import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { Fx } from '../inventory/fx';
import { JLine, journal, move, nextNumber } from '../inventory/ledger';
import { PurchasesService } from '../inventory/purchases.service';
import { Actor } from './supply.service';

const TX = { timeout: 60_000, maxWait: 10_000 };
const inScope = (a: Actor, id: string) => !a.branchIds || a.branchIds.includes(id);

/**
 * أمر الشراء قد يجمع فروعًا لأكثر من شركة امتياز: من نطاقه فروع محددة يرى أسطره ويعدّل كمياته
 * ويستلمها فقط؛ ما يمس الأمر كله (تعديل، إرسال، إلغاء، تكرار) لمن يشمل نطاقه كل فروع الأمر.
 */
function assertWhole(a: Actor, branchIds: string[]) {
  if (a.branchIds && branchIds.some((b) => !a.branchIds!.includes(b))) {
    throw new ForbiddenException('أمر الشراء يشمل فروعًا خارج نطاقك؛ تعدّله الإدارة المركزية');
  }
}
const day = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00Z`);

export interface PoLineInput { branchId: string; itemId: string; quantity: string; unitPrice?: string; taxRateBp?: number }
export interface PoInput { supplierId: string; deliveryDate: string; adjustUntil?: string | null; notes?: string; lines: PoLineInput[] }

/**
 * أوامر الشراء للفروع: المشتريات تطلب من المورّد بأسطر لكل فرع، والمورّد يوصّل للفروع مباشرة.
 * الفرع يعدّل كمياته قبل الموعد، ويستلم على الآيباد فيدخل المخزون بسعر الأمر
 * (دائن «بضاعة بانتظار فاتورة المورد»)، ثم تُصدر المشتريات فاتورة المورد من المستلم.
 */
@Injectable()
export class PurchaseOrdersService {
  constructor(private readonly prisma: PrismaService, private readonly purchases: PurchasesService) {}

  async list(a: Actor, f: { status?: string; from?: string; to?: string }) {
    const where: Prisma.PurchaseOrderWhereInput = { companyId: a.companyId };
    if (f.status) where.status = f.status as never;
    if (f.from || f.to) where.deliveryDate = { ...(f.from ? { gte: day(f.from) } : {}), ...(f.to ? { lte: day(f.to) } : {}) };
    if (a.branchIds) where.lines = { some: { branchId: { in: a.branchIds } } };
    const rows = await this.prisma.purchaseOrder.findMany({ where, orderBy: [{ deliveryDate: 'desc' }, { createdAt: 'desc' }], take: 300, include: { lines: true } });
    const suppliers = await this.prisma.supplier.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.supplierId))] } }, select: { id: true, name: true } });
    return rows.map(({ lines, ...r }) => {
      const mine = lines.filter((l) => inScope(a, l.branchId));
      const branches = new Set(mine.map((l) => l.branchId));
      const received = new Set(mine.filter((l) => l.receivedQty != null).map((l) => l.branchId));
      return {
        ...r, supplierName: suppliers.find((s) => s.id === r.supplierId)?.name ?? '',
        branches: branches.size, receivedBranches: received.size,
        value: mine.reduce((s, l) => s + Fx.of(l.unitPrice).mul(l.quantity).round(), 0),
      };
    });
  }

  async get(a: Actor, id: string) {
    const o = await this.prisma.purchaseOrder.findFirst({ where: { id, companyId: a.companyId }, include: { lines: true } });
    if (!o) throw new NotFoundException('أمر الشراء غير موجود');
    const lines = o.lines.filter((l) => inScope(a, l.branchId));
    if (!lines.length) throw new ForbiddenException('هذا الأمر لا يخص فروع نطاقك');
    const [items, branches, supplier] = await Promise.all([
      this.prisma.inventoryItem.findMany({
        where: { id: { in: lines.map((l) => l.itemId) } },
        select: { id: true, name: true, baseUnit: true, purchaseUnit: true, purchaseFactor: true, storageUnit: true, storageFactor: true },
      }),
      this.prisma.branch.findMany({ where: { id: { in: lines.map((l) => l.branchId) } }, select: { id: true, name: true } }),
      this.prisma.supplier.findUnique({ where: { id: o.supplierId }, select: { name: true } }),
    ]);
    return {
      ...o, supplierName: supplier?.name ?? '',
      canAdjust: this.adjustable(o),
      lines: lines.map((l) => {
        const i = items.find((x) => x.id === l.itemId);
        return {
          ...l,
          quantity: l.quantity.toString(), unitPrice: l.unitPrice.toString(), receivedQty: l.receivedQty?.toString() ?? null,
          branchName: branches.find((b) => b.id === l.branchId)?.name ?? '',
          name: i?.name ?? '', baseUnit: i?.baseUnit ?? '',
          purchaseUnit: i?.purchaseUnit ?? null, purchaseFactor: i?.purchaseFactor.toString() ?? '1',
          storageUnit: i?.storageUnit ?? null, storageFactor: i?.storageFactor.toString() ?? '1',
        };
      }),
    };
  }

  /** آخر سعر شراء للصنف من هذا المورد (هللة لكل وحدة أساسية قبل الضريبة) */
  async lastPrices(companyId: string, supplierId: string, itemIds: string[]) {
    if (!itemIds.length) return new Map<string, string>();
    const rows = await this.prisma.$queryRaw<{ itemId: string; price: string }[]>`
      SELECT DISTINCT ON (l."itemId") l."itemId"::text, (l."unitPrice" / NULLIF(l."factor", 0))::text AS price
      FROM "PurchaseInvoiceLine" l JOIN "PurchaseInvoice" i ON i.id = l."invoiceId"
      WHERE i."companyId" = ${companyId}::uuid AND i."supplierId" = ${supplierId}::uuid AND i.status = 'POSTED'
        AND l."itemId" = ANY(${itemIds}::uuid[])
      ORDER BY l."itemId", i.date DESC`;
    return new Map(rows.map((r) => [r.itemId, r.price]));
  }

  async create(a: Actor, v: PoInput & { send?: boolean }) {
    const lines = await this.cleanLines(a.companyId, v.supplierId, v.lines);
    assertWhole(a, lines.map((l) => l.branchId));
    const o = await this.prisma.$transaction(async (tx) => {
      const number = await nextNumber(tx, a.companyId, 'PURCHASE_ORDER', 'PO');
      return tx.purchaseOrder.create({
        data: {
          companyId: a.companyId, number, supplierId: v.supplierId, deliveryDate: day(v.deliveryDate),
          adjustUntil: v.adjustUntil ? new Date(v.adjustUntil) : null, notes: v.notes?.trim() || null, createdById: a.userId ?? null,
          ...(v.send ? { status: 'SENT', sentAt: new Date() } : {}),
          lines: { create: lines },
        },
      });
    }, TX);
    return this.get(a, o.id);
  }

  async update(a: Actor, id: string, v: PoInput) {
    const o = await this.load(a.companyId, id);
    if (o.status !== 'DRAFT') throw new BadRequestException('يُعدّل الأمر قبل إرساله فقط');
    assertWhole(a, o.lines.map((l) => l.branchId));
    const lines = await this.cleanLines(a.companyId, v.supplierId, v.lines);
    assertWhole(a, lines.map((l) => l.branchId));
    await this.prisma.$transaction([
      this.prisma.purchaseOrderLine.deleteMany({ where: { orderId: id } }),
      this.prisma.purchaseOrder.update({
        where: { id },
        data: {
          supplierId: v.supplierId, deliveryDate: day(v.deliveryDate), adjustUntil: v.adjustUntil ? new Date(v.adjustUntil) : null,
          notes: v.notes?.trim() || null, lines: { create: lines },
        },
      }),
    ]);
    return this.get(a, id);
  }

  async send(a: Actor, id: string) {
    assertWhole(a, (await this.load(a.companyId, id)).lines.map((l) => l.branchId));
    const n = await this.prisma.purchaseOrder.updateMany({ where: { id, companyId: a.companyId, status: 'DRAFT' }, data: { status: 'SENT', sentAt: new Date() } });
    if (!n.count) throw new ConflictException('الأمر ليس مسودة');
    return this.get(a, id);
  }

  async cancel(a: Actor, id: string) {
    const o = await this.load(a.companyId, id);
    assertWhole(a, o.lines.map((l) => l.branchId));
    if (!['DRAFT', 'SENT'].includes(o.status) || o.lines.some((l) => l.receivedQty != null)) throw new ConflictException('يُلغى الأمر قبل أي استلام فقط');
    await this.prisma.purchaseOrder.update({ where: { id }, data: { status: 'CANCELLED' } });
    return this.get(a, id);
  }

  /** أمر دوري: نسخة مرسلة من الأمر لكل تاريخ، بالكميات والأسعار نفسها، وموعد التعديل بالفارق نفسه */
  async repeat(a: Actor, id: string, dates: string[]) {
    const o = await this.load(a.companyId, id);
    assertWhole(a, o.lines.map((l) => l.branchId));
    const clean = [...new Set(dates.map((d) => d.slice(0, 10)))].filter((d) => d !== o.deliveryDate.toISOString().slice(0, 10)).sort();
    if (!clean.length || clean.length > 31) throw new BadRequestException('اختر من يوم إلى 31 يومًا');
    const lead = o.adjustUntil ? o.deliveryDate.getTime() - o.adjustUntil.getTime() : null;
    const made: string[] = [];
    await this.prisma.$transaction(async (tx) => {
      for (const d of clean) {
        const number = await nextNumber(tx, a.companyId, 'PURCHASE_ORDER', 'PO');
        const date = day(d);
        const c = await tx.purchaseOrder.create({
          data: {
            companyId: a.companyId, number, supplierId: o.supplierId, deliveryDate: date, notes: o.notes, createdById: a.userId ?? null,
            adjustUntil: lead == null ? null : new Date(date.getTime() - lead), status: 'SENT', sentAt: new Date(),
            lines: { create: o.lines.map((l) => ({ branchId: l.branchId, itemId: l.itemId, quantity: l.quantity, unitPrice: l.unitPrice, taxRateBp: l.taxRateBp })) },
          },
        });
        made.push(c.number);
      }
    }, TX);
    return { created: made };
  }

  /** الفرع يعدّل كمياته قبل الموعد (يوم بيض أقل، يوم حليب أكثر) */
  async adjust(a: Actor, id: string, lines: { lineId: string; quantity: string }[]) {
    const o = await this.load(a.companyId, id);
    if (!this.adjustable(o)) throw new ConflictException('انتهى موعد تعديل الكميات');
    for (const g of lines) {
      const l = o.lines.find((x) => x.id === g.lineId);
      if (!l || !inScope(a, l.branchId)) throw new ForbiddenException('سطر لا يخص فرعك');
      if (l.receivedQty != null) throw new ConflictException('استُلم الأمر في الفرع');
      if (Fx.of(g.quantity).isNeg()) throw new BadRequestException('الكمية لا تكون سالبة');
    }
    await this.prisma.$transaction(lines.map((g) => this.prisma.purchaseOrderLine.update({ where: { id: g.lineId }, data: { quantity: Fx.of(g.quantity).toFixed(4) } })));
    return this.get(a, id);
  }

  /**
   * الفرع يستلم أسطره: يدخل المخزون ما وصل فعلًا بسعر الأمر، دائن «بضاعة بانتظار فاتورة المورد».
   * أي فرق عن المطلوب يحتاج سببًا. الأسطر التي لم تُذكر تُستلم بكميتها.
   */
  async receive(a: Actor, id: string, branchId: string, given: { lineId: string; receivedQty: string; shortReason?: string; expiryDate?: string }[]) {
    if (!inScope(a, branchId)) throw new ForbiddenException('هذا الفرع خارج نطاق صلاحيتك');
    await this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ status: string }[]>`SELECT status::text FROM "PurchaseOrder" WHERE id = ${id}::uuid AND "companyId" = ${a.companyId}::uuid FOR UPDATE`;
      if (!locked) throw new NotFoundException('أمر الشراء غير موجود');
      if (locked.status !== 'SENT') throw new ConflictException(locked.status === 'DRAFT' ? 'الأمر لم يُرسل بعد' : 'الأمر ليس بانتظار الاستلام');
      const o = await tx.purchaseOrder.findUniqueOrThrow({ where: { id }, include: { lines: true } });
      const mine = o.lines.filter((l) => l.branchId === branchId);
      if (!mine.length) throw new ForbiddenException('لا أسطر لهذا الفرع في الأمر');
      if (mine.some((l) => l.receivedQty != null)) throw new ConflictException('استلم الفرع هذا الأمر مسبقًا');
      const items = await tx.inventoryItem.findMany({ where: { id: { in: mine.map((l) => l.itemId) } }, select: { id: true, shelfLifeDays: true } });
      const jl: JLine[] = [];
      const now = new Date();
      for (const l of mine) {
        const g = given.find((x) => x.lineId === l.id);
        const ordered = Fx.of(l.quantity);
        const got = g ? Fx.of(g.receivedQty) : ordered;
        if (got.isNeg()) throw new BadRequestException('الكمية المستلمة لا تكون سالبة');
        const diff = got.cmp(ordered) !== 0;
        if (diff && !g?.shortReason?.trim()) throw new BadRequestException('اكتب سبب الفرق لكل صنف وصل بغير الكمية المطلوبة');
        let value = 0;
        const shelf = items.find((i) => i.id === l.itemId)?.shelfLifeDays;
        const expiry = g?.expiryDate ? day(g.expiryDate) : shelf ? new Date(now.getTime() + shelf * 86400_000) : null;
        if (got.isPos()) {
          value = Fx.of(l.unitPrice).mul(got).round();
          const p = (await move(
            tx,
            { companyId: a.companyId, branchId, itemId: l.itemId, type: 'PURCHASE', refType: 'PO_RECEIPT', refId: o.id, refLineId: l.id, userId: a.userId ?? null, expiryDate: expiry },
            { kind: 'receive', qty: got, unitCost: got.isPos() ? Fx.of(value).div(got) : Fx.ZERO, exactCounterpart: value },
          ))!;
          jl.push({ account: '1300', amount: p.inventory, branchId, itemId: l.itemId });
          jl.push({ account: '5400', amount: p.variance, branchId, itemId: l.itemId });
          jl.push({ account: '2150', amount: -value, branchId, supplierId: o.supplierId });
        }
        await tx.purchaseOrderLine.update({
          where: { id: l.id },
          data: {
            receivedQty: got.toFixed(4), receivedValue: value, receivedAt: now, receivedById: a.userId ?? null,
            shortReason: diff ? g!.shortReason!.trim() : null,
            expiryDate: expiry,
          },
        });
      }
      await journal(tx, { companyId: a.companyId, branchId, date: now, refType: 'PO_RECEIPT', refId: o.id, memo: `استلام أمر شراء ${o.number}`, lines: jl });
      const left = await tx.purchaseOrderLine.count({ where: { orderId: id, receivedQty: null } });
      if (!left) await tx.purchaseOrder.update({ where: { id }, data: { status: 'RECEIVED' } });
    }, TX);
    return this.get(a, id);
  }

  /** فواتير المورد من المستلم: مسودة لكل فرع بأسطره المستلمة غير المفوترة، تُطابق بفاتورة المورد ثم تُرحّل */
  async invoice(a: Actor, id: string, v: { supplierInvoiceNo?: string; date: string; branchId?: string }) {
    const o = await this.load(a.companyId, id);
    if (v.branchId && !inScope(a, v.branchId)) throw new ForbiddenException('الفرع خارج نطاقك');
    // فواتير المورّد لفروع النطاق فقط
    const open = o.lines.filter((l) => l.receivedQty != null && Fx.of(l.receivedQty).isPos() && !l.invoiceLineId
      && (!v.branchId || l.branchId === v.branchId) && inScope(a, l.branchId));
    const drafted = await this.prisma.purchaseInvoiceLine.findMany({ where: { poLineId: { in: open.map((l) => l.id) }, invoice: { status: 'DRAFT' } }, select: { poLineId: true } });
    const lines = open.filter((l) => !drafted.some((d) => d.poLineId === l.id));
    if (!lines.length) throw new BadRequestException('لا أسطر مستلمة بانتظار الفاتورة');
    const out = [];
    for (const branchId of [...new Set(lines.map((l) => l.branchId))]) {
      const inv = await this.purchases.createInvoice(a.companyId, a.userId ?? '', {
        branchId, supplierId: o.supplierId, supplierInvoiceNo: v.supplierInvoiceNo, date: v.date, notes: `من أمر الشراء ${o.number}`,
        lines: lines.filter((l) => l.branchId === branchId).map((l) => ({
          itemId: l.itemId, quantity: l.receivedQty!.toString(), unit: 'BASE' as const,
          unitPrice: Fx.of(l.unitPrice).toFixed(6), taxRateBp: l.taxRateBp, poLineId: l.id,
        })),
      });
      out.push({ id: inv.id, number: inv.number, branchId, total: inv.total });
    }
    return { invoices: out };
  }

  /** أوامر فرع الجهاز حول اليوم: المرسلة للاستلام، والمستلمة حديثًا */
  async forBranch(companyId: string, branchId: string) {
    const now = Date.now();
    const rows = await this.prisma.purchaseOrder.findMany({
      where: {
        companyId, status: { in: ['SENT', 'RECEIVED', 'CLOSED'] }, lines: { some: { branchId } },
        deliveryDate: { gte: new Date(now - 3 * 86400_000), lte: new Date(now + 7 * 86400_000) },
      },
      orderBy: { deliveryDate: 'asc' },
      select: { id: true },
    });
    const a: Actor = { companyId, branchIds: [branchId] };
    return Promise.all(rows.map((r) => this.get(a, r.id)));
  }

  // ───── أدوات ─────

  private adjustable(o: { status: string; adjustUntil: Date | null }) {
    return o.status === 'SENT' && (!o.adjustUntil || o.adjustUntil.getTime() > Date.now());
  }

  private async load(companyId: string, id: string) {
    const o = await this.prisma.purchaseOrder.findFirst({ where: { id, companyId }, include: { lines: true } });
    if (!o) throw new NotFoundException('أمر الشراء غير موجود');
    return o;
  }

  private async cleanLines(companyId: string, supplierId: string, lines: PoLineInput[]) {
    if (!(await this.prisma.supplier.count({ where: { id: supplierId, companyId } }))) throw new BadRequestException('المورد غير موجود');
    const clean = lines.filter((l) => Fx.of(l.quantity).isPos());
    if (!clean.length) throw new BadRequestException('أضف كمية لفرع وصنف واحد على الأقل');
    const keys = clean.map((l) => `${l.branchId}|${l.itemId}`);
    if (new Set(keys).size !== keys.length) throw new BadRequestException('الصنف مكرر للفرع نفسه');
    const [branches, items] = await Promise.all([
      this.prisma.branch.findMany({ where: { companyId, id: { in: clean.map((l) => l.branchId) } }, select: { id: true } }),
      this.prisma.inventoryItem.count({ where: { companyId, id: { in: [...new Set(clean.map((l) => l.itemId))] } } }),
    ]);
    if (branches.length !== new Set(clean.map((l) => l.branchId)).size) throw new BadRequestException('فرع غير موجود');
    if (items !== new Set(clean.map((l) => l.itemId)).size) throw new BadRequestException('صنف مخزون غير موجود');
    const last = await this.lastPrices(companyId, supplierId, clean.filter((l) => !l.unitPrice).map((l) => l.itemId));
    return clean.map((l) => {
      const price = l.unitPrice ?? last.get(l.itemId) ?? '0';
      if (Fx.of(price).isNeg()) throw new BadRequestException('السعر لا يكون سالبًا');
      return { branchId: l.branchId, itemId: l.itemId, quantity: Fx.of(l.quantity).toFixed(4), unitPrice: Fx.of(price).toFixed(6), taxRateBp: l.taxRateBp ?? 1500 };
    });
  }
}
