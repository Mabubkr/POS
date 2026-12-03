import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Driver, Prisma, Vehicle } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { Actor } from './supply.service';

type Db = PrismaService | Prisma.TransactionClient;

/** مستخدم الأسطول: شركة الامتياز لمستخدميها (أسطولها فقط)، وإلا المنشأة */
export interface FleetActor extends Actor { franchiseeId?: string | null }

/** ما يراه المستخدم من المركبات والسائقين: الامتياز أسطوله، المحصور في فروع أسطول المنشأة، والمركزي الكل */
export const ownerFilter = (a: FleetActor): { franchiseeId?: string | null } =>
  a.franchiseeId ? { franchiseeId: a.franchiseeId } : a.branchIds ? { franchiseeId: null } : {};

/** هل يدير المستخدم أسطول هذا المالك؟ */
export const owns = (a: FleetActor, franchiseeId: string | null) =>
  a.franchiseeId ? franchiseeId === a.franchiseeId : !a.branchIds || franchiseeId === null;

/** الكيلو لكل وحدة أساسية معروفة؛ الأصناف المعدودة تأخذ «وزن الوحدة» من بطاقتها */
const KG_PER: Record<string, number> = { جم: 0.001, كجم: 1, مل: 0.001, لتر: 1 };
export const kgPerUnit = (baseUnit: string, unitWeightKg: Prisma.Decimal | number | string | null | undefined) =>
  KG_PER[baseUnit] ?? (unitWeightKg != null ? Number(unitWeightKg) : null);

export const KINDS: Record<string, string> = { VAN: 'فان', TRUCK: 'شاحنة', PICKUP: 'ونيت', CAR: 'سيارة صغيرة', MOTORCYCLE: 'دراجة نارية' };

const DAY = 86400_000;
const dateOnly = (s?: string | null) => (s ? new Date(`${s.slice(0, 10)}T00:00:00Z`) : null);
const startOfDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const daysLeft = (d: Date, on: Date) => Math.round((+d - +startOfDay(on)) / DAY);

export interface VehicleInput {
  name: string; plate?: string | null; kind?: string; refrigerated?: boolean; capacityKg?: number | null;
  registrationExpiry?: string | null; insuranceExpiry?: string | null; inspectionExpiry?: string | null;
  nextServiceDate?: string | null; nextServiceKm?: number | null; odometerKm?: number | null; notes?: string | null;
  isActive?: boolean; franchiseeId?: string | null;
}
export interface DriverInput {
  name: string; phone?: string | null; licenseNumber?: string | null; licenseExpiry?: string | null; notes?: string | null;
  isActive?: boolean; franchiseeId?: string | null;
}

export interface FleetAlert {
  level: 'expired' | 'soon';
  kind: 'vehicle' | 'driver';
  id: string;
  name: string;
  owner: string;
  what: string;
  date: string | null;
  daysLeft: number | null;
  /** يمنع خروج الرحلة (الاستمارة والتأمين والفحص والرخصة) */
  blocking: boolean;
}

/** وثائق المركبة والسائق: المنتهي منها في يوم الرحلة يمنع خروجها */
function vehicleDocs(v: { registrationExpiry: Date | null; insuranceExpiry: Date | null; inspectionExpiry: Date | null }) {
  return [
    { what: 'الاستمارة', date: v.registrationExpiry },
    { what: 'التأمين', date: v.insuranceExpiry },
    { what: 'الفحص الدوري', date: v.inspectionExpiry },
  ];
}

/**
 * الأسطول: مركبات وسائقو المنشأة وشركات الامتياز. كل شركة امتياز ترى أسطولها وتديره،
 * والإدارة المركزية ترى الكل وتسجّل لأي مالك.
 */
@Injectable()
export class FleetService {
  constructor(private readonly prisma: PrismaService) {}

  private async ownerOf(a: FleetActor, given: string | null | undefined, current?: string | null) {
    if (a.franchiseeId) return a.franchiseeId;
    if (a.branchIds) return null;
    const id = given === undefined ? current ?? null : given || null;
    if (id) {
      const f = await this.prisma.franchisee.findFirst({ where: { id, companyId: a.companyId }, select: { id: true } });
      if (!f) throw new BadRequestException('شركة الامتياز غير موجودة');
    }
    return id;
  }

