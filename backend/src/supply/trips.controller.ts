import { Body, Controller, Get, HttpCode, HttpException, Param, ParseUUIDPipe, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength,
} from 'class-validator';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { can } from '../auth/permissions';
import { FleetActor, FleetService, KINDS } from './fleet.service';
import { TripKind, TripsService } from './trips.service';

const actor = (a: AdminContext): FleetActor => ({
  companyId: a.companyId, userId: a.userId, branchIds: a.branchIds ?? null, franchiseeId: a.franchiseeId ?? null, via: 'DASHBOARD',
});
const kindOf = (k?: string): TripKind => (k === 'PICKUP' ? 'PICKUP' : 'DELIVERY');

class VehicleDto {
  @IsString() @MinLength(1) @MaxLength(80) name: string;
  @IsOptional() @IsString() @MaxLength(30) plate?: string;
  @IsOptional() @IsIn(Object.keys(KINDS)) kind?: string;
  @IsOptional() @IsBoolean() refrigerated?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(100000) capacityKg?: number | null;
  @IsOptional() @IsDateString() registrationExpiry?: string | null;
  @IsOptional() @IsDateString() insuranceExpiry?: string | null;
  @IsOptional() @IsDateString() inspectionExpiry?: string | null;
  @IsOptional() @IsDateString() nextServiceDate?: string | null;
  @IsOptional() @IsInt() @Min(0) @Max(10_000_000) nextServiceKm?: number | null;
  @IsOptional() @IsInt() @Min(0) @Max(10_000_000) odometerKm?: number | null;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  /** للإدارة المركزية: تسجيل السيارة لشركة امتياز */
  @IsOptional() @IsUUID() franchiseeId?: string | null;
}

class DriverDto {
  @IsString() @MinLength(1) @MaxLength(80) name: string;
  @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @IsString() @MaxLength(40) licenseNumber?: string;
  @IsOptional() @IsDateString() licenseExpiry?: string | null;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsUUID() franchiseeId?: string | null;
}

class TripDto {
  @IsDateString() date: string;
  @IsOptional() @IsIn(['DELIVERY', 'PICKUP']) kind?: TripKind;
  @IsUUID() sourceId: string;
  @IsOptional() @IsUUID() vehicleId?: string | null;
  @IsOptional() @IsUUID() driverId?: string | null;
  @IsOptional() @IsString() @MaxLength(80) driverName?: string;
  @IsOptional() @IsString() @MaxLength(30) driverPhone?: string;
  @IsOptional() @IsDateString() plannedAt?: string | null;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsArray() @ArrayMaxSize(60) @IsUUID('all', { each: true }) requestIds: string[];
}

class DepartDto {
  @IsOptional() @IsInt() @Min(0) @Max(10_000_000) startOdometer?: number | null;
}

class CloseDto {
  @IsString() @MinLength(1) @MaxLength(300) reason: string;
}

class CostDto {
  @IsOptional() @IsInt() @Min(0) @Max(10_000_000) startOdometer?: number | null;
  @IsOptional() @IsInt() @Min(0) @Max(10_000_000) endOdometer?: number | null;
  /** بالهللة */
  @IsOptional() @IsInt() @Min(0) @Max(100_000_000) fuelCost?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100_000_000) otherCost?: number;
  @IsOptional() @IsString() @MaxLength(300) costNote?: string;
}

class DeliverDto {
  @IsString() @MinLength(1) @MaxLength(80) receivedBy: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
  @IsOptional() @IsNumber() @Min(-90) @Max(90) lat?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) lng?: number;
}

class FailDto {
  @IsString() @MinLength(1) @MaxLength(300) reason: string;
}

/** الأسطول: صلاحية «الأسطول» أو إعدادات التوريد (القديمة) */
const FLEET = ['fleet.manage', 'supply.settings'];
/** الرحلات: صرف المستودع (توصيل) أو الأسطول (استلام بسيارات الفرع أو الامتياز) */
const TRIPS = ['supply.issue', 'fleet.manage'];

/** الأسطول ورحلات التوزيع والاستلام */
@Controller('admin/supply')
@UseGuards(AdminAuthGuard)
export class TripsController {
  constructor(private readonly trips: TripsService, private readonly fleet: FleetService) {}

  @RequirePermission(...FLEET, 'supply.issue')
  @Get('vehicles')
  vehicles(@CurrentAdmin() a: AdminContext) {
    return this.fleet.vehicles(actor(a));
  }

  @RequirePermission(...FLEET)
  @Post('vehicles')
  createVehicle(@CurrentAdmin() a: AdminContext, @Body() dto: VehicleDto) {
    return this.fleet.saveVehicle(actor(a), null, dto);
  }

  @RequirePermission(...FLEET)
  @Put('vehicles/:id')
  updateVehicle(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VehicleDto) {
    return this.fleet.saveVehicle(actor(a), id, dto);
  }

  @RequirePermission(...FLEET, 'supply.issue')
  @Get('drivers')
  drivers(@CurrentAdmin() a: AdminContext) {
    return this.fleet.drivers(actor(a));
  }

  @RequirePermission(...FLEET)
  @Post('drivers')
  createDriver(@CurrentAdmin() a: AdminContext, @Body() dto: DriverDto) {
    return this.fleet.saveDriver(actor(a), null, dto);
  }

  @RequirePermission(...FLEET)
  @Put('drivers/:id')
  updateDriver(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DriverDto) {
    return this.fleet.saveDriver(actor(a), id, dto);
  }

