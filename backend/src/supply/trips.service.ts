import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Prisma, Trip } from '@prisma/client';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { Fx } from '../inventory/fx';
import { nextNumber } from '../inventory/ledger';
import { SupplyService } from './supply.service';
import { completeIfDone } from './trip-stops';
import { FleetActor, FleetService, kgPerUnit } from './fleet.service';
import { appUrl, NotifyService } from '../notify/notify.service';

type Db = PrismaService | Prisma.TransactionClient;
type Actor = FleetActor;
export type TripKind = 'DELIVERY' | 'PICKUP';

const inScope = (a: Actor, id: string) => !a.branchIds || a.branchIds.includes(id);
const day = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00Z`);
/** رابط السائق: 32 حرفًا عشوائيًا لا يُخمَّن */
const newToken = () => randomBytes(24).toString('base64url');

export interface TripInput {
  date: string;
  /** DELIVERY (افتراضي): المستودع يوصّل بسيارته | PICKUP: الفرع أو الامتياز يستلم من المستودع بسيارته */
  kind?: TripKind;
  sourceId: string;
  vehicleId?: string | null;
  driverId?: string | null;
  driverName?: string | null;
  driverPhone?: string | null;
  plannedAt?: string | null;
  notes?: string | null;
  /** طلبات التوريد بترتيب المحطات */
  requestIds: string[];
}

export interface CostInput { startOdometer?: number | null; endOdometer?: number | null; fuelCost?: number; otherCost?: number; costNote?: string | null }

/** طلب على رحلة قائمة: محطة لم تتعذّر في رحلة غير ملغاة */
const ACTIVE_STOP = { status: { not: 'FAILED' as const }, trip: { status: { not: 'CANCELLED' as const } } };
const MODE: Record<TripKind, string> = { DELIVERY: 'DELIVERY', PICKUP: 'PICKUP' };

/**
 * رحلات التوزيع بنوعين:
 *  - توصيل: المستودع يجمع طلبات اليوم المعتمدة في رحلة لسيارته بمحطات مرتبة، والخروج يصرف الطلبات.
 *  - استلام: الفرع (أو شركة الامتياز لفروعها) يجمع طلباته الجاهزة من المستودع في رحلة لسيارته؛ المستودع يصرف
 *    والرحلة تخرج بعد صرف كل طلباتها.
 * السائق يثبت التسليم من رابطه، واستلام الفرع بالعدّ يثبته أيضًا. المحطة المتعذّرة يُعاد جدولتها أو تُرجع للمستودع.
 */
@Injectable()
export class TripsService {
  constructor(
    private readonly prisma: PrismaService, private readonly supply: SupplyService, private readonly fleet: FleetService,
    @Optional() private readonly notify?: NotifyService,
  ) {}

  /** رابط الرحلة برسالة لجوال السائق (إن فعّلتها المنشأة وعُرف عنوان اللوحة) */
  private async smsDriver(tripId: string) {
    if (!this.notify || !appUrl()) return;
    const t = await this.prisma.trip.findUnique({ where: { id: tripId }, select: { companyId: true, number: true, driverPhone: true, driverToken: true, status: true } });
    if (!t?.driverPhone) return;
    const c = await this.prisma.company.findUnique({ where: { id: t.companyId }, select: { notifySms: true, name: true } });
    if (!c?.notifySms) return;
    const n = await this.notify.enqueue(this.prisma, {
      companyId: t.companyId, channel: 'SMS', to: t.driverPhone, kind: 'TRIP_LINK',
      body: `${c.name}: رحلة ${t.number}. سجّل التسليم من الرابط: ${appUrl()}/driver?t=${t.driverToken}`,
    });
    this.notify.sendNow(n.id).catch(() => undefined);
  }

  // ───── التخطيط ─────

  /**
   * الطلبات الجاهزة للتحميل وليست على رحلة قائمة.
   * توصيل: من مستودع في النطاق، للفروع التي توصَّل لها. استلام: طلبات فروع المستخدم (أو امتيازه) التي تستلم بنفسها، من أي مستودع.
   */
  async candidates(a: Actor, kind: TripKind, sourceId?: string, exceptTripId?: string) {
    if (kind === 'DELIVERY') {
      if (!sourceId) throw new BadRequestException('اختر المستودع');
      if (!inScope(a, sourceId)) throw new ForbiddenException('المستودع خارج نطاقك');
    }
    const owner = a.franchiseeId ?? null;
    const rows = await this.prisma.supplyRequest.findMany({
      where: {
        companyId: a.companyId, status: { in: ['APPROVED', 'ISSUED'] }, deliveryMode: MODE[kind],
        ...(sourceId ? { sourceId } : {}),
        ...(kind === 'PICKUP' ? { franchiseeId: owner, ...(a.branchIds ? { branchId: { in: a.branchIds } } : {}) } : {}),
      },
      orderBy: [{ urgent: 'desc' }, { submittedAt: 'asc' }],
      include: { _count: { select: { lines: true } } },
      // طلبات الامتياز الشهرية لمئات الفروع قد تتجاوز المئات في يوم واحد
      take: 2000,
    });
    const busy = await this.prisma.tripStop.findMany({
      where: { requestId: { in: rows.map((r) => r.id) }, ...ACTIVE_STOP, ...(exceptTripId ? { tripId: { not: exceptTripId } } : {}) },
      select: { requestId: true },
    });
    const taken = new Set(busy.map((b) => b.requestId));
    const names = await this.branchNames(a.companyId, rows.flatMap((r) => [r.branchId, r.sourceId]));
    return rows.filter((r) => !taken.has(r.id)).map((r) => ({
      id: r.id, number: r.number, status: r.status, urgent: r.urgent, branchId: r.branchId,
      branchName: names.get(r.branchId)?.name ?? '', city: names.get(r.branchId)?.city ?? null,
      sourceId: r.sourceId, sourceName: names.get(r.sourceId)?.name ?? '',
      lines: r._count.lines, submittedAt: r.submittedAt,
    }));
  }

  async create(a: Actor, v: TripInput) {
    const kind: TripKind = v.kind ?? 'DELIVERY';
    const source = await this.location(a, v.sourceId, kind);
    const owner = kind === 'PICKUP' ? a.franchiseeId ?? null : null;
    const stops = await this.checkRequests(a, kind, owner, source.id, v.requestIds, null);
    const { driver } = await this.fleet.usable(this.prisma, a.companyId, owner, day(v.date), v.vehicleId, v.driverId);
    const trip = await this.prisma.$transaction(async (tx) => {
      const number = await nextNumber(tx, a.companyId, 'TRIP', 'TR');
      return tx.trip.create({
        data: {
          companyId: a.companyId, number, kind, franchiseeId: owner, date: day(v.date), sourceId: source.id, ...this.crew(v, driver),
          driverToken: newToken(), createdById: a.userId ?? null,
          stops: { create: stops.map((s, i) => ({ seq: i + 1, branchId: s.branchId, requestId: s.id })) },
        },
      });
    });
    return this.get(a, trip.id);
  }

  /** تعديل رحلة مخطَّطة: البيانات والمحطات وترتيبها */
  async update(a: Actor, id: string, v: TripInput) {
    const t = await this.load(a, id, true);
    if (t.status !== 'PLANNED') throw new ConflictException('لا تُعدّل الرحلة بعد خروجها');
    if (v.sourceId !== t.sourceId) throw new BadRequestException('لا يتغير مستودع الرحلة؛ أنشئ رحلة جديدة');
    const kind = t.kind as TripKind;
    const stops = await this.checkRequests(a, kind, t.franchiseeId, t.sourceId, v.requestIds, id);
    const { driver } = await this.fleet.usable(this.prisma, a.companyId, t.franchiseeId, day(v.date), v.vehicleId, v.driverId);
    await this.prisma.$transaction(async (tx) => {
      await tx.tripStop.deleteMany({ where: { tripId: id } });
      await tx.trip.update({
        where: { id },
        data: {
          date: day(v.date), ...this.crew(v, driver),
          stops: { create: stops.map((s, i) => ({ seq: i + 1, branchId: s.branchId, requestId: s.id })) },
        },
      });
    });
    return this.get(a, id);
  }

  /** السيارة والسائق والموعد: السائق المسجّل يُثبَّت اسمه وجواله، وإلا ما كُتب */
  private crew(v: TripInput, driver: { id: string; name: string; phone: string | null } | null) {
    return {
      vehicleId: v.vehicleId || null, driverId: driver?.id ?? null,
      driverName: driver?.name ?? (v.driverName?.trim() || null), driverPhone: v.driverPhone?.trim() || driver?.phone || null,
      plannedAt: v.plannedAt ? new Date(v.plannedAt) : null, notes: v.notes?.trim() || null,
    };
  }

  async cancel(a: Actor, id: string) {
    const t = await this.load(a, id, true);
    if (t.status !== 'PLANNED') throw new ConflictException('تُلغى الرحلة قبل خروجها فقط؛ بعد الخروج استخدم «إنهاء الرحلة»');
    // شرط الحالة: إلغاء يسبق خروجًا متزامنًا أو العكس، لا الاثنان
    const n = await this.prisma.trip.updateMany({ where: { id, status: 'PLANNED' }, data: { status: 'CANCELLED' } });
    if (!n.count) throw new ConflictException('تغيّرت حالة الرحلة؛ أعد التحميل');
    return this.get(a, id);
  }

  /**
   * خروج الرحلة. توصيل: كل طلب معتمد يُصرف بكمياته المعتمدة (بالأقرب انتهاءً)؛ لو تعذّر صرف طلب تبقى الرحلة
   * مخطَّطة، وما صُرف قبله يبقى مصروفًا، وإعادة الخروج تكمل الباقي. استلام: يلزم أن يكون المستودع صرف كل الطلبات.
   */
  async depart(a: Actor, id: string, v: { startOdometer?: number | null } = {}) {
    const t = await this.load(a, id, true);
    if (t.status !== 'PLANNED') throw new ConflictException('الرحلة ليست مخطَّطة');
    const stops = await this.prisma.tripStop.findMany({ where: { tripId: id }, orderBy: { seq: 'asc' } });
    if (!stops.length) throw new BadRequestException('أضف محطة واحدة على الأقل');
    // الوثائق تُفحص يوم الخروج الفعلي أيضًا (قد تنتهي بين التخطيط والخروج)
    const today = new Date();
    await this.fleet.usable(this.prisma, a.companyId, t.franchiseeId, today > t.date ? today : t.date, t.vehicleId, t.driverId);
    const reqs = await this.prisma.supplyRequest.findMany({ where: { id: { in: stops.map((s) => s.requestId) } }, select: { id: true, number: true, status: true } });
    for (const s of stops) {
      const r = reqs.find((x) => x.id === s.requestId)!;
      if (t.kind === 'PICKUP') {
        if (r.status === 'APPROVED') throw new ConflictException(`الطلب ${r.number} لم يصرفه المستودع بعد`);
        if (r.status !== 'ISSUED') throw new ConflictException(`الطلب ${r.number} لم يعد جاهزًا للتحميل؛ أزله من الرحلة`);
      } else if (r.status === 'APPROVED') {
        try {
          await this.supply.issue(a, r.id, { handedTo: t.driverName ?? undefined });
        } catch (e) {
          throw new ConflictException(`تعذّر صرف الطلب ${r.number}: ${(e as Error).message}`);
        }
      } else if (r.status !== 'ISSUED') {
        throw new ConflictException(`الطلب ${r.number} لم يعد جاهزًا للتحميل؛ أزله من الرحلة`);
      }
    }
    const d = await this.detail(this.prisma, id, a.companyId);
    const n = await this.prisma.trip.updateMany({
      where: { id, status: 'PLANNED' },
      data: { status: 'DEPARTED', departedAt: new Date(), loadKg: d.loadKg != null ? Math.round(d.loadKg) : null, startOdometer: v.startOdometer ?? t.startOdometer },
    });
    if (!n.count) throw new ConflictException('تغيّرت حالة الرحلة (أُلغيت أو خرجت)؛ أعد التحميل');
    await this.smsDriver(id).catch(() => undefined);
    return this.get(a, id);
  }

  // ───── بعد الخروج ─────

  /** رابط جديد للسائق (الرابط القديم يتوقف فورًا): عند تسرّبه أو تبديل السائق */
  async rotateLink(a: Actor, id: string) {
    const t = await this.load(a, id, true);
    if (t.status !== 'PLANNED' && t.status !== 'DEPARTED') throw new ConflictException('الرحلة منتهية');
    await this.prisma.trip.update({ where: { id }, data: { driverToken: newToken() } });
    if (t.status === 'DEPARTED') await this.smsDriver(id).catch(() => undefined);
    return this.get(a, id);
  }

  /** إنهاء رحلة خرجت قبل اكتمالها: المحطات المتبقية تُسجّل متعذّرة بالسبب، وطلباتها تعود للجدولة أو الإرجاع */
  async close(a: Actor, id: string, reason: string) {
    const t = await this.load(a, id, true);
    if (t.status !== 'DEPARTED') throw new ConflictException('تُنهى الرحلة بعد خروجها فقط');
    const why = reason?.trim();
    if (!why) throw new BadRequestException('اكتب سبب إنهاء الرحلة');
    await this.prisma.$transaction(async (tx) => {
      await tx.tripStop.updateMany({ where: { tripId: id, status: 'PENDING' }, data: { status: 'FAILED', failReason: `أُنهيت الرحلة: ${why}`, deliveredAt: new Date() } });
      await tx.trip.updateMany({ where: { id, status: 'DEPARTED' }, data: { status: 'COMPLETED', completedAt: new Date(), closeReason: why } });
    });
    return this.get(a, id);
  }

  /**
   * محطة متعذّرة: بضاعتها تعود للمستودع ويُلغى طلبها (فرع الامتياز يُصدر له إشعار دائن بالفاتورة).
   * يقرره المستودع المصدر. البديل: إضافة الطلب لرحلة لاحقة (يظهر في الطلبات الجاهزة تلقائيًا).
   */
  async returnStop(a: Actor, tripId: string, stopId: string) {
    const t = await this.prisma.trip.findFirst({ where: { id: tripId, companyId: a.companyId } });
    if (!t) throw new NotFoundException('الرحلة غير موجودة');
    if (!inScope(a, t.sourceId)) throw new ForbiddenException('الإرجاع يقرره المستودع المصدر');
    const s = await this.prisma.tripStop.findFirst({ where: { id: stopId, tripId } });
    if (!s) throw new NotFoundException('المحطة غير موجودة');
    if (s.status !== 'FAILED') throw new ConflictException('يُرجع للمستودع ما تعذّر تسليمه فقط');
    if (s.returnedAt) throw new ConflictException('أُرجعت هذه المحطة مسبقًا');
    const later = await this.prisma.tripStop.findFirst({ where: { requestId: s.requestId, id: { not: s.id }, ...ACTIVE_STOP }, include: { trip: { select: { number: true } } } });
    if (later) throw new ConflictException(`الطلب مجدول على الرحلة ${later.trip.number}؛ أزله منها أولًا`);
    await this.supply.returnToSource(a, s.requestId, s.failReason ?? 'تعذّر التسليم');
    await this.prisma.tripStop.update({ where: { id: s.id }, data: { returnedAt: new Date() } });
    return this.get(a, tripId);
  }

  /** العدّاد والوقود والمصاريف: بعد الخروج. العدّاد يحدّث عدّاد السيارة */
  async costs(a: Actor, id: string, v: CostInput) {
    const t = await this.load(a, id, true);
    if (t.status !== 'DEPARTED' && t.status !== 'COMPLETED') throw new ConflictException('تُسجّل التكاليف بعد خروج الرحلة');
    const start = v.startOdometer === undefined ? t.startOdometer : v.startOdometer;
    const end = v.endOdometer === undefined ? t.endOdometer : v.endOdometer;
    if (start != null && end != null && end < start) throw new BadRequestException('عدّاد العودة أقل من عدّاد الخروج');
    if ((v.fuelCost ?? 0) < 0 || (v.otherCost ?? 0) < 0) throw new BadRequestException('المبالغ لا تكون سالبة');
    await this.prisma.$transaction(async (tx) => {
      await tx.trip.update({
        where: { id },
        data: {
          startOdometer: start, endOdometer: end, ...(v.fuelCost !== undefined ? { fuelCost: v.fuelCost } : {}),
          ...(v.otherCost !== undefined ? { otherCost: v.otherCost } : {}), ...(v.costNote !== undefined ? { costNote: v.costNote?.trim() || null } : {}),
        },
      });
      const odo = end ?? start;
      if (t.vehicleId && odo != null) {
        await tx.vehicle.updateMany({ where: { id: t.vehicleId, OR: [{ odometerKm: null }, { odometerKm: { lt: odo } }] }, data: { odometerKm: odo } });
      }
    });
    return this.get(a, id);
  }

  // ───── العرض ─────

  async list(a: Actor, from?: string, to?: string) {
    const rows = await this.prisma.trip.findMany({
      where: {
        companyId: a.companyId, ...this.visible(a),
        ...(from || to ? { date: { ...(from ? { gte: day(from) } : {}), ...(to ? { lte: day(to) } : {}) } } : {}),
      },
      orderBy: [{ date: 'desc' }, { number: 'desc' }],
      take: 300,
      include: { vehicle: { select: { name: true } }, stops: { select: { status: true } } },
    });
    const names = await this.branchNames(a.companyId, rows.map((r) => r.sourceId));
    return rows.map(({ stops, vehicle, driverToken: _t, ...r }) => ({
      ...r, vehicleName: vehicle?.name ?? null, sourceName: names.get(r.sourceId)?.name ?? '',
      stops: stops.length, delivered: stops.filter((s) => s.status === 'DELIVERED').length, failed: stops.filter((s) => s.status === 'FAILED').length,
    }));
  }

  /**
   * الرحلات المرئية: الامتياز يرى رحلاته فقط. المحصور في فروع يرى رحلات مستودعاته (ومنها رحلات استلام الامتياز منه)
   * ورحلات المنشأة التي تمر بفروعه. المركزي يرى الكل.
   */
  private visible(a: Actor): Prisma.TripWhereInput {
    if (a.franchiseeId) return { franchiseeId: a.franchiseeId };
    if (!a.branchIds) return {};
    return { OR: [{ sourceId: { in: a.branchIds } }, { franchiseeId: null, stops: { some: { branchId: { in: a.branchIds } } } }] };
  }

  /** الرحلة بمحطاتها وقائمة التحميل (مجموع الأصناف) وأصناف كل محطة */
  async get(a: Actor, id: string) {
    const t = await this.load(a, id, false);
    return { ...(await this.detail(this.prisma, t.id, a.companyId)), driverToken: t.driverToken, canManage: await this.canManage(a, t), canReturn: inScope(a, t.sourceId) };
  }

  // ───── السائق (رابط بلا حساب) ─────

  async forDriver(token: string) {
    const t = await this.byToken(token);
    const d = await this.detail(this.prisma, t.id, t.companyId);
    const company = await this.prisma.company.findUnique({ where: { id: t.companyId }, select: { name: true } });
    // السائق لا يحتاج الأسعار ولا من أنشأ الرحلة
    return {
      number: d.number, date: d.date, kind: d.kind, status: d.status, sourceName: d.sourceName, vehicleName: d.vehicleName, driverName: d.driverName,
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

  private async driverMark(token: string, stopId: string, data: Prisma.TripStopUpdateManyMutationInput) {
    const t = await this.byToken(token);
    if (t.status !== 'DEPARTED') throw new ConflictException(t.status === 'PLANNED' ? 'الرحلة لم تخرج بعد' : 'الرحلة منتهية');
    const s = await this.prisma.tripStop.findFirst({ where: { id: stopId, tripId: t.id } });
    if (!s) throw new NotFoundException('المحطة غير موجودة');
    if (s.status !== 'PENDING') throw new ConflictException('سُجّلت هذه المحطة مسبقًا');
    // تحديث ذرّي: ضغطتان متزامنتان (أو رابط مشارَك) لا تُسجّلان المحطة مرتين
    const done = await this.prisma.tripStop.updateMany({ where: { id: s.id, status: 'PENDING' }, data });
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

  /**
   * إدارة الرحلة: رحلة الامتياز يديرها مستخدموه (والمركزي). توصيل المنشأة يديره المستودع المصدر.
   * استلام المنشأة يديره من تقع فروعها في نطاقه.
   */
  private async canManage(a: Actor, t: Trip) {
    if (a.franchiseeId) return t.franchiseeId === a.franchiseeId;
    if (!a.branchIds) return true;
    if (t.franchiseeId) return false;
    if (t.kind !== 'PICKUP') return inScope(a, t.sourceId);
    const stops = await this.prisma.tripStop.findMany({ where: { tripId: t.id }, select: { branchId: true } });
    return stops.some((s) => inScope(a, s.branchId));
  }

  private async load(a: Actor, id: string, manage: boolean) {
    const t = await this.prisma.trip.findFirst({ where: { id, companyId: a.companyId, ...this.visible(a) } });
    if (!t) throw new NotFoundException('الرحلة غير موجودة');
    if (manage && !(await this.canManage(a, t))) throw new ForbiddenException('الرحلة خارج نطاق إدارتك');
    return t;
  }

  /** مصدر الرحلة: توصيل من مستودع في النطاق؛ استلام من أي مستودع للمنشأة */
  private async location(a: Actor, id: string, kind: TripKind) {
    const b = await this.prisma.branch.findFirst({ where: { id, companyId: a.companyId } });
    if (!b) throw new NotFoundException('المستودع غير موجود');
    if (kind === 'DELIVERY' && !inScope(a, id)) throw new ForbiddenException('المستودع خارج نطاقك');
    if (kind === 'PICKUP' && b.ownership === 'FRANCHISE') throw new BadRequestException('الاستلام من مستودع المنشأة');
    return b;
  }

  /** الطلبات المختارة: من هذا المستودع، جاهزة للتحميل، بطريقة الرحلة، بلا تكرار، وليست على رحلة أخرى */
  private async checkRequests(a: Actor, kind: TripKind, owner: string | null, sourceId: string, ids: string[], tripId: string | null) {
    if (new Set(ids).size !== ids.length) throw new BadRequestException('طلب مكرر في المحطات');
    const rows = await this.prisma.supplyRequest.findMany({ where: { id: { in: ids }, companyId: a.companyId } });
    for (const id of ids) {
      const r = rows.find((x) => x.id === id);
      if (!r) throw new BadRequestException('طلب غير موجود');
      if (r.sourceId !== sourceId) throw new BadRequestException(`الطلب ${r.number} من مستودع آخر`);
      if (r.status !== 'APPROVED' && r.status !== 'ISSUED') throw new BadRequestException(`الطلب ${r.number} ليس جاهزًا للتحميل`);
      if (kind === 'DELIVERY' && r.deliveryMode !== 'DELIVERY') throw new BadRequestException(`الطلب ${r.number} يُستلم من المستودع ولا يُوصَّل`);
      if (kind === 'PICKUP') {
        if (r.deliveryMode !== 'PICKUP') throw new BadRequestException(`الطلب ${r.number} يوصّله المستودع؛ لا يدخل رحلة استلام`);
        if ((r.franchiseeId ?? null) !== owner || !inScope(a, r.branchId)) throw new ForbiddenException(`الطلب ${r.number} لفرع خارج نطاقك`);
      }
    }
    const busy = await this.prisma.tripStop.findFirst({
      where: { requestId: { in: ids }, ...ACTIVE_STOP, ...(tripId ? { tripId: { not: tripId } } : {}) },
      include: { trip: { select: { number: true } } },
    });
    if (busy) throw new ConflictException(`الطلب على الرحلة ${busy.trip.number}`);
    return ids.map((id) => rows.find((x) => x.id === id)!);
  }

  private async detail(db: Db, id: string, companyId: string) {
    const t = await db.trip.findUniqueOrThrow({ where: { id }, include: { vehicle: true, driver: true, stops: { orderBy: { seq: 'asc' } } } });
    const reqs = await db.supplyRequest.findMany({ where: { id: { in: t.stops.map((s) => s.requestId) } }, include: { lines: true } });
    const items = await db.inventoryItem.findMany({
      where: { id: { in: reqs.flatMap((r) => r.lines.map((l) => l.itemId)) } },
      select: { id: true, name: true, baseUnit: true, storageUnit: true, storageFactor: true, unitWeightKg: true },
    });
    const names = await this.branchNames(companyId, [t.sourceId, ...t.stops.map((s) => s.branchId)]);
    const owner = t.franchiseeId ? await db.franchisee.findUnique({ where: { id: t.franchiseeId }, select: { name: true } }) : null;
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
    // الحمولة التقديرية: الكمية × وزن الوحدة؛ الأصناف بلا وزن تُعدّ لتنبيه المستخدم
    let kg = 0;
    const noWeight: string[] = [];
    for (const [itemId, qty] of load) {
      const i = items.find((x) => x.id === itemId);
      const w = i ? kgPerUnit(i.baseUnit, i.unitWeightKg) : null;
      if (w == null) noWeight.push(i?.name ?? '');
      else kg += Number(qty.toFixed(4)) * w;
    }
    const loadKg = load.size ? Math.round(kg * 10) / 10 : null;
    return {
      id: t.id, number: t.number, date: t.date, kind: t.kind as TripKind, status: t.status, sourceId: t.sourceId, sourceName: names.get(t.sourceId)?.name ?? '',
      franchiseeId: t.franchiseeId, ownerName: owner?.name ?? null,
      vehicleId: t.vehicleId, vehicleName: t.vehicle?.name ?? null, plate: t.vehicle?.plate ?? null,
      capacityKg: t.vehicle?.capacityKg ?? null, refrigerated: t.vehicle?.refrigerated ?? false,
      driverId: t.driverId, driverName: t.driverName, driverPhone: t.driverPhone, licenseExpiry: t.driver?.licenseExpiry ?? null,
      plannedAt: t.plannedAt, notes: t.notes, departedAt: t.departedAt, completedAt: t.completedAt, closeReason: t.closeReason,
      loadKg: t.loadKg ?? loadKg, noWeight,
      startOdometer: t.startOdometer, endOdometer: t.endOdometer, fuelCost: t.fuelCost, otherCost: t.otherCost, costNote: t.costNote,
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
