import { Body, Controller, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsNumberString, IsOptional, IsString, IsUUID, ValidateNested } from 'class-validator';
import { CurrentDevice, DeviceAuthGuard, DeviceContext } from '../auth/device-auth.guard';
import { can } from '../auth/permissions';
import { PrismaService } from '../prisma/prisma.service';
import { ReceivedLineDto } from './supply.controller';
import { Actor, SupplyService } from './supply.service';

class DeviceLineDto {
  @IsUUID() itemId: string;
  @IsNumberString() quantity: string;
  @IsOptional() @IsNumberString() suggestedQty?: string | null;
}

class DeviceRequestDto {
  @IsUUID() userId: string;
  @IsOptional() @IsBoolean() urgent?: boolean;
  @IsOptional() @IsString() note?: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => DeviceLineDto) lines: DeviceLineDto[];
}

class DeviceReceiveDto {
  @IsUUID() userId: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => ReceivedLineDto) lines: ReceivedLineDto[];
}

/** التوريد من جهاز الكاشير: الطلب المقترح، وإرسال الطلب، واستلام ما وصل — بموظف مسجّل في الفرع وصلاحيته */
@Controller('sync/supply')
@UseGuards(DeviceAuthGuard)
export class SupplyDeviceController {
  constructor(private readonly supply: SupplyService, private readonly prisma: PrismaService) {}

  private async actor(d: DeviceContext, userId: string, perm: string): Promise<Actor> {
    const u = await this.prisma.user.findFirst({
      where: { id: userId, companyId: d.companyId, isActive: true, branches: { some: { branchId: d.branchId } } },
      select: { role: { select: { permissions: true } } },
    });
    if (!u || !can(u.role?.permissions ?? [], [perm])) throw new ForbiddenException('لا تملك صلاحية هذه العملية');
    return { companyId: d.companyId, userId, branchIds: [d.branchId], via: 'CASHIER' };
  }

  /** الطلب المقترح والطلبات المفتوحة لهذا الفرع */
  @Get()
  async overview(@CurrentDevice() d: DeviceContext) {
    const a: Actor = { companyId: d.companyId, branchIds: [d.branchId], via: 'CASHIER' };
    const [suggestion, open] = await Promise.all([
      this.supply.suggest(d.companyId, d.branchId),
      this.supply.list(a, { branchId: d.branchId, limit: 30 }),
    ]);
    const mine = open.filter((r) => r.branchId === d.branchId && !['RECEIVED', 'CANCELLED', 'REJECTED'].includes(r.status));
    const recent = open.filter((r) => r.branchId === d.branchId && ['RECEIVED', 'REJECTED'].includes(r.status)).slice(0, 5);
    return { suggestion, open: mine, recent };
  }

  @Get('requests/:id')
  get(@CurrentDevice() d: DeviceContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.supply.get({ companyId: d.companyId, branchIds: [d.branchId] }, id);
  }

  @Post('requests')
  async create(@CurrentDevice() d: DeviceContext, @Body() dto: DeviceRequestDto) {
    const a = await this.actor(d, dto.userId, 'supply.request');
    return this.supply.create(a, { branchId: d.branchId, urgent: dto.urgent, note: dto.note, lines: dto.lines, submit: true });
  }

  @Post('requests/:id/receive')
  @HttpCode(200)
  async receive(@CurrentDevice() d: DeviceContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DeviceReceiveDto) {
    const a = await this.actor(d, dto.userId, 'supply.receive');
    return this.supply.receive(a, id, { lines: dto.lines });
  }
}