  private async names(companyId: string, ids: (string | null)[]) {
    const rows = await this.prisma.franchisee.findMany({ where: { companyId, id: { in: [...new Set(ids.filter((x): x is string => !!x))] } }, select: { id: true, name: true } });
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  // ───── المركبات ─────

  async vehicles(a: FleetActor) {
    const rows = await this.prisma.vehicle.findMany({ where: { companyId: a.companyId, ...ownerFilter(a) }, orderBy: [{ isActive: 'desc' }, { name: 'asc' }] });
    const n = await this.names(a.companyId, rows.map((r) => r.franchiseeId));
    return rows.map((v) => ({ ...v, ownerName: v.franchiseeId ? n.get(v.franchiseeId) ?? '' : null }));
  }

  async saveVehicle(a: FleetActor, id: string | null, v: VehicleInput) {
    const name = v.name.trim();
    if (!name) throw new BadRequestException('اكتب اسم السيارة');
    if (v.kind && !KINDS[v.kind]) throw new BadRequestException('نوع المركبة غير معروف');
    const found = id ? await this.prisma.vehicle.findFirst({ where: { id, companyId: a.companyId } }) : null;
    if (id && !found) throw new NotFoundException('السيارة غير موجودة');
    if (found && !owns(a, found.franchiseeId)) throw new ForbiddenException('السيارة من أسطول آخر');
    const franchiseeId = await this.ownerOf(a, v.franchiseeId, found?.franchiseeId);
    const dup = await this.prisma.vehicle.findFirst({ where: { companyId: a.companyId, franchiseeId, name, ...(id ? { id: { not: id } } : {}) } });
    if (dup) throw new ConflictException('يوجد سيارة بالاسم نفسه');
    if (found && found.franchiseeId !== franchiseeId) {
      const open = await this.prisma.trip.count({ where: { vehicleId: id!, status: { in: ['PLANNED', 'DEPARTED'] } } });
      if (open) throw new ConflictException('للسيارة رحلات قائمة؛ لا يتغير مالكها قبل انتهائها');
    }
    const data = {
      name, franchiseeId, plate: v.plate?.trim() || null, kind: v.kind ?? found?.kind ?? 'VAN', refrigerated: v.refrigerated ?? found?.refrigerated ?? false,
      capacityKg: v.capacityKg === undefined ? found?.capacityKg ?? null : v.capacityKg || null,
      registrationExpiry: dateOnly(v.registrationExpiry), insuranceExpiry: dateOnly(v.insuranceExpiry), inspectionExpiry: dateOnly(v.inspectionExpiry),
      nextServiceDate: dateOnly(v.nextServiceDate), nextServiceKm: v.nextServiceKm || null,
      odometerKm: v.odometerKm === undefined ? found?.odometerKm ?? null : v.odometerKm ?? null,
      notes: v.notes?.trim() || null, isActive: v.isActive ?? true,
    };
    return id ? this.prisma.vehicle.update({ where: { id }, data }) : this.prisma.vehicle.create({ data: { companyId: a.companyId, ...data } });
  }

  // ───── السائقون ─────

  async drivers(a: FleetActor) {
    const rows = await this.prisma.driver.findMany({ where: { companyId: a.companyId, ...ownerFilter(a) }, orderBy: [{ isActive: 'desc' }, { name: 'asc' }] });
    const n = await this.names(a.companyId, rows.map((r) => r.franchiseeId));
    return rows.map((d) => ({ ...d, ownerName: d.franchiseeId ? n.get(d.franchiseeId) ?? '' : null }));
  }

  async saveDriver(a: FleetActor, id: string | null, v: DriverInput) {
    const name = v.name.trim();
    if (!name) throw new BadRequestException('اكتب اسم السائق');
    const found = id ? await this.prisma.driver.findFirst({ where: { id, companyId: a.companyId } }) : null;
    if (id && !found) throw new NotFoundException('السائق غير موجود');
    if (found && !owns(a, found.franchiseeId)) throw new ForbiddenException('السائق من أسطول آخر');
    const franchiseeId = await this.ownerOf(a, v.franchiseeId, found?.franchiseeId);
    const phone = v.phone?.replace(/[^\d+]/g, '') || null;
    if (phone) {
      const dup = await this.prisma.driver.findFirst({ where: { companyId: a.companyId, franchiseeId, phone, ...(id ? { id: { not: id } } : {}) } });
      if (dup) throw new ConflictException(`الجوال مسجّل للسائق ${dup.name}`);
    }
    const data = {
      name, franchiseeId, phone, licenseNumber: v.licenseNumber?.trim() || null, licenseExpiry: dateOnly(v.licenseExpiry),
      notes: v.notes?.trim() || null, isActive: v.isActive ?? true,
    };
    return id ? this.prisma.driver.update({ where: { id }, data }) : this.prisma.driver.create({ data: { companyId: a.companyId, ...data } });
  }

  // ───── التنبيهات ─────

  /** وثائق منتهية أو تنتهي خلال المدة، وصيانة مستحقة بالتاريخ أو العدّاد */
  async alerts(a: FleetActor, days = 30): Promise<FleetAlert[]> {
    const now = new Date();
    const [vehicles, drivers] = await Promise.all([
      this.prisma.vehicle.findMany({ where: { companyId: a.companyId, isActive: true, ...ownerFilter(a) } }),
      this.prisma.driver.findMany({ where: { companyId: a.companyId, isActive: true, ...ownerFilter(a) } }),
    ]);
    const n = await this.names(a.companyId, [...vehicles, ...drivers].map((r) => r.franchiseeId));
    const owner = (f: string | null) => (f ? n.get(f) ?? '' : 'المنشأة');
    const out: FleetAlert[] = [];
    const check = (kind: 'vehicle' | 'driver', r: { id: string; name: string; franchiseeId: string | null }, what: string, date: Date | null, blocking: boolean) => {
      if (!date) return;
      const left = daysLeft(date, now);
      if (left > days) return;
      out.push({ level: left < 0 ? 'expired' : 'soon', kind, id: r.id, name: r.name, owner: owner(r.franchiseeId), what, date: date.toISOString().slice(0, 10), daysLeft: left, blocking });
    };
    for (const v of vehicles) {
      for (const d of vehicleDocs(v)) check('vehicle', v, d.what, d.date, true);
      check('vehicle', v, 'الصيانة الدورية', v.nextServiceDate, false);
      if (v.nextServiceKm && v.odometerKm != null && v.odometerKm >= v.nextServiceKm - 500) {
        const over = v.odometerKm >= v.nextServiceKm;
        out.push({
          level: over ? 'expired' : 'soon', kind: 'vehicle', id: v.id, name: v.name, owner: owner(v.franchiseeId),
          what: `الصيانة عند ${v.nextServiceKm.toLocaleString('en-US')} كم (العدّاد ${v.odometerKm.toLocaleString('en-US')})`, date: null, daysLeft: null, blocking: false,
        });
      }
    }
    for (const d of drivers) check('driver', d, 'رخصة القيادة', d.licenseExpiry, true);
    return out.sort((x, y) => (x.level === y.level ? (x.daysLeft ?? -1) - (y.daysLeft ?? -1) : x.level === 'expired' ? -1 : 1));
  }

  // ───── التحقق عند التخطيط والخروج ─────

  /**
   * السيارة والسائق صالحان لرحلة هذا المالك في هذا اليوم: من أسطوله، فعّالان، ووثائقهما سارية.
   * يرجع بيانات السائق المسجّل (لتثبيت اسمه وجواله على الرحلة).
   */
  async usable(db: Db, companyId: string, owner: string | null, on: Date, vehicleId?: string | null, driverId?: string | null) {
    const ownerName = owner ? 'شركة الامتياز' : 'المنشأة';
    let vehicle: Vehicle | null = null;
    if (vehicleId) {
      vehicle = await db.vehicle.findFirst({ where: { id: vehicleId, companyId } });
      if (!vehicle) throw new BadRequestException('السيارة غير موجودة');
      if (vehicle.franchiseeId !== owner) throw new BadRequestException(`السيارة ليست من أسطول ${ownerName}`);
      if (!vehicle.isActive) throw new BadRequestException('السيارة موقوفة');
      for (const d of vehicleDocs(vehicle)) {
        if (d.date && daysLeft(d.date, on) < 0) throw new BadRequestException(`${d.what} للسيارة ${vehicle.name} منتهية (${d.date.toISOString().slice(0, 10)})؛ جدّدها أو اختر سيارة أخرى`);
      }
    }
    let driver: Driver | null = null;
    if (driverId) {
      driver = await db.driver.findFirst({ where: { id: driverId, companyId } });
      if (!driver) throw new BadRequestException('السائق غير موجود');
      if (driver.franchiseeId !== owner) throw new BadRequestException(`السائق ليس من أسطول ${ownerName}`);
      if (!driver.isActive) throw new BadRequestException('السائق موقوف');
      if (driver.licenseExpiry && daysLeft(driver.licenseExpiry, on) < 0) {
        throw new BadRequestException(`رخصة السائق ${driver.name} منتهية (${driver.licenseExpiry.toISOString().slice(0, 10)})`);
      }
    }
    return { vehicle, driver };
  }
}
