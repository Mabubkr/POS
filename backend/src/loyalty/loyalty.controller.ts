import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { IsInt, IsOptional, IsString, MaxLength, Max, Min } from 'class-validator';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { LoyaltyService } from './loyalty.service';

class AdjustDto {
  @IsInt() @Min(-100000) @Max(100000) points: number;
  @IsString() @MaxLength(200) note: string;
}
class CustomerNameDto {
  @IsOptional() @IsString() @MaxLength(80) name?: string;
}

/** العملاء ونقاط الولاء (على مستوى المنشأة كلها) */
@Controller('admin/customers')
@UseGuards(AdminAuthGuard)
@RequirePermission('customers.manage')
export class LoyaltyController {
  constructor(private readonly loyalty: LoyaltyService, private readonly prisma: PrismaService) {}

  @Get()
  async list(@CurrentAdmin() a: AdminContext, @Query('q') q?: string, @Query('page') page?: string) {
    const p = Math.max(1, Number(page) || 1);
    const [rows, total] = await this.loyalty.list(a.companyId, q?.trim() || undefined, 50, (p - 1) * 50);
    return { rows, total, page: p, pageSize: 50 };
  }

  @Get(':id')
  async one(@CurrentAdmin() a: AdminContext, @Param('id', new ParseUUIDPipe()) id: string) {
    const c = await this.prisma.customer.findFirst({ where: { id, companyId: a.companyId } });
    if (!c) throw new NotFoundException('العميل غير موجود');
    const entries = await this.prisma.loyaltyEntry.findMany({ where: { customerId: id, companyId: a.companyId }, orderBy: { createdAt: 'desc' }, take: 100 });
    return { customer: c, entries };
  }

  @Put(':id')
  async rename(@CurrentAdmin() a: AdminContext, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: CustomerNameDto) {
    const r = await this.prisma.customer.updateMany({ where: { id, companyId: a.companyId }, data: { name: dto.name?.trim() || null } });
    if (!r.count) throw new NotFoundException('العميل غير موجود');
    return { ok: true };
  }

  @Post(':id/adjust')
  async adjust(@CurrentAdmin() a: AdminContext, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: AdjustDto) {
    if (!dto.points) throw new BadRequestException('عدد النقاط صفر');
    if (!dto.note.trim()) throw new BadRequestException('اكتب سبب التسوية');
    const c = await this.loyalty.adjust(a.companyId, id, dto.points, dto.note.trim());
    if (!c) throw new NotFoundException('العميل غير موجود');
    return c;
  }
}
