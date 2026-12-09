import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { resolveReason } from '../org/reasons';
import { Prisma, SupplyStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { Fx } from '../inventory/fx';
import { JLine, businessDay, journal, move, nextNumber } from '../inventory/ledger';
import { lotsOnHand, pickFefo } from '../inventory/lots';
import { countryOf } from '../org/countries';
import { clearSupplyDocument, supplyLines } from '../zatca/supply-egs';
import { stopDeliveredByReceipt } from './trip-stops';
import { createCreditNote } from './credit-notes';
import { afterReview, afterSubmit, flowOf, OPEN, receivePriceDecision, SupplyFlow, waitingFor } from './flow';

const TX = { timeout: 60_000, maxWait: 10_000 };
type Tx = Prisma.TransactionClient;

/** من يعمل: مستخدم اللوحة بنطاق فروعه، أو جهاز كاشير في فرعه */
export interface Actor {
  companyId: string;
  userId?: string | null;
  /** null = كل الفروع */
  branchIds: string[] | null;
  via?: 'DASHBOARD' | 'CASHIER';
  /** مستخدم شركة امتياز (أو كاشير فرع امتياز): يرى طلبات شركته فقط، ولو اشترت الفرع من امتياز آخر */
  franchiseeId?: string | null;
}

/** طلب شركة امتياز أخرى (مالك سابق للفرع) لا يُرى ولا يُعدّل */
export const notMine = (a: Actor, r: { franchiseeId: string | null }) => !!a.franchiseeId && r.franchiseeId !== a.franchiseeId;
/** المراجعة والاعتماد والرفض: قرار المنشأة البائعة، لا المشتري */
const sellerOnly = (a: Actor, r: { franchiseeId: string | null }) => {
  if (a.franchiseeId && r.franchiseeId) throw new ForbiddenException('مراجعة طلب الامتياز واعتماده للمنشأة؛ شركة الامتياز تقدّم الطلب وتستلمه');
};

export interface LineInput { itemId: string; quantity: string; suggestedQty?: string | null }

const inScope = (a: Actor, id: string) => !a.branchIds || a.branchIds.includes(id);
const qtyOf = (l: { issuedQty: Prisma.Decimal | null; approvedQty: Prisma.Decimal | null; requestedQty: Prisma.Decimal }) =>
  Fx.of(l.issuedQty ?? l.approvedQty ?? l.requestedQty);

@Injectable()
export class SupplyService {
  constructor(private readonly prisma: PrismaService) {}

  // ═════════════ الإعدادات ═════════════

  async flow(companyId: string): Promise<SupplyFlow> {
    const c = await this.prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { supplyFlow: true } });
    return flowOf(c.supplyFlow);
  }

  async setFlow(companyId: string, f: Partial<SupplyFlow>) {
    // ما لم يُرسَل يبقى كما هو (مثل إعداد سعر الاستلام من شاشة أقدم)
    const clean = flowOf({ ...(await this.flow(companyId)), ...f });
    await this.prisma.company.update({ where: { id: companyId }, data: { supplyFlow: clean as unknown as Prisma.InputJsonValue } });
    return clean;
  }

  /** مستويات التوريد لفرع: كل المواد الموردة من المستودع، مع المستوى إن وُجد */
  async parLevels(companyId: string, branchId: string) {
    const [items, pars] = await Promise.all([
      this.prisma.inventoryItem.findMany({
        where: { companyId, isActive: true, supplyMode: 'WAREHOUSE' },
        select: { id: true, name: true, baseUnit: true, storageUnit: true, storageFactor: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.parLevel.findMany({ where: { branchId } }),
    ]);
    return items.map((i) => {
      const p = pars.find((x) => x.itemId === i.id);
      return { ...i, storageFactor: i.storageFactor.toString(), minQty: p?.minQty.toString() ?? null, maxQty: p?.maxQty.toString() ?? null };
    });
  }

  async setParLevels(companyId: string, branchId: string, rows: { itemId: string; minQty?: string | null; maxQty?: string | null }[]) {
    await this.branchOf(companyId, branchId);
    await this.checkItems(companyId, rows.map((r) => r.itemId));
    const set = rows.filter((r) => r.minQty != null && r.maxQty != null && r.minQty !== '' && r.maxQty !== '');
    for (const r of set) {
      const min = Fx.of(r.minQty!), max = Fx.of(r.maxQty!);
      if (min.isNeg() || !max.isPos() || max.cmp(min) < 0) throw new BadRequestException('الحد الأعلى يجب أن يكون أكبر من الأدنى أو مساويًا له');
    }
    const cleared = rows.filter((r) => !set.includes(r)).map((r) => r.itemId);
    await this.prisma.$transaction([
      this.prisma.parLevel.deleteMany({ where: { branchId, itemId: { in: cleared } } }),
      ...set.map((r) => this.prisma.parLevel.upsert({
        where: { branchId_itemId: { branchId, itemId: r.itemId } },
        create: { companyId, branchId, itemId: r.itemId, minQty: Fx.of(r.minQty!).toFixed(4), maxQty: Fx.of(r.maxQty!).toFixed(4) },
        update: { minQty: Fx.of(r.minQty!).toFixed(4), maxQty: Fx.of(r.maxQty!).toFixed(4) },
      })),
    ]);
    return this.parLevels(companyId, branchId);
  }

  /** كتابة مستويات لعدة فروع دفعة واحدة. overwrite=false يُبقي ما ضُبط يدويًا لكل فرع ويملأ الفراغ فقط */
  private async writePars(companyId: string, branchIds: string[], rows: { itemId: string; min: Fx; max: Fx }[], overwrite: boolean) {
    if (!branchIds.length || !rows.length) return 0;
    const b = branchIds, i = rows.map((r) => r.itemId), mn = rows.map((r) => r.min.toFixed(4)), mx = rows.map((r) => r.max.toFixed(4));
    const conflict = overwrite
      ? Prisma.sql`DO UPDATE SET "minQty" = EXCLUDED."minQty", "maxQty" = EXCLUDED."maxQty", "updatedAt" = now()`
      : Prisma.sql`DO NOTHING`;
    return this.prisma.$executeRaw`
      INSERT INTO "ParLevel" ("companyId", "branchId", "itemId", "minQty", "maxQty", "updatedAt")
      SELECT ${companyId}::uuid, br, t.i, t.mn, t.mx, now()
      FROM unnest(${b}::uuid[]) AS br
      CROSS JOIN unnest(${i}::uuid[], ${mn}::numeric[], ${mx}::numeric[]) AS t(i, mn, mx)
      ON CONFLICT ("branchId", "itemId") ${conflict}`;
  }

  /** نفس المستويات لعدة فروع (نسخ من فرع، أو قالب لكل الفروع، أو جدول مستورد) */
  async bulkParLevels(
    companyId: string, branchIds: string[], rows: { itemId: string; minQty: string; maxQty: string }[], overwrite: boolean,
  ) {
    const ids = [...new Set(branchIds)];
    for (const id of ids) await this.branchOf(companyId, id);
    await this.checkItems(companyId, rows.map((r) => r.itemId));
    const clean = rows.map((r) => {
      const min = Fx.of(r.minQty), max = Fx.of(r.maxQty);
      if (min.isNeg() || !max.isPos() || max.cmp(min) < 0) throw new BadRequestException('الحد الأعلى يجب أن يكون أكبر من الأدنى أو مساويًا له');
      return { itemId: r.itemId, min, max };
    });
    const written = await this.writePars(companyId, ids, clean, overwrite);
    return { branches: ids.length, items: clean.length, written: Number(written) };
  }

  /** مستويات مقترحة من استهلاك آخر 28 يومًا: الأدنى = استهلاك minDays، والأعلى = استهلاك maxDays */
  async autoParLevels(companyId: string, branchIds: string[], minDays: number, maxDays: number, overwrite: boolean) {
    if (!(maxDays > 0) || minDays < 0 || maxDays < minDays) throw new BadRequestException('أيام الحد الأعلى يجب ألا تقل عن أيام الحد الأدنى');
    const ids = [...new Set(branchIds)];
    for (const id of ids) await this.branchOf(companyId, id);
    const since = new Date(Date.now() - 28 * 86400_000);
    let written = 0, noUse = 0;
    for (const branchId of ids) {
      const [items, used] = await Promise.all([
        this.prisma.inventoryItem.findMany({ where: { companyId, isActive: true, supplyMode: 'WAREHOUSE' }, select: { id: true } }),
        this.prisma.$queryRaw<{ itemId: string; qty: string }[]>`
          SELECT "itemId"::text, (-SUM("quantity"))::text AS qty FROM "StockMovement"
          WHERE "branchId" = ${branchId}::uuid AND "type" IN ('SALE', 'SALE_REVERSAL') AND "createdAt" >= ${since}
          GROUP BY "itemId"`,
      ]);
      const rows: { itemId: string; min: Fx; max: Fx }[] = [];
      for (const it of items) {
        const daily = Fx.of(used.find((u) => u.itemId === it.id)?.qty ?? 0).div(28);
        if (!daily.isPos()) { noUse++; continue; }
        rows.push({ itemId: it.id, min: daily.mul(minDays), max: daily.mul(maxDays) });
      }
      written += Number(await this.writePars(companyId, [branchId], rows, overwrite));
    }
    return { branches: ids.length, written, noUse };
  }

  // ───── قوائم أسعار الامتياز ─────

  /** المستخدم بنطاق فروع (فرع أو شركة امتياز) يرى القائمة العامة وقائمة شركته فقط، لا أسعار امتياز آخر */
  private listScope(scope?: { branchIds: string[] | null; franchiseeId?: string | null }): Prisma.SupplyPriceListWhereInput {
    if (!scope?.branchIds) return {};
    return { OR: [{ franchiseeId: null }, ...(scope.franchiseeId ? [{ franchiseeId: scope.franchiseeId }] : [])] };
  }

  priceLists(companyId: string, scope?: { branchIds: string[] | null; franchiseeId?: string | null }) {
    return this.prisma.supplyPriceList.findMany({
      where: { companyId, ...this.listScope(scope) },
      orderBy: [{ isActive: 'desc' }, { validFrom: 'desc' }],
      include: { _count: { select: { prices: true } } },
    });
  }

  async priceList(companyId: string, id: string, scope?: { branchIds: string[] | null; franchiseeId?: string | null }) {
    const l = await this.prisma.supplyPriceList.findFirst({ where: { id, companyId, ...this.listScope(scope) }, include: { prices: true } });
    if (!l) throw new NotFoundException();
    return { ...l, prices: l.prices.map((p) => ({ itemId: p.itemId, unitPrice: p.unitPrice.toString() })) };
  }

  async savePriceList(
    companyId: string,
    id: string | null,
    v: { name: string; franchiseeId?: string | null; validFrom: string; isActive?: boolean; prices: { itemId: string; unitPrice: string }[] },
  ) {
    if (v.franchiseeId && !(await this.prisma.franchisee.count({ where: { id: v.franchiseeId, companyId } }))) {
      throw new BadRequestException('شركة الامتياز غير موجودة');
    }
    const prices = v.prices.filter((p) => p.unitPrice !== '' && Fx.of(p.unitPrice).isPos());
    await this.checkItems(companyId, prices.map((p) => p.itemId));
    const data = { name: v.name.trim(), franchiseeId: v.franchiseeId || null, validFrom: new Date(`${v.validFrom.slice(0, 10)}T00:00:00Z`), isActive: v.isActive ?? true };
    const saved = await this.prisma.$transaction(async (tx) => {
      let list;
      if (id) {
        if (!(await tx.supplyPriceList.count({ where: { id, companyId } }))) throw new NotFoundException();
        list = await tx.supplyPriceList.update({ where: { id }, data });
        await tx.supplyPrice.deleteMany({ where: { listId: id } });
      } else {
        list = await tx.supplyPriceList.create({ data: { companyId, ...data } });
      }
      await tx.supplyPrice.createMany({ data: prices.map((p) => ({ listId: list.id, itemId: p.itemId, unitPrice: Fx.of(p.unitPrice).toFixed(6) })) });
      return list;
    });
    return this.priceList(companyId, saved.id);
  }

  /** سعر التوريد الساري لكل صنف: قائمة شركة الامتياز أولًا، ثم القائمة العامة؛ الأحدث سريانًا */
  async pricesFor(db: Tx | PrismaService, companyId: string, franchiseeId: string | null, itemIds: string[], at = new Date()) {
    const lists = await db.supplyPriceList.findMany({
      where: { companyId, isActive: true, validFrom: { lte: at }, OR: [{ franchiseeId: null }, ...(franchiseeId ? [{ franchiseeId }] : [])] },
      orderBy: { validFrom: 'desc' },
      include: { prices: { where: { itemId: { in: itemIds } } } },
    });
    const ordered = [...lists.filter((l) => l.franchiseeId), ...lists.filter((l) => !l.franchiseeId)];
    const out = new Map<string, Fx>();
    for (const id of itemIds) {
      for (const l of ordered) {
        const p = l.prices.find((x) => x.itemId === id);
        if (p) { out.set(id, Fx.of(p.unitPrice)); break; }
      }
    }
    return out;
  }

  // ═════════════ الطلب المقترح ═════════════

  /**
   * لكل مادة: المتاح (الرصيد + ما في الطلبات المفتوحة) ومستوى التوريد ومتوسط الاستهلاك اليومي.
   * مع مستوى: إن نزل المتاح عن الأدنى يُقترح ما يكمّله للأعلى.
   * بدونه: استهلاك أيام التغطية (يومان للمملوك، 30 للامتياز) ناقص المتاح.
   * يُقرّب لأعلى لوحدة التخزين (كرتون، صندوق).
   */
  async suggest(companyId: string, branchId: string) {
    const branch = await this.branchOf(companyId, branchId);
    const flow = await this.flow(companyId);
    const cover = branch.ownership === 'FRANCHISE' ? flow.coverDays.franchise : flow.coverDays.owned;
    const since = new Date(Date.now() - 28 * 86400_000);
    const [items, levels, pars, used, open] = await Promise.all([
      this.prisma.inventoryItem.findMany({
        where: { companyId, isActive: true, supplyMode: 'WAREHOUSE' },
        select: { id: true, name: true, baseUnit: true, storageUnit: true, storageFactor: true, purchaseUnit: true, purchaseFactor: true, franchisePolicy: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.stockLevel.findMany({ where: { branchId } }),
      this.prisma.parLevel.findMany({ where: { branchId } }),
      this.prisma.$queryRaw<{ itemId: string; qty: string }[]>`
        SELECT "itemId"::text, (-SUM("quantity"))::text AS qty FROM "StockMovement"
        WHERE "branchId" = ${branchId}::uuid AND "type" IN ('SALE', 'SALE_REVERSAL') AND "createdAt" >= ${since}
        GROUP BY "itemId"`,
      this.prisma.supplyRequestLine.findMany({
        where: { request: { branchId, status: { in: OPEN } } },
        select: { itemId: true, requestedQty: true, approvedQty: true, issuedQty: true },
      }),
    ]);
    return {
      branchId, coverDays: cover,
      items: items.map((i) => {
        const onHand = Fx.of(levels.find((l) => l.itemId === i.id)?.quantity ?? 0);
        const pending = open.filter((l) => l.itemId === i.id).reduce((s, l) => s.add(qtyOf(l)), Fx.ZERO);
        const available = onHand.add(pending);
        const par = pars.find((p) => p.itemId === i.id);
        const daily = Fx.of(used.find((u) => u.itemId === i.id)?.qty ?? 0).div(28);
        let raw = Fx.ZERO;
        if (par) {
          if (available.cmp(par.minQty) <= 0) raw = Fx.of(par.maxQty).sub(available);
        } else if (daily.isPos()) {
          raw = daily.mul(cover).sub(available);
        }
        const pack = i.storageUnit ? Fx.of(i.storageFactor) : i.purchaseUnit ? Fx.of(i.purchaseFactor) : Fx.of(1);
        const packs = raw.isPos() ? Math.ceil(raw.div(pack).toNumber() - 1e-9) : 0;
        return {
          itemId: i.id, name: i.name, baseUnit: i.baseUnit,
          packUnit: i.storageUnit ?? i.purchaseUnit ?? null, packFactor: pack.toString(),
          franchisePolicy: i.franchisePolicy,
          onHand: onHand.toString(), pending: pending.toString(), dailyUse: daily.toFixed(4),
          minQty: par?.minQty.toString() ?? null, maxQty: par?.maxQty.toString() ?? null,
          suggested: pack.mul(packs).toString(),
        };
      }),
    };
  }

  // ═════════════ الطلبات ═════════════

  async list(a: Actor, f: { waiting?: string; branchId?: string; status?: SupplyStatus; limit?: number; state?: string; from?: string; to?: string; skip?: number; take?: number }) {
    const where: Prisma.SupplyRequestWhereInput = { companyId: a.companyId };
    if (a.branchIds) where.OR = [{ branchId: { in: a.branchIds } }, { sourceId: { in: a.branchIds } }];
    if (a.franchiseeId) where.franchiseeId = a.franchiseeId;
    if (f.branchId) where.AND = [{ OR: [{ branchId: f.branchId }, { sourceId: f.branchId }] }];
    if (f.status) where.status = f.status;
    const byWaiting: Record<string, SupplyStatus> = { REVIEW: 'SUBMITTED', APPROVE: 'REVIEWED', ISSUE: 'APPROVED', RECEIVE: 'ISSUED' };
    if (f.waiting && byWaiting[f.waiting]) where.status = byWaiting[f.waiting];
    // المفتوحة: كل ما ينتظر عملًا (مهما كثر في بداية الشهر). المنتهية: بالفترة والصفحات
    const DONE: SupplyStatus[] = ['RECEIVED', 'REJECTED', 'CANCELLED'];
    if (f.state === 'open' && !where.status) where.status = { notIn: DONE };
    if (f.state === 'done' && !where.status) where.status = { in: DONE };
    if (f.from || f.to) {
      where.createdAt = {
        ...(f.from ? { gte: new Date(`${f.from.slice(0, 10)}T00:00:00Z`) } : {}),
        ...(f.to ? { lte: new Date(`${f.to.slice(0, 10)}T23:59:59.999Z`) } : {}),
      };
    }
    const take = f.state === 'open' ? 3000 : f.take ?? Math.min(f.limit ?? 200, 500);
    const rows = await this.prisma.supplyRequest.findMany({
      where, orderBy: [{ urgent: 'desc' }, { createdAt: 'desc' }], skip: f.skip ?? 0, take,
      include: { _count: { select: { lines: true } } },
    });
    const names = await this.branchNames(a.companyId, rows.flatMap((r) => [r.branchId, r.sourceId]));
    return rows.map(({ _count, ...r }) => ({
      ...r, lines: _count.lines, waitingFor: waitingFor(r.status),
      branchName: names.get(r.branchId) ?? '', sourceName: names.get(r.sourceId) ?? '',
    }));
  }

  async get(a: Actor, id: string) {
    const r = await this.prisma.supplyRequest.findFirst({ where: { id, companyId: a.companyId }, include: { lines: true } });
    if (!r) throw new NotFoundException('الطلب غير موجود');
    if ((!inScope(a, r.branchId) && !inScope(a, r.sourceId)) || notMine(a, r)) throw new ForbiddenException('هذا الطلب خارج نطاق صلاحيتك');
    const [items, names, users] = await Promise.all([
      this.prisma.inventoryItem.findMany({
        where: { id: { in: r.lines.map((l) => l.itemId) } },
        select: { id: true, name: true, baseUnit: true, storageUnit: true, storageFactor: true, shelfLifeDays: true, sku: true, sapCode: true },
      }),
      this.branchNames(a.companyId, [r.branchId, r.sourceId]),
      this.prisma.user.findMany({
        where: { id: { in: [r.createdById, r.reviewedById, r.approvedById, r.issuedById, r.receivedById].filter((x): x is string => !!x) } },
        select: { id: true, name: true },
      }),
    ]);
    const who = (id: string | null) => users.find((u) => u.id === id)?.name ?? null;
    const flow = await this.flow(a.companyId);
    // بانتظار الصرف: قائمة التجهيز بالأقرب انتهاءً من المستودع
    const lots = r.status === 'APPROVED' ? await lotsOnHand(this.prisma, a.companyId, r.sourceId, r.lines.map((l) => l.itemId)) : null;
    const creditNotes = r.franchiseeId
      ? await this.prisma.supplyCreditNote.findMany({
        where: { requestId: id }, orderBy: { createdAt: 'asc' },
        select: { id: true, number: true, source: true, status: true, reason: true, netAmount: true, vatAmount: true, totalAmount: true, createdAt: true, decisionNote: true,
          lines: { select: { lineId: true, netAmount: true } },
        },
      })
      : [];
    return {
      ...r,
      creditNotes,
      waitingFor: waitingFor(r.status),
      stages: r.franchiseeId ? flow.franchise : flow.owned,
      receivePrice: flow.receivePrice,
      branchName: names.get(r.branchId) ?? '', sourceName: names.get(r.sourceId) ?? '',
      createdBy: who(r.createdById), reviewedBy: who(r.reviewedById), approvedBy: who(r.approvedById),
      issuedBy: who(r.issuedById), receivedBy: who(r.receivedById),
      lines: r.lines.map((l) => {
        const i = items.find((x) => x.id === l.itemId);
        return {
          ...l,
          name: i?.name ?? '', baseUnit: i?.baseUnit ?? '', storageUnit: i?.storageUnit ?? null,
          storageFactor: i?.storageFactor.toString() ?? '1', shelfLifeDays: i?.shelfLifeDays ?? null,
          sku: i?.sku ?? null, sapCode: i?.sapCode ?? null,
          suggestedQty: l.suggestedQty?.toString() ?? null, requestedQty: l.requestedQty.toString(),
          approvedQty: l.approvedQty?.toString() ?? null, issuedQty: l.issuedQty?.toString() ?? null,
          receivedQty: l.receivedQty?.toString() ?? null, unitPrice: l.unitPrice?.toString() ?? null,
          pickLots: lots ? pickFefo(lots.get(l.itemId) ?? [], Fx.of(l.approvedQty ?? l.requestedQty)) : null,
        };
      }),
    };
  }

  /** طلب جديد من فرع: مسودة، أو يُرسل مباشرة */
  async create(a: Actor, v: { branchId: string; sourceId?: string | null; urgent?: boolean; note?: string; lines: LineInput[]; submit?: boolean }) {
    if (!inScope(a, v.branchId)) throw new ForbiddenException('هذا الفرع خارج نطاق صلاحيتك');
    const branch = await this.branchOf(a.companyId, v.branchId);
    if (branch.locationType !== 'STORE') throw new BadRequestException('الطلب من فرع بيع، لا من مستودع');
    const sourceId = v.sourceId || branch.supplySourceId;
    if (!sourceId) throw new BadRequestException('حدد المستودع الذي يورّد لهذا الفرع في بيانات الفرع');
    const source = await this.branchOf(a.companyId, sourceId);
    if (source.id === branch.id || source.ownership === 'FRANCHISE') throw new BadRequestException('المورّد مستودع أو فرع مملوك غير الطالب');
    const lines = await this.cleanLines(a.companyId, v.lines);
    const flow = await this.flow(a.companyId);
    const stages = branch.ownership === 'FRANCHISE' ? flow.franchise : flow.owned;
    const created = await this.prisma.$transaction(async (tx) => {
      const number = await nextNumber(tx, a.companyId, 'SUPPLY_REQUEST', 'SR');
      return tx.supplyRequest.create({
        data: {
          companyId: a.companyId, number, branchId: branch.id, sourceId: source.id,
          franchiseeId: branch.ownership === 'FRANCHISE' ? branch.franchiseeId : null,
          deliveryMode: branch.deliveryMode, urgent: !!v.urgent, note: v.note?.trim() || null,
          via: a.via ?? 'DASHBOARD', createdById: a.userId ?? null,
          ...(v.submit ? { status: afterSubmit(stages), submittedAt: new Date() } : {}),
          lines: { create: lines },
        },
      });
    }, TX);
    return this.get(a, created.id);
  }

  async updateDraft(a: Actor, id: string, v: { urgent?: boolean; note?: string; lines: LineInput[] }) {
    const r = await this.load(a, id, 'branch');
    if (r.status !== 'DRAFT') throw new BadRequestException('يُعدّل الطلب قبل إرساله فقط');
    const lines = await this.cleanLines(a.companyId, v.lines);
    await this.prisma.$transaction([
      this.prisma.supplyRequestLine.deleteMany({ where: { requestId: id } }),
      this.prisma.supplyRequest.update({ where: { id }, data: { urgent: !!v.urgent, note: v.note?.trim() || null, lines: { create: lines } } }),
    ]);
    return this.get(a, id);
  }

  async submit(a: Actor, id: string) {
    const r = await this.load(a, id, 'branch');
    const stages = await this.stagesOf(r);
    await this.transition(id, 'DRAFT', { status: afterSubmit(stages), submittedAt: new Date() });
    return this.get(a, id);
  }

  /** المبيعات: تعديل الكميات المعتمدة، وتسعير طلب الامتياز من قائمة الأسعار */
  async review(a: Actor, id: string, v: { lines?: { lineId: string; approvedQty: string }[]; note?: string }) {
    const r = await this.load(a, id, 'any');
    sellerOnly(a, r);
    if (r.status !== 'SUBMITTED') throw new ConflictException('الطلب ليس بانتظار المراجعة');
    const stages = await this.stagesOf(r);
    await this.prisma.$transaction(async (tx) => {
      await this.applyApproved(tx, r.lines, v.lines);
      await this.price(tx, r.id);
      const n = await tx.supplyRequest.updateMany({
        where: { id, status: 'SUBMITTED' },
        data: { status: afterReview(stages), reviewedAt: new Date(), reviewedById: a.userId ?? null, ...(v.note ? { note: v.note } : {}) },
      });
      if (!n.count) throw new ConflictException('تغيّرت حالة الطلب، أعد التحميل');
    }, TX);
    return this.get(a, id);
  }

  /** المالية: اعتماد الطلب (أمر البيع للامتياز) */
  async approve(a: Actor, id: string, v: { lines?: { lineId: string; approvedQty: string }[] }) {
    const r = await this.load(a, id, 'any');
    sellerOnly(a, r);
    if (r.status !== 'REVIEWED') throw new ConflictException('الطلب ليس بانتظار الاعتماد');
    await this.prisma.$transaction(async (tx) => {
      await this.applyApproved(tx, r.lines, v.lines);
      await this.price(tx, r.id);
      const n = await tx.supplyRequest.updateMany({ where: { id, status: 'REVIEWED' }, data: { status: 'APPROVED', approvedAt: new Date(), approvedById: a.userId ?? null } });
      if (!n.count) throw new ConflictException('تغيّرت حالة الطلب، أعد التحميل');
    }, TX);
    return this.get(a, id);
  }

  async reject(a: Actor, id: string, reason: string) {
    const r = await this.load(a, id, 'any');
    sellerOnly(a, r);
    if (!['SUBMITTED', 'REVIEWED', 'APPROVED'].includes(r.status)) throw new ConflictException('لا يُرفض الطلب في حالته الحالية');
    if (!reason?.trim()) throw new BadRequestException('اكتب سبب الرفض');
    await this.transition(id, r.status, { status: 'REJECTED', rejectReason: reason.trim() });
    return this.get(a, id);
  }

  async cancel(a: Actor, id: string) {
    const r = await this.load(a, id, 'branch');
    if (!['DRAFT', 'SUBMITTED', 'REVIEWED'].includes(r.status)) throw new ConflictException('يُلغى الطلب قبل اعتماده فقط');
    await this.transition(id, r.status, { status: 'CANCELLED' });
    return this.get(a, id);
  }

  /**
   * المستودع: صرف الكميات الفعلية. تخرج من المستودع بمتوسط تكلفته.
   * فرع مملوك: إلى «مخزون بالطريق» حتى يستلمه الفرع.
   * فرع امتياز: بيع بفاتورة توريد وذمة على شركة الامتياز، وتكلفة مبيعات على المنشأة.
   */
  async issue(a: Actor, id: string, v: { lines?: { lineId: string; issuedQty: string }[]; handedTo?: string }) {
    const pre = await this.load(a, id, 'any');
    if (!inScope(a, pre.sourceId)) throw new ForbiddenException('الصرف من مستودع خارج نطاقك');
    if (pre.status !== 'APPROVED') throw new ConflictException('الطلب ليس بانتظار الصرف');
    if (pre.deliveryMode === 'PICKUP' && !v.handedTo?.trim()) throw new BadRequestException('اكتب اسم مستلم الفرع (السائق)');
    await this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ status: string }[]>`SELECT status::text FROM "SupplyRequest" WHERE id = ${id}::uuid FOR UPDATE`;
      if (locked?.status !== 'APPROVED') throw new ConflictException('تغيّرت حالة الطلب، أعد التحميل');
      const r = await tx.supplyRequest.findUniqueOrThrow({ where: { id }, include: { lines: true } });
      const franchise = !!r.franchiseeId;
      if (franchise) await this.price(tx, r.id);
      // ترتيب ثابت للأصناف: صرف طلبات كثيرة معًا من المستودع نفسه يقفل أرصدته بالترتيب نفسه فلا يتشابك (deadlock)
      const lines = (franchise ? await tx.supplyRequestLine.findMany({ where: { requestId: id } }) : r.lines).sort((x, y) => (x.itemId < y.itemId ? -1 : x.itemId > y.itemId ? 1 : 0));
      const base = { companyId: r.companyId, refType: 'SUPPLY', refId: r.id, userId: a.userId ?? null };
      const jl: JLine[] = [];
      let cost = 0, net = 0, issuedAny = false;
      // الصرف بالأقرب انتهاءً: الدفعات المتاحة في المستودع قبل الخصم
      const lots = await lotsOnHand(tx, r.companyId, r.sourceId, lines.map((l) => l.itemId));
      for (const l of lines) {
        const given = v.lines?.find((x) => x.lineId === l.id);
        const qty = given ? Fx.of(given.issuedQty) : Fx.of(l.approvedQty ?? l.requestedQty);
        if (qty.isNeg()) throw new BadRequestException('كمية الصرف لا تكون سالبة');
        let value = 0, amount = 0;
        const issueLots = qty.isPos() ? pickFefo(lots.get(l.itemId) ?? [], qty) : [];
        if (qty.isPos()) {
          issuedAny = true;
          const p = (await move(tx, { ...base, branchId: r.sourceId, itemId: l.itemId, refLineId: l.id, type: franchise ? 'SUPPLY_SALE' : 'TRANSFER_OUT' }, { kind: 'issueAvg', qty }))!;
          value = -p.inventory;
          jl.push({ account: '1300', amount: p.inventory, branchId: r.sourceId, itemId: l.itemId });
          jl.push({ account: franchise ? '5100' : '1310', amount: value, branchId: r.sourceId });
          if (franchise) {
            if (!l.unitPrice) throw new BadRequestException('صنف بلا سعر في قائمة أسعار التوريد');
            amount = Fx.of(l.unitPrice).mul(qty).round();
          }
        }
        cost += value;
        net += amount;
        await tx.supplyRequestLine.update({ where: { id: l.id }, data: { issuedQty: qty.toFixed(4), issuedValue: value, lineAmount: amount, issueLots: issueLots.length ? issueLots : Prisma.DbNull } });
      }
      if (!issuedAny) throw new BadRequestException('لا كمية للصرف');
      let invoice: { taxRateBp: number; netAmount: number; vatAmount: number; totalAmount: number; invoiceNumber: string } | null = null;
      if (franchise) {
        const source = await tx.branch.findUniqueOrThrow({ where: { id: r.sourceId }, select: { countryCode: true, taxRateBp: true } });
        const taxRateBp = source.taxRateBp ?? countryOf(source.countryCode).defaultTaxBp ?? 0;
        const vat = Math.round((net * taxRateBp) / 10000);
        jl.push({ account: '1200', amount: net + vat, branchId: r.branchId, franchiseeId: r.franchiseeId! });
        jl.push({ account: '4200', amount: -net, branchId: r.sourceId });
        jl.push({ account: '2200', amount: -vat, branchId: r.sourceId });
        invoice = { taxRateBp, netAmount: net, vatAmount: vat, totalAmount: net + vat, invoiceNumber: await nextNumber(tx, r.companyId, 'SUPPLY_INVOICE', 'SI') };
      }
      await journal(tx, {
        companyId: r.companyId, branchId: r.sourceId, date: await businessDay(tx, r.companyId, r.sourceId), refType: 'SUPPLY', refId: r.id,
        memo: `${franchise ? `فاتورة توريد ${invoice!.invoiceNumber} — طلب` : 'صرف طلب توريد'} ${r.number}`,
        lines: jl,
      });
      // فاتورة الامتياز ضريبية قياسية: تُصدَّق من هيئة الزكاة قبل خروج البضاعة، وفشل التصديق يلغي الصرف كله
      if (franchise && invoice) {
        const issuedLines = await tx.supplyRequestLine.findMany({ where: { requestId: id, issuedQty: { gt: 0 } } });
        const names = await tx.inventoryItem.findMany({ where: { id: { in: issuedLines.map((l) => l.itemId) } }, select: { id: true, name: true } });
        await clearSupplyDocument(tx, {
          companyId: r.companyId, requestId: r.id, type: 'INVOICE', number: invoice.invoiceNumber,
          sourceId: r.sourceId, franchiseeId: r.franchiseeId!,
          lines: supplyLines(
            issuedLines.map((l) => ({ name: names.find((n) => n.id === l.itemId)?.name ?? 'صنف', quantity: Number(l.issuedQty), net: l.lineAmount })),
            invoice.taxRateBp, invoice.vatAmount,
          ),
          subtotal: invoice.netAmount, vatAmount: invoice.vatAmount, total: invoice.totalAmount,
        });
      }
      await tx.supplyRequest.update({
        where: { id },
        data: { status: 'ISSUED', issuedAt: new Date(), issuedById: a.userId ?? null, handedTo: v.handedTo?.trim() || null, costValue: cost, ...(invoice ?? {}) },
      });
    }, TX);
    return this.get(a, id);
  }

  /**
   * إرجاع طلب مصروف لم يصل (تعذّر تسليمه) إلى المستودع المصدر، وإلغاؤه:
   * الكميات تعود لرصيد المستودع بتكلفة صرفها. فرع مملوك: يُقفل «مخزون بالطريق».
   * فرع امتياز: تُعكس تكلفة المبيعات، ويُصدر إشعار دائن بكامل الفاتورة (ويُصدَّق إن كانت الفاتورة مصدّقة).
   */
  async returnToSource(a: Actor, id: string, reason: string) {
    const pre = await this.load(a, id, 'any');
    if (!inScope(a, pre.sourceId)) throw new ForbiddenException('الإرجاع إلى مستودع خارج نطاقك');
    if (pre.status !== 'ISSUED') throw new ConflictException('يُرجع الطلب المصروف الذي لم يُستلم فقط');
    const why = reason.trim() || 'تعذّر التسليم';
    await this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ status: string }[]>`SELECT status::text FROM "SupplyRequest" WHERE id = ${id}::uuid FOR UPDATE`;
      if (locked?.status !== 'ISSUED') throw new ConflictException('تغيّرت حالة الطلب، أعد التحميل');
      const r = await tx.supplyRequest.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { itemId: 'asc' } } } });
      const franchise = !!r.franchiseeId;
      const base = { companyId: r.companyId, refType: 'SUPPLY_RETURN', refId: r.id, userId: a.userId ?? null };
      const jl: JLine[] = [];
      const back: { lineId: string; itemId: string; quantity: Fx; net: number }[] = [];
      for (const l of r.lines) {
        const issued = Fx.of(l.issuedQty ?? 0);
        if (!issued.isPos()) continue;
        const sentLot = ((l.issueLots as { expiryDate: string | null }[] | null) ?? []).map((x) => x.expiryDate).filter((x): x is string => !!x).sort()[0];
        const p = (await move(
          tx,
          { ...base, branchId: r.sourceId, itemId: l.itemId, refLineId: l.id, type: 'TRANSFER_IN', expiryDate: sentLot ? new Date(`${sentLot}T00:00:00Z`) : null },
          { kind: 'receive', qty: issued, unitCost: Fx.of(l.issuedValue).div(issued), exactCounterpart: l.issuedValue },
        ))!;
        jl.push({ account: '1300', amount: p.inventory, branchId: r.sourceId, itemId: l.itemId });
        jl.push({ account: '5400', amount: p.variance, branchId: r.sourceId });
        // مملوك: يُقفل المخزون بالطريق. امتياز: تُعكس تكلفة المبيعات
        jl.push({ account: franchise ? '5100' : '1310', amount: -l.issuedValue, branchId: r.sourceId });
        back.push({ lineId: l.id, itemId: l.itemId, quantity: issued, net: l.lineAmount });
      }
      await journal(tx, { companyId: r.companyId, branchId: r.sourceId, date: await businessDay(tx, r.companyId, r.sourceId), refType: 'SUPPLY_RETURN', refId: r.id, memo: `إرجاع طلب توريد ${r.number} للمستودع: ${why}`, lines: jl });
      if (franchise) {
        await createCreditNote(tx, r, { source: 'SHORTAGE', status: 'APPROVED', reason: `مرتجع للمستودع (لم يُسلَّم): ${why}`, lines: back, userId: a.userId ?? null });
      }
      await tx.supplyRequest.update({ where: { id }, data: { status: 'CANCELLED', rejectReason: `أُرجع للمستودع: ${why}` } });
    }, TX);
    return this.get(a, id);
  }

  /**
   * الفرع: استلام ما وصل فعلًا. النقص يحتاج سببًا.
   * مملوك: يدخل رصيد الفرع بتكلفة الصرف، والنقص عجز نقل على المنشأة.
   * امتياز: يدخل رصيد الفرع بسعر الفاتورة (تكلفة شركة الامتياز). وإن سجّل الفرع سعرًا أقل (خصم على الفاتورة)
   * يُنشأ إشعار دائن بالفرق يُرحَّل فورًا أو يعتمده المالية حسب إعداد «سعر الاستلام»، ويُعاد تقييم المخزون بالسعر الجديد.
   */
  async receive(
    a: Actor, id: string,
    v: { lines: { lineId: string; receivedQty: string; shortReason?: string; shortReasonCode?: string; expiryDate?: string; unitPrice?: string; priceReason?: string }[] },
  ) {
    const pre = await this.load(a, id, 'branch');
    if (pre.status !== 'ISSUED') throw new ConflictException('الطلب ليس بانتظار الاستلام');
    const rp = (await this.flow(a.companyId)).receivePrice;
    await this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ status: string }[]>`SELECT status::text FROM "SupplyRequest" WHERE id = ${id}::uuid FOR UPDATE`;
      if (locked?.status !== 'ISSUED') throw new ConflictException('تغيّرت حالة الطلب، أعد التحميل');
      const r = await tx.supplyRequest.findUniqueOrThrow({ where: { id }, include: { lines: true } });
      const franchise = !!r.franchiseeId;
      const items = await tx.inventoryItem.findMany({ where: { id: { in: r.lines.map((l) => l.itemId) } }, select: { id: true, shelfLifeDays: true } });
      const base = { companyId: r.companyId, refType: 'SUPPLY', refId: r.id, userId: a.userId ?? null };
      const jl: JLine[] = [];
      const shortages: { lineId: string; itemId: string; quantity: Fx; net: number }[] = [];
      // خصم السعر عند الاستلام (امتياز): فرق سعر الفاتورة عن السعر المسجّل × الكمية المستلمة
      const priceNotes: { lineId: string; itemId: string; quantity: Fx; net: number; status: 'APPROVED' | 'PENDING'; reason: string }[] = [];
      const now = new Date();
      const reasonText = new Map<string, string>();
      for (const l of r.lines) {
        const issued = Fx.of(l.issuedQty ?? 0);
        if (!issued.isPos()) continue;
        const given = v.lines.find((x) => x.lineId === l.id);
        const got = given ? Fx.of(given.receivedQty) : issued;
        if (got.isNeg() || got.cmp(issued) > 0) throw new BadRequestException('الكمية المستلمة بين صفر والمصروف');
        const short = got.cmp(issued) < 0;
        // السبب من قائمة الأسباب في الإعدادات (أو نص من عميل قديم يُطابق بالاسم)
        const reason = short ? await resolveReason(tx, r.companyId, 'RECEIPT_SHORT', given?.shortReasonCode, given?.shortReason) : null;
        if (short && !reason) throw new BadRequestException('اختر سبب النقص لكل صنف وصل أقل من المصروف');
        if (reason) reasonText.set(l.id, reason.text);
        const share = (total: number) => (got.cmp(issued) === 0 ? total : got.mul(total).div(issued).round());
        // الانتهاء: ما كتبه المستلم، وإلا أقرب دفعة صُرفت من المستودع، وإلا صلاحية الصنف من اليوم
        const shelf = items.find((i) => i.id === l.itemId)?.shelfLifeDays;
        const sentLot = ((l.issueLots as { expiryDate: string | null }[] | null) ?? []).map((x) => x.expiryDate).filter((x): x is string => !!x).sort()[0];
        const expiry = given?.expiryDate ? new Date(`${given.expiryDate.slice(0, 10)}T00:00:00Z`)
          : sentLot ? new Date(`${sentLot}T00:00:00Z`)
            : shelf ? new Date(now.getTime() + shelf * 86400_000) : null;
        // سعر الاستلام: ما كتبه الفرع إن اختلف عن سعر الفاتورة (للامتياز فقط؛ الفرع المملوك يستلم بتكلفة المستودع)
        let newPrice: Fx | null = null;
        if (franchise && got.isPos() && given?.unitPrice != null && given.unitPrice !== '') {
          const p = Fx.of(given.unitPrice);
          const list = Fx.of(l.unitPrice ?? 0);
          if (p.isNeg()) throw new BadRequestException('سعر الاستلام لا يكون سالبًا');
          if (p.toFixed(6) !== list.toFixed(6)) {
            if (p.cmp(list) > 0) throw new BadRequestException('سعر الاستلام لا يتجاوز سعر فاتورة التوريد؛ يُصحَّح سعر الفاتورة من المبيعات');
            const decision = receivePriceDecision(rp, Number(list.toFixed(6)), Number(p.toFixed(6)));
            if (!decision) throw new BadRequestException('تعديل السعر عند الاستلام غير مفعّل في إعدادات التوريد؛ استلم بسعر الفاتورة');
            if (!given.priceReason?.trim()) throw new BadRequestException('اكتب سبب اختلاف السعر لكل صنف استُلم بسعر مختلف (مثل: خصم على الفاتورة)');
            newPrice = p;
            priceNotes.push({
              lineId: l.id, itemId: l.itemId, quantity: got, net: list.sub(p).mul(got).round(),
              status: decision === 'APPLIED' ? 'APPROVED' : 'PENDING', reason: given.priceReason.trim(),
            });
          }
        }
        if (got.isPos()) {
          const amount = franchise ? share(l.lineAmount) : share(l.issuedValue);
          const p = (await move(
            tx,
            { ...base, branchId: r.branchId, itemId: l.itemId, refLineId: l.id, type: franchise ? 'SUPPLY_RECEIPT' : 'TRANSFER_IN', expiryDate: expiry },
            { kind: 'receive', qty: got, unitCost: Fx.of(amount).div(got), exactCounterpart: amount },
          ))!;
          if (!franchise) {
            jl.push({ account: '1300', amount: p.inventory, branchId: r.branchId, itemId: l.itemId });
            jl.push({ account: '5400', amount: p.variance, branchId: r.branchId });
          }
        }
        if (!franchise) {
          jl.push({ account: '5250', amount: l.issuedValue - share(l.issuedValue), branchId: r.branchId });
          jl.push({ account: '1310', amount: -l.issuedValue, branchId: r.sourceId });
        } else if (short) {
          shortages.push({ lineId: l.id, itemId: l.itemId, quantity: issued.sub(got), net: l.lineAmount - share(l.lineAmount) });
        }
        await tx.supplyRequestLine.update({
          where: { id: l.id },
          data: {
            receivedQty: got.toFixed(4), shortReason: reason?.text ?? null, shortReasonCode: reason?.code ?? null, expiryDate: expiry,
            receivedUnitPrice: newPrice ? newPrice.toFixed(6) : null, priceReason: newPrice ? given!.priceReason!.trim() : null,
          },
        });
      }
      if (!franchise) {
        await journal(tx, { companyId: r.companyId, branchId: r.branchId, date: await businessDay(tx, r.companyId, r.branchId, now), refType: 'SUPPLY_RECEIPT', refId: r.id, memo: `استلام طلب توريد ${r.number}`, lines: jl });
      }
      // نقص الامتياز: إشعار دائن بقيمته على الفاتورة (فوري أو باعتماد المالية أو لا شيء، حسب الإعداد)
      if (franchise && shortages.length) {
        const why = [...new Set(shortages.map((s) => reasonText.get(s.lineId)).filter(Boolean))].join('، ');
        await createCreditNote(tx, r, { source: 'SHORTAGE', reason: `نقص في الاستلام${why ? `: ${why}` : ''}`, lines: shortages, userId: a.userId ?? null });
      }
      // خصم السعر: فوري (APPROVED) يُرحَّل ويخفّض قيمة المخزون، والمعلّق ينتظر المالية ويدخل المخزون بسعر الفاتورة حتى يُعتمد
      for (const status of ['APPROVED', 'PENDING'] as const) {
        const rows = priceNotes.filter((n) => n.status === status);
        if (!rows.length) continue;
        const why = [...new Set(rows.map((n) => n.reason))].join('، ');
        await createCreditNote(tx, r, { source: 'PRICE', status, reason: `خصم على الفاتورة عند الاستلام: ${why}`, lines: rows, userId: a.userId ?? null });
      }
      await tx.supplyRequest.update({ where: { id }, data: { status: 'RECEIVED', receivedAt: now, receivedById: a.userId ?? null } });
    }, TX);
    // استلام الفرع إثبات تسليم لمحطته في الرحلة إن لم يسجّله السائق
    const who = a.userId ? (await this.prisma.user.findUnique({ where: { id: a.userId }, select: { name: true } }))?.name : null;
    await stopDeliveredByReceipt(this.prisma, id, who ?? 'الفرع').catch(() => undefined);
    return this.get(a, id);
  }

  // ═════════════ التزام الامتياز ═════════════

  /**
   * لكل فرع امتياز ومادة إلزامية: ما استهلكه نظريًا من مبيعات كاشيره (المبيعات × الوصفات)،
   * مقابل ما كان عنده في أول الفترة وما استلمه من المنشأة خلالها.
   * الاستهلاك فوق المتاح يعني شراءً من خارج المنشأة. يُقيَّم بسعر التوريد الساري.
   */
  async compliance(a: Actor, from: Date, to: Date) {
    const branches = await this.prisma.branch.findMany({
      where: { companyId: a.companyId, ownership: 'FRANCHISE', ...(a.branchIds ? { id: { in: a.branchIds } } : {}) },
      select: { id: true, name: true, franchiseeId: true, franchisee: { select: { name: true } } },
      orderBy: { name: 'asc' },
    });
    const items = await this.prisma.inventoryItem.findMany({
      where: { companyId: a.companyId, franchisePolicy: 'MANDATORY', supplyMode: 'WAREHOUSE' },
      select: { id: true, name: true, baseUnit: true, storageUnit: true, storageFactor: true },
    });
    if (!branches.length || !items.length) return { from, to, branches: [] };
    const bIds = branches.map((b) => b.id), iIds = items.map((i) => i.id);
    const [used, supplied, opening] = await Promise.all([
      this.prisma.$queryRaw<{ branchId: string; itemId: string; qty: string }[]>`
        SELECT "branchId"::text, "itemId"::text, (-SUM("quantity"))::text AS qty FROM "StockMovement"
        WHERE "branchId" = ANY(${bIds}::uuid[]) AND "itemId" = ANY(${iIds}::uuid[])
          AND "type" IN ('SALE', 'SALE_REVERSAL') AND "createdAt" >= ${from} AND "createdAt" < ${to}
        GROUP BY 1, 2`,
      this.prisma.$queryRaw<{ branchId: string; itemId: string; qty: string }[]>`
        SELECT r."branchId"::text, l."itemId"::text, SUM(COALESCE(l."receivedQty", l."issuedQty"))::text AS qty
        FROM "SupplyRequestLine" l JOIN "SupplyRequest" r ON r.id = l."requestId"
        WHERE r."branchId" = ANY(${bIds}::uuid[]) AND l."itemId" = ANY(${iIds}::uuid[])
          AND r.status IN ('ISSUED', 'RECEIVED') AND r."issuedAt" >= ${from} AND r."issuedAt" < ${to}
        GROUP BY 1, 2`,
      this.prisma.$queryRaw<{ branchId: string; itemId: string; qty: string }[]>`
        SELECT DISTINCT ON ("branchId", "itemId") "branchId"::text, "itemId"::text, "qtyAfter"::text AS qty FROM "StockMovement"
        WHERE "branchId" = ANY(${bIds}::uuid[]) AND "itemId" = ANY(${iIds}::uuid[]) AND "createdAt" < ${from}
        ORDER BY "branchId", "itemId", "createdAt" DESC`,
    ]);
    const get = (rows: { branchId: string; itemId: string; qty: string }[], b: string, i: string) =>
      Fx.of(rows.find((r) => r.branchId === b && r.itemId === i)?.qty ?? 0);
    const out = [];
    for (const b of branches) {
      const prices = await this.pricesFor(this.prisma, a.companyId, b.franchiseeId, iIds, to);
      const lines = items.map((i) => {
        const consumed = get(used, b.id, i.id);
        const got = get(supplied, b.id, i.id);
        const open = Fx.ZERO.max(get(opening, b.id, i.id));
        const gap = Fx.ZERO.max(consumed.sub(got).sub(open));
        const price = prices.get(i.id);
        return {
          itemId: i.id, name: i.name, baseUnit: i.baseUnit, storageUnit: i.storageUnit, storageFactor: i.storageFactor.toString(),
          consumed: consumed.toFixed(4), supplied: got.toFixed(4), opening: open.toFixed(4), gap: gap.toFixed(4),
          gapValue: price ? price.mul(gap).round() : null,
          coverage: consumed.isPos() ? Math.min(100, Math.round(got.add(open).div(consumed).toNumber() * 100)) : null,
        };
      }).filter((l) => Fx.of(l.consumed).isPos() || Fx.of(l.supplied).isPos());
      const gapValue = lines.reduce((s, l) => s + (l.gapValue ?? 0), 0);
      out.push({
        branchId: b.id, branchName: b.name, franchiseeId: b.franchiseeId, franchiseeName: b.franchisee?.name ?? '',
        gapValue, gapItems: lines.filter((l) => Fx.of(l.gap).isPos()).length, lines,
      });
    }
    out.sort((x, y) => y.gapValue - x.gapValue);
    return { from, to, branches: out };
  }

  // ═════════════ أدوات ═════════════

  private async load(a: Actor, id: string, side: 'branch' | 'any') {
    const r = await this.prisma.supplyRequest.findFirst({ where: { id, companyId: a.companyId }, include: { lines: true } });
    if (!r) throw new NotFoundException('الطلب غير موجود');
    const ok = side === 'branch' ? inScope(a, r.branchId) : inScope(a, r.branchId) || inScope(a, r.sourceId);
    if (!ok || notMine(a, r)) throw new ForbiddenException('هذا الطلب خارج نطاق صلاحيتك');
    return r;
  }

  private async stagesOf(r: { companyId: string; franchiseeId: string | null }) {
    const flow = await this.flow(r.companyId);
    return r.franchiseeId ? flow.franchise : flow.owned;
  }

  private async transition(id: string, from: SupplyStatus, data: Prisma.SupplyRequestUpdateManyMutationInput) {
    const n = await this.prisma.supplyRequest.updateMany({ where: { id, status: from }, data });
    if (!n.count) throw new ConflictException('تغيّرت حالة الطلب، أعد التحميل');
  }

  private async applyApproved(tx: Tx, lines: { id: string }[], given?: { lineId: string; approvedQty: string }[]) {
    for (const g of given ?? []) {
      if (!lines.some((l) => l.id === g.lineId)) throw new BadRequestException('سطر لا يتبع هذا الطلب');
      const q = Fx.of(g.approvedQty);
      if (q.isNeg()) throw new BadRequestException('الكمية لا تكون سالبة');
      await tx.supplyRequestLine.update({ where: { id: g.lineId }, data: { approvedQty: q.toFixed(4) } });
    }
  }

  /** تسعير طلب الامتياز من قائمة الأسعار السارية (لا شيء للفرع المملوك) */
  private async price(tx: Tx, requestId: string) {
    const r = await tx.supplyRequest.findUniqueOrThrow({ where: { id: requestId }, include: { lines: true } });
    if (!r.franchiseeId) return;
    const prices = await this.pricesFor(tx, r.companyId, r.franchiseeId, r.lines.map((l) => l.itemId));
    const missing = r.lines.filter((l) => !prices.has(l.itemId));
    if (missing.length) {
      const names = await tx.inventoryItem.findMany({ where: { id: { in: missing.map((m) => m.itemId) } }, select: { name: true } });
      throw new BadRequestException(`لا سعر توريد ساري لـ: ${names.map((n) => n.name).join('، ')}`);
    }
    let net = 0;
    for (const l of r.lines) {
      const unit = prices.get(l.itemId)!;
      const amount = unit.mul(qtyOf(l)).round();
      net += amount;
      await tx.supplyRequestLine.update({ where: { id: l.id }, data: { unitPrice: unit.toFixed(6), lineAmount: amount } });
    }
    await tx.supplyRequest.update({ where: { id: requestId }, data: { netAmount: net } });
  }

  private async cleanLines(companyId: string, lines: LineInput[]) {
    const clean = lines.filter((l) => Fx.of(l.quantity).isPos());
    if (!clean.length) throw new BadRequestException('أضف صنفًا واحدًا على الأقل بكمية');
    if (new Set(clean.map((l) => l.itemId)).size !== clean.length) throw new BadRequestException('الصنف مكرر في الطلب');
    const items = await this.prisma.inventoryItem.findMany({ where: { companyId, id: { in: clean.map((l) => l.itemId) } }, select: { id: true, isActive: true, supplyMode: true, name: true } });
    if (items.length !== clean.length) throw new BadRequestException('صنف مخزون غير موجود');
    const direct = items.filter((i) => i.supplyMode === 'SUPPLIER');
    if (direct.length) throw new BadRequestException(`يورّده المورّد مباشرة للفروع: ${direct.map((i) => i.name).join('، ')}`);
    return clean.map((l) => ({
      itemId: l.itemId, requestedQty: Fx.of(l.quantity).toFixed(4),
      suggestedQty: l.suggestedQty != null && l.suggestedQty !== '' ? Fx.of(l.suggestedQty).toFixed(4) : null,
    }));
  }

  private async checkItems(companyId: string, ids: string[]) {
    const n = await this.prisma.inventoryItem.count({ where: { companyId, id: { in: ids } } });
    if (n !== new Set(ids).size) throw new BadRequestException('صنف مخزون غير موجود');
  }

  // ═════════════ الصلاحية ═════════════

  /**
   * الدفعات القريبة من الانتهاء أو المنتهية في موقع: الكمية الباقية وقيمتها بمتوسط التكلفة.
   * [days]: ما ينتهي خلال هذه الأيام (والمنتهي قبل اليوم).
   */
  async expiring(a: Actor, branchId: string, days: number) {
    if (!inScope(a, branchId)) throw new ForbiddenException('الموقع خارج نطاقك');
    await this.branchOf(a.companyId, branchId);
    const lots = await lotsOnHand(this.prisma, a.companyId, branchId);
    const ids = [...lots.keys()];
    const [items, levels] = await Promise.all([
      this.prisma.inventoryItem.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, baseUnit: true, storageUnit: true, storageFactor: true } }),
      this.prisma.stockLevel.findMany({ where: { branchId, itemId: { in: ids } }, select: { itemId: true, quantity: true, value: true } }),
    ]);
    const today = new Date().toISOString().slice(0, 10);
    const limit = new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);
    const dayMs = 86400_000;
    const rows = [];
    let unknown = 0;
    for (const [itemId, list] of lots) {
      const i = items.find((x) => x.id === itemId);
      const lv = levels.find((x) => x.itemId === itemId);
      const avg = lv && Number(lv.quantity) > 0 ? Number(lv.value) / Number(lv.quantity) : 0;
      for (const l of list) {
        if (!l.expiryDate) { unknown++; continue; }
        if (l.expiryDate > limit) continue;
        rows.push({
          itemId, name: i?.name ?? '', baseUnit: i?.baseUnit ?? '', storageUnit: i?.storageUnit ?? null, storageFactor: i?.storageFactor.toString() ?? '1',
          expiryDate: l.expiryDate, qty: l.qty.toFixed(4), value: Math.round(Number(l.qty.toFixed(4)) * avg),
          daysLeft: Math.round((Date.parse(l.expiryDate) - Date.parse(today)) / dayMs),
        });
      }
    }
    rows.sort((x, y) => x.expiryDate.localeCompare(y.expiryDate) || x.name.localeCompare(y.name, 'ar'));
    return { branchId, days, rows, expiredValue: rows.filter((x) => x.daysLeft < 0).reduce((s, x) => s + x.value, 0), soonValue: rows.filter((x) => x.daysLeft >= 0).reduce((s, x) => s + x.value, 0), unknownLots: unknown };
  }

  private async branchOf(companyId: string, id: string) {
    const b = await this.prisma.branch.findFirst({ where: { id, companyId } });
    if (!b) throw new BadRequestException('الفرع غير موجود');
    return b;
  }

  private async branchNames(companyId: string, ids: string[]) {
    const bs = await this.prisma.branch.findMany({ where: { companyId, id: { in: [...new Set(ids)] } }, select: { id: true, name: true } });
    return new Map(bs.map((b) => [b.id, b.name]));
  }
}
