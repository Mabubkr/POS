import { Body, Controller, Get, HttpCode, HttpException, Param, ParseUUIDPipe, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsNumber, IsOptional, IsString, IsUUID, MaxLength, MinLength, Min, Max } from 'class-validator';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { Actor } from './supply.service';
import { TripsService } from './trips.service';

const actor = (a: AdminContext): Actor => ({ companyId: a.companyId, userId: a.userId, branchIds: a.branchIds ?? null, via: 'DASHBOARD' });

class VehicleDto {
  @IsString() @MinLength(1) @MaxLength(80) name: string;
  @IsOptional() @IsString() @MaxLength(30) plate?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

class TripDto {
  @IsDateString() date: string;
  @IsUUID() sourceId: string;
  @IsOptional() @IsUUID() vehicleId?: string | null;
  @IsOptional() @IsString() @MaxLength(80) driverName?: string;
  @IsOptional() @IsString() @MaxLength(30) driverPhone?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsArray() @ArrayMaxSize(60) @IsUUID('all', { each: true }) requestIds: string[];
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

/** رحلات التوزيع وسيارات المنشأة (المرحلة ب) */
@Controller('admin/supply')
@UseGuards(AdminAuthGuard)
export class TripsController {
  constructor(private readonly trips: TripsService) {}

  @RequirePermission('supply.settings', 'supply.issue')
  @Get('vehicles')
  vehicles(@CurrentAdmin() a: AdminContext) {
    return this.trips.vehicles(a.companyId);
  }

  @RequirePermission('supply.settings')
  @Post('vehicles')
  createVehicle(@CurrentAdmin() a: AdminContext, @Body() dto: VehicleDto) {
    return this.trips.saveVehicle(a.companyId, null, dto);
  }

  @RequirePermission('supply.settings')
  @Put('vehicles/:id')
  updateVehicle(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VehicleDto) {
    return this.trips.saveVehicle(a.companyId, id, dto);
  }

  @RequirePermission('supply.issue')
  @Get('trips')
  list(@CurrentAdmin() a: AdminContext, @Query('from') from?: string, @Query('to') to?: string) {
    return this.trips.list(actor(a), from, to);
  }

  @RequirePermission('supply.issue')
  @Get('trips/candidates/:sourceId')
  candidates(@CurrentAdmin() a: AdminContext, @Param('sourceId', ParseUUIDPipe) sourceId: string, @Query('trip') trip?: string) {
    return this.trips.candidates(actor(a), sourceId, trip || undefined);
  }

  @RequirePermission('supply.issue')
  @Get('trips/:id')
  get(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.trips.get(actor(a), id);
  }

  @RequirePermission('supply.issue')
  @Post('trips')
  create(@CurrentAdmin() a: AdminContext, @Body() dto: TripDto) {
    return this.trips.create(actor(a), dto);
  }

  @RequirePermission('supply.issue')
  @Put('trips/:id')
  update(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TripDto) {
    return this.trips.update(actor(a), id, dto);
  }

  @RequirePermission('supply.issue')
  @Post('trips/:id/depart')
  depart(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.trips.depart(actor(a), id);
  }

  @RequirePermission('supply.issue')
  @Post('trips/:id/cancel')
  cancel(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.trips.cancel(actor(a), id);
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
