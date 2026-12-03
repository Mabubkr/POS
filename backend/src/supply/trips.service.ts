import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { Fx } from '../inventory/fx';
import { nextNumber } from '../inventory/ledger';
import { Actor, SupplyService } from './supply.service';
import { completeIfDone } from './trip-stops';

type Db = PrismaService | Prisma.TransactionClient;

const inScope = (a: Actor, id: string) => !a.branchIds || a.branchIds.includes(id);
const day = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00Z`);
/** رابط السائق: 32 حرفًا عشوائيًا لا يُخمَّن */
const newToken = () => randomBytes(24).toString('base64url');

export interface TripInput {
  date: string;
  sourceId: string;
  vehicleId?: string | null;
  driverName?: string | null;
  driverPhone?: string | null;
  notes?: string | null;
  /** طلبات التوريد بترتيب المحطات */
  requestIds: string[];
}

/** طلب على رحلة قائمة: محطة لم تتعذّر في رحلة غير ملغاة */
const ACTIVE_STOP = { status: { not: 'FAILED' as const }, trip: { status: { not: 'CANCELLED' as const } } };

/**
 * رحلات التوزيع: المستودع يجمع طلبات اليوم المعتمدة في رحلة لسيارة واحدة بمحطات مرتبة.
 * الخروج يصرف الطلبات (مخزون بالطريق أو فاتورة امتياز)، والسائق يثبت التسليم من رابطه،
 * واستلام الفرع بالعدّ يُثبت التسليم أيضًا إن لم يسجّله السائق.
 */
@Injectable()
export class TripsService {
  constructor(private readonly prisma: PrismaService, private readonly supply: SupplyService) {}

  // ───── السيارات ─────

  vehicles(companyId: string) {
    return this.prisma.vehicle.findMany({ where: { companyId }, orderBy: [{ isActive: 'desc' }, { name: 'asc' }] });
  }

  async saveVehicle(companyId: string, id: string | null, v: { name: string; plate?: string | null; isActive?: boolean }) {
    const name = v.name.trim();
    if (!name) throw new BadRequestException('اكتب اسم السيارة');
    const dup = await this.prisma.vehicle.findFirst({ where: { companyId, name, ...(id ? { id: { not: id } } : {}) } });
    if (dup) throw new ConflictException('يوجد سيارة بالاسم نفسه');
    const data = { name, plate: v.plate?.trim() || null, isActive: v.isActive ?? true };
    if (!id) return this.prisma.vehicle.create({ data: { companyId, ...data } });
    const found = await this.prisma.vehicle.findFirst({ where: { id, companyId } });
    if (!found) throw new NotFoundException('السيارة غير موجودة');
    return this.prisma.vehicle.update({ where: { id }, data });
  }

  // ───── التخطيط ─────

  /** الطلبات الجاهزة للتحميل من مستودع: معتمدة أو مصروفة، توصيل بسيارة الشركة، وليست على رحلة قائمة */
  async candidates(a: Actor, sourceId: string, exceptTripId?: string) {
    if (!inScope(a, sourceId)) throw new ForbiddenException('المستودع خارج نطاقك');
    const rows = await this.prisma.supplyRequest.findMany({
      where: { companyId: a.companyId, sourceId, status: { in: ['APPROVED', 'ISSUED'] }, deliveryMode: 'DELIVERY' },
      orderBy: [{ urgent: 'desc' }, { submittedAt: 'asc' }],
      include: { _count: { select: { lines: true } } },
    });
    const busy = await this.prisma.tripStop.findMany({
      where: { requestId: { in: rows.map((r) => r.id) }, ...ACTIVE_STOP, ...(exceptTripId ? { tripId: { not: exceptTripId } } : {}) },
      select: { requestId: true },
    });
    const taken = new Set(busy.map((b) => b.requestId));
    const names = await this.branchNames(a.companyId, rows.map((r) => r.branchId));
    return rows.filter((r) => !taken.has(r.id)).map((r) => ({
      id: r.id, number: r.number, status: r.status, urgent: r.urgent, branchId: r.branchId,
      branchName: names.get(r.branchId)?.name ?? '', city: names.get(r.branchId)?.city ?? null,
      lines: r._count.lines, submittedAt: r.submittedAt,
    }));
  }

  async create(a: Actor, v: TripInput) {
    const source = await this.location(a, v.sourceId);
    const stops = await this.checkRequests(a, source.id, v.requestIds, null);
    await this.checkVehicle(a.companyId, v.vehicleId);
    const trip = await this.prisma.$transaction(async (tx) => {
      const number = await nextNumber(tx, a.companyId, 'TRIP', 'TR');
      return tx.trip.create({
        data: {
          companyId: a.companyId, number, date: day(v.date), sourceId: source.id, vehicleId: v.vehicleId || null,
          driverName: v.driverName?.trim() || null, driverPhone: v.driverPhone?.trim() || null, notes: v.notes?.trim() || null,
          driverToken: newToken(), createdById: a.userId ?? null,
          stops: { create: stops.map((s, i) => ({ seq: i + 1, branchId: s.branchId, requestId: s.id })) },
        },
      });
    });
    return this.get(a, trip.id);
  }

  /** تعديل رحلة مخطَّطة: البيانات والمحطات وترتيبها */
  async update(a: Actor, id: string, v: TripInput) {
    const t = await this.load(a, id);
    if (t.status !== 'PLANNED') throw new ConflictException('لا تُعدّل الرحلة بعد خروجها');
    if (v.sourceId !== t.sourceId) throw new BadRequestException('لا يتغير مستودع الرحلة؛ أنشئ رحلة جديدة');
    const stops = await this.checkRequests(a, t.sourceId, v.requestIds, id);
    await this.checkVehicle(a.companyId, v.vehicleId);
    await this.prisma.$transaction(async (tx) => {
      await tx.tripStop.deleteMany({ where: { tripId: id } });
      await tx.trip.update({
        where: { id },
        data: {
          date: day(v.date), vehicleId: v.vehicleId || null, driverName: v.driverName?.trim() || null,
          driverPhone: v.driverPhone?.trim() || null, notes: v.notes?.trim() || null,
          stops: { create: stops.map((s, i) => ({ seq: i + 1, branchId: s.branchId, requestId: s.id })) },
        },
      });
    });
    return this.get(a, id);
  }

  async cancel(a: Actor, id: string) {
    const t = await this.load(a, id);
    if (t.status !== 'PLANNED') throw new ConflictException('تُلغى الرحلة قبل خروجها فقط');
    await this.prisma.trip.update({ where: { id }, data: { status: 'CANCELLED' } });
    return this.get(a, id);
  }

  /**
   * خروج الرحلة: كل طلب معتمد عليها يُصرف بكمياته المعتمدة (بالأقرب انتهاءً)، ثم تصير «خرجت».
   * لو تعذّر صرف طلب تبقى الرحلة مخطَّطة، وما صُرف قبله يبقى مصروفًا، وإعادة الخروج تكمل الباقي.
   */
  async depart(a: Actor, id: string) {
    const t = await this.load(a, id);
    if (t.status !== 'PLANNED') throw new ConflictException('الرحلة ليست مخطَّطة');
    const stops = await this.prisma.tripStop.findMany({ where: { tripId: id }, orderBy: { seq: 'asc' } });
    if (!stops.length) throw new BadRequestException('أضف محطة واحدة على الأقل');
    const reqs = await this.prisma.supplyRequest.findMany({ where: { id: { in: stops.map((s) => s.requestId) } }, select: { id: true, number: true, status: true } });
    for (const s of stops) {
      const r = reqs.find((x) => x.id === s.requestId)!;
      if (r.status === 'APPROVED') {
        try {
          await this.supply.issue(a, r.id, { handedTo: t.driverName ?? undefined });
        } catch (e) {
          throw new ConflictException(`تعذّر صرف الطلب ${r.number}: ${(e as Error).message}`);
        }
      } else if (r.status !== 'ISSUED') {
        throw new ConflictException(`الطلب ${r.number} لم يعد جاهزًا للتحميل؛ أزله من الرحلة`);
      }
    }
    await this.prisma.trip.update({ where: { id }, data: { status: 'DEPARTED', departedAt: new Date() } });
    return this.get(a, id);
  }

  // ───── العرض ─────

  async list(a: Actor, from?: string, to?: string) {
    const rows = await this.prisma.trip.findMany({
      where: {
        companyId: a.companyId,
        ...(a.branchIds ? { sourceId: { in: a.branchIds } } : {}),
        ...(from || to ? { date: { ...(from ? { gte: day(from) } : {}), ...(to ? { lte: day(to) } : {}) } } : {}),
      },
      orderBy: [{ date: 'desc' }, { number: 'desc' }],
      take: 200,
      include: { vehicle: { select: { name: true } }, stops: { select: { status: true } } },
    });
    const names = await this.branchNames(a.companyId, rows.map((r) => r.sourceId));
    return rows.map(({ stops, vehicle, driverToken: _t, ...r }) => ({
      ...r, vehicleName: vehicle?.name ?? null, sourceName: names.get(r.sourceId)?.name ?? '',
      stops: stops.length, delivered: stops.filter((s) => s.status === 'DELIVERED').length, failed: stops.filter((s) => s.status === 'FAILED').length,
    }));
  }

  /** الرحلة بمحطاتها وقائمة التحميل (مجموع الأصناف) وأصناف كل محطة */
  async get(a: Actor, id: string) {
    const t = await this.load(a, id);
    return { ...(await this.detail(this.prisma, t.id, a.companyId)), driverToken: t.driverToken };
  }

  // ───── السائق (رابط بلا حساب) ─────

  async forDriver(token: string) {
    const t = await this.byToken(token);
    const d = await this.detail(this.prisma, t.id, t.companyId);
    const company = await this.prisma.company.findUnique({ where: { id: t.companyId }, select: { name: true } });
    // السائق لا يحتاج الأسعار ولا من أنشأ الرحلة
    return {
      number: d.number, date: d.date, status: d.status, sourceName: d.sourceName, vehicleName: d.vehicleName, driverName: d.driverName,
      companyName: company?.name ?? '', load: d.load,
      stops: d.stops.map((s) => ({
        id: s.id, seq: s.seq, branchName: s.branchName, address: s.address, city: s.city, status: s.status, deliveredAt: s.deliveredAt,
        receivedBy: s.receivedBy, failReason: s.failReason, requestNumber: s.requestNumber, lines: s.lines,
      })),
    };
  }

  async driverDeliver(token: string, stopId: string, v: { receivedBy: string; note?: string; lat?: number; lng?: number }) {
    if (!v.receivedBy?.trim()) throw new BadRequestException('اكتب اسم من استلم في الفرع');
    return this.driverMark(token, stopId, {
      status: 'DELIVERED', deliveredAt: new Date(), receivedBy: v.receivedBy.trim(), note: v.note?.trim() || null,
      lat: v.lat ?? null, lng: v.lng ?? null,
    });
  }

  async driverFail(token: string, stopId: string, reason: string) {
    if (!reason?.trim()) throw new BadRequestException('اكتب سبب تعذّر التسليم');
    return this.driverMark(token, stopId, { status: 'FAILED', failReason: reason.trim(), deliveredAt: new Date() });
  }

  private async driverMark(token: string, stopId: string, data: Prisma.TripStopUpdateInput) {
    const t = await this.byToken(token);
    if (t.status !== 'DEPARTED') throw new ConflictException(t.status === 'PLANNED' ? 'الرحلة لم تخرج بعد' : 'الرحلة منتهية');
    const s = await this.prisma.tripStop.findFirst({ where: { id: stopId, tripId: t.id } });
    if (!s) throw new NotFoundException('المحطة غير موجودة');
    if (s.status !== 'PENDING') throw new ConflictException('سُجّلت هذه المحطة مسبقًا');
    // تحديث ذرّي: ضغطتان متزامنتان (أو رابط مشارَك) لا تُسجّلان المحطة مرتين
    const done = await this.prisma.tripStop.updateMany({ where: { id: s.id, status: 'PENDING' }, data: data as Prisma.TripStopUpdateManyMutationInput });
    if (!done.count) throw new ConflictException('المحطة سُجّلت بالفعل');
    await completeIfDone(this.prisma, t.id);
    return this.forDriver(token);
  }

  // ───── داخلي ─────

  private async byToken(token: string) {
    const t = token && token.length >= 20 ? await this.prisma.trip.findUnique({ where: { driverToken: token } }) : null;
    if (!t || t.status === 'CANCELLED') throw new NotFoundException('رابط الرحلة غير صالح');
    // الرابط يُغلق بعد يومين من انتهاء الرحلة
    if (t.completedAt && Date.now() - t.completedAt.getTime() > 2 * 86400_000) throw new NotFoundException('انتهت صلاحية رابط الرحلة');
    return t;
  }

  private async load(a: Actor, id: string) {
    const t = await this.prisma.trip.findFirst({ where: { id, companyId: a.companyId } });
    if (!t) throw new NotFoundException('الرحلة غير موجودة');
    if (!inScope(a, t.sourceId)) throw new ForbiddenException('الرحلة من مستودع خارج نطاقك');
    return t;
  }

  private async location(a: Actor, id: string) {
    const b = await this.prisma.branch.findFirst({ where: { id, companyId: a.companyId } });
    if (!b) throw new NotFoundException('المستودع غير موجود');
    if (!inScope(a, id)) throw new ForbiddenException('المستودع خارج نطاقك');
    return b;
  }

  private async checkVehicle(companyId: string, id?: string | null) {
    if (!id) return;
    const v = await this.prisma.vehicle.findFirst({ where: { id, companyId } });
    if (!v) throw new BadRequestException('السيارة غير موجودة');
    if (!v.isActive) throw new BadRequestException('السيارة موقوفة');
  }

  /** الطلبات المختارة: من هذا المستودع، جاهزة للتحميل، توصيل، بلا تكرار، وليست على رحلة أخرى */
  private async checkRequests(a: Actor, sourceId: string, ids: string[], tripId: string | null) {
    if (new Set(ids).size !== ids.length) throw new BadRequestException('طلب مكرر في المحطات');
    const rows = await this.prisma.supplyRequest.findMany({ where: { id: { in: ids }, companyId: a.companyId } });
    for (const id of ids) {
      const r = rows.find((x) => x.id === id);
      if (!r) throw new BadRequestException('طلب غير موجود');
      if (r.sourceId !== sourceId) throw new BadRequestException(`الطلب ${r.number} من مستودع آخر`);
      if (r.status !== 'APPROVED' && r.status !== 'ISSUED') throw new BadRequestException(`الطلب ${r.number} ليس جاهزًا للتحميل`);
      if (r.deliveryMode !== 'DELIVERY') throw new BadRequestException(`الطلب ${r.number} يُستلم من المستودع ولا يُوصَّل`);
    }
    const busy = await this.prisma.tripStop.findFirst({
      where: { requestId: { in: ids }, ...ACTIVE_STOP, ...(tripId ? { tripId: { not: tripId } } : {}) },
      include: { trip: { select: { number: true } } },
    });
    if (busy) throw new ConflictException(`الطلب على الرحلة ${busy.trip.number}`);
    return ids.map((id) => rows.find((x) => x.id === id)!);
  }

  private async detail(db: Db, id: string, companyId: string) {
    const t = await db.trip.findUniqueOrThrow({ where: { id }, include: { vehicle: true, stops: { orderBy: { seq: 'asc' } } } });
    const reqs = await db.supplyRequest.findMany({ where: { id: { in: t.stops.map((s) => s.requestId) } }, include: { lines: true } });
    const items = await db.inventoryItem.findMany({
      where: { id: { in: reqs.flatMap((r) => r.lines.map((l) => l.itemId)) } },
      select: { id: true, name: true, baseUnit: true, storageUnit: true, storageFactor: true },
    });
    const names = await this.branchNames(companyId, [t.sourceId, ...t.stops.map((s) => s.branchId)]);
    const load = new Map<string, Fx>();
    const stops = t.stops.map((s) => {
      const r = reqs.find((x) => x.id === s.requestId);
      const lines = (r?.lines ?? []).map((l) => {
        const qty = Fx.of(l.issuedQty ?? l.approvedQty ?? l.requestedQty);
        load.set(l.itemId, (load.get(l.itemId) ?? Fx.ZERO).add(qty));
        const i = items.find((x) => x.id === l.itemId);
        return {
          itemId: l.itemId, name: i?.name ?? '', baseUnit: i?.baseUnit ?? '', storageUnit: i?.storageUnit ?? null,
          storageFactor: i?.storageFactor.toString() ?? '1', qty: qty.toFixed(4),
          receivedQty: l.receivedQty?.toString() ?? null, shortReason: l.shortReason,
        };
      }).filter((l) => Fx.of(l.qty).isPos());
      const b = names.get(s.branchId);
      return {
        ...s, branchName: b?.name ?? '', city: b?.city ?? null, address: b?.address ?? null,
        requestNumber: r?.number ?? '', requestStatus: r?.status ?? null, lines,
      };
    });
    return {
      id: t.id, number: t.number, date: t.date, status: t.status, sourceId: t.sourceId, sourceName: names.get(t.sourceId)?.name ?? '',
      vehicleId: t.vehicleId, vehicleName: t.vehicle?.name ?? null, plate: t.vehicle?.plate ?? null,
      driverName: t.driverName, driverPhone: t.driverPhone, notes: t.notes, departedAt: t.departedAt, completedAt: t.completedAt,
      stops,
      load: [...load].map(([itemId, qty]) => {
        const i = items.find((x) => x.id === itemId);
        return { itemId, name: i?.name ?? '', baseUnit: i?.baseUnit ?? '', storageUnit: i?.storageUnit ?? null, storageFactor: i?.storageFactor.toString() ?? '1', qty: qty.toFixed(4) };
      }).sort((x, y) => x.name.localeCompare(y.name, 'ar')),
    };
  }

  private async branchNames(companyId: string, ids: string[]) {
    const rows = await this.prisma.branch.findMany({ where: { companyId, id: { in: [...new Set(ids)] } }, select: { id: true, name: true, city: true, address: true } });
    return new Map(rows.map((b) => [b.id, b]));
  }
}
