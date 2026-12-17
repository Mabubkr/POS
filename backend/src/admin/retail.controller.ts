import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { labelFormatError } from '../retail/measure';
import { LabelFormatDto } from './menu.dto';

/**
 * التجزئة: صيغ ملصقات الموازين للمنشأة. GS1 يترك بنية البادئات 20-29 لكل سوق، فلكل محل صيغة ميزانه.
 * المسار تحت /admin/retail: يحتاج خاصية retail (featureForPath)، وكل تعديل يجعل الأجهزة تسحب المنيو (CASHIER_FACING).
 */
@Controller('admin/retail')
@UseGuards(AdminAuthGuard)
@RequirePermission('menu.products')
export class RetailAdminController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('label-formats')
  list(@CurrentAdmin() a: AdminContext) {
    return this.prisma.scaleLabelFormat.findMany({ where: { companyId: a.companyId }, orderBy: [{ prefix: 'asc' }] });
  }

  @Post('label-formats')
  async create(@CurrentAdmin() a: AdminContext, @Body() dto: LabelFormatDto) {
    const data = check(dto);
    return this.unique(() => this.prisma.scaleLabelFormat.create({ data: { ...data, companyId: a.companyId } }), data.prefix);
  }

  @Put('label-formats/:id')
  async update(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: LabelFormatDto) {
    await this.own(a, id);
    const data = check(dto);
    return this.unique(() => this.prisma.scaleLabelFormat.update({ where: { id }, data }), data.prefix);
  }

  @Delete('label-formats/:id')
  async remove(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.own(a, id);
    await this.prisma.scaleLabelFormat.delete({ where: { id } });
    return { ok: true };
  }

  private async own(a: AdminContext, id: string) {
    const f = await this.prisma.scaleLabelFormat.findFirst({ where: { id, companyId: a.companyId } });
    if (!f) throw new NotFoundException('الصيغة غير موجودة');
    return f;
  }

  private async unique<T>(op: () => Promise<T>, prefix: string): Promise<T> {
    try {
      return await op();
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new BadRequestException(`توجد صيغة أخرى بالبادئة ${prefix}`);
      }
      throw e;
    }
  }
}

function check(dto: LabelFormatDto) {
  const data = {
    name: dto.name.trim(),
    prefix: dto.prefix.trim(),
    identityLength: dto.identityLength,
    valueKind: dto.valueKind,
    valueLength: dto.valueLength,
    valueDecimals: dto.valueDecimals,
    priceCheckDigit: dto.priceCheckDigit ?? false,
    isActive: dto.isActive ?? true,
  };
  const err = labelFormatError(data);
  if (err) throw new BadRequestException(err);
  return data;
}