  @RequirePermission(...FLEET, 'supply.issue')
  @Get('fleet/alerts')
  alerts(@CurrentAdmin() a: AdminContext, @Query('days') days?: string) {
    const d = Number(days);
    return this.fleet.alerts(actor(a), Number.isFinite(d) && d > 0 && d <= 365 ? d : 30);
  }

  @RequirePermission(...TRIPS)
  @Get('trips')
  list(@CurrentAdmin() a: AdminContext, @Query('from') from?: string, @Query('to') to?: string) {
    return this.trips.list(actor(a), from, to);
  }

  /** الطلبات الجاهزة: توصيل من مستودع، أو استلام لفروع المستخدم (من كل المستودعات أو واحد) */
  @RequirePermission(...TRIPS)
  @Get('trips/candidates')
  candidatesQ(@CurrentAdmin() a: AdminContext, @Query('kind') kind?: string, @Query('source') source?: string, @Query('trip') trip?: string) {
    return this.trips.candidates(actor(a), kindOf(kind), source || undefined, trip || undefined);
  }

  @RequirePermission(...TRIPS)
  @Get('trips/candidates/:sourceId')
  candidates(@CurrentAdmin() a: AdminContext, @Param('sourceId', ParseUUIDPipe) sourceId: string, @Query('trip') trip?: string, @Query('kind') kind?: string) {
    return this.trips.candidates(actor(a), kindOf(kind), sourceId, trip || undefined);
  }

  @RequirePermission(...TRIPS)
  @Get('trips/:id')
  get(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.trips.get(actor(a), id);
  }

  @RequirePermission(...TRIPS)
  @Post('trips')
  create(@CurrentAdmin() a: AdminContext, @Body() dto: TripDto) {
    this.mayPlan(a, dto.kind);
    return this.trips.create(actor(a), dto);
  }

  @RequirePermission(...TRIPS)
  @Put('trips/:id')
  update(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TripDto) {
    return this.trips.update(actor(a), id, dto);
  }

  @RequirePermission(...TRIPS)
  @Post('trips/:id/depart')
  depart(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DepartDto) {
    return this.trips.depart(actor(a), id, dto ?? {});
  }

  @RequirePermission(...TRIPS)
  @Post('trips/:id/cancel')
  cancel(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.trips.cancel(actor(a), id);
  }

  @RequirePermission(...TRIPS)
  @Post('trips/:id/rotate-link')
  rotate(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.trips.rotateLink(actor(a), id);
  }

  @RequirePermission(...TRIPS)
  @Post('trips/:id/close')
  close(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CloseDto) {
    return this.trips.close(actor(a), id, dto.reason);
  }

  @RequirePermission(...TRIPS)
  @Put('trips/:id/costs')
  costs(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CostDto) {
    return this.trips.costs(actor(a), id, dto);
  }

  /** إرجاع بضاعة محطة متعذّرة للمستودع: قرار المستودع (صلاحية الصرف) */
  @RequirePermission('supply.issue')
  @Post('trips/:id/stops/:stopId/return')
  returnStop(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Param('stopId', ParseUUIDPipe) stopId: string) {
    return this.trips.returnStop(actor(a), id, stopId);
  }

  /** التوصيل من المستودع يحتاج صلاحية الصرف؛ الاستلام بسيارات الفرع يحتاج الأسطول */
  private mayPlan(a: AdminContext, kind?: string) {
    const need = kindOf(kind) === 'PICKUP' ? 'fleet.manage' : 'supply.issue';
    if (!can(a.permissions ?? [], [need])) throw new HttpException(kindOf(kind) === 'PICKUP' ? 'رحلات الاستلام تحتاج صلاحية «الأسطول»' : 'رحلات التوصيل تحتاج صلاحية صرف المستودع', 403);
  }
}

// محاولات خاطئة على روابط السائق: حد لكل عنوان حتى لا تُخمَّن الروابط
const attempts = new Map<string, { at: number; n: number }>();
function limited(ip: string) {
  const now = Date.now();
  const r = attempts.get(ip);
  if (!r || now - r.at > 60_000) {
    if (attempts.size > 10_000) attempts.clear();
    attempts.set(ip, { at: now, n: 1 });
    return false;
  }
  return ++r.n > 60;
}

/** رابط السائق: يعرض الرحلة ويسجّل التسليم أو تعذّره، بلا حساب ولا أسعار */
@Controller('public/trips')
export class DriverController {
  constructor(private readonly trips: TripsService) {}

  private guard(req: Request) {
    if (limited(req.ip ?? '?')) throw new HttpException('محاولات كثيرة، انتظر دقيقة', 429);
  }

  @Get(':token')
  get(@Req() req: Request, @Param('token') token: string) {
    this.guard(req);
    return this.trips.forDriver(token);
  }

  @Post(':token/stops/:stopId/deliver')
  @HttpCode(200)
  deliver(@Req() req: Request, @Param('token') token: string, @Param('stopId', ParseUUIDPipe) stopId: string, @Body() dto: DeliverDto) {
    this.guard(req);
    return this.trips.driverDeliver(token, stopId, dto);
  }

  @Post(':token/stops/:stopId/fail')
  @HttpCode(200)
  fail(@Req() req: Request, @Param('token') token: string, @Param('stopId', ParseUUIDPipe) stopId: string, @Body() dto: FailDto) {
    this.guard(req);
    return this.trips.driverFail(token, stopId, dto.reason);
  }
}
