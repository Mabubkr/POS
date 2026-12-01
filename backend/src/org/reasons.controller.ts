import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { CurrentDevice, DeviceAuthGuard, DeviceContext } from '../auth/device-auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { can } from '../auth/permissions';
import { REASON_KINDS, ReasonKind, reasonsOf } from './reasons';

const KINDS = Object.keys(REASON_KINDS);
const kindOf = (k?: string): ReasonKind => {
  const v = k ?? 'RECEIPT_SHORT';
  if (!KINDS.includes(v)) throw new BadRequestException('نوع قائمة غير معروف');
  return v as ReasonKind;
};

class CreateReasonDto {
  @IsIn(KINDS) kind: string;
  @Matches(/^[A-Z][A-Z0-9_]{1,29}$/, { message: 'الكود بحروف إنجليزية كبيرة وأرقام و _ (مثل: WRONG_ITEM)' }) code: string;
  @IsString() @MinLength(2) @MaxLength(80) label: string;
  @IsOptional() @IsBoolean() requiresNote?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(100000) sortOrder?: number;
}
class UpdateReasonDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) label?: string;
  @IsOptional() @IsBoolean() requiresNote?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(100000) sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

/**
 * قوائم الأسباب: القراءة لكل مستخدم مسجّل (يحتاجها من يستلم)، والتعديل لمن يملك إعدادات المنشأة أو التوريد.
 * لا حذف: السبب المستخدم في سجلات سابقة يُوقف فقط، فتبقى التقارير صحيحة.
 */
@Controller('admin/reasons')
@UseGuards(AdminAuthGuard)
export class ReasonsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  list(@CurrentAdmin() a: AdminContext, @Query('kind') kind?: string, @Query('all') all?: string) {
    return reasonsOf(this.prisma, a.companyId, kindOf(kind), all === '1');
  }

  @Get('kinds')
  kinds() {
    return Object.entries(REASON_KINDS).map(([key, label]) => ({ key, label }));
  }

  /** أسباب الاستلام لمسؤول التوريد أو الإعدادات؛ أسباب الفواتير (الإلغاء والمرتجع) لإعدادات المنشأة فقط */
  private guard(a: AdminContext, kind: string) {
    const need = kind === 'RECEIPT_SHORT' ? ['org.settings', 'supply.settings'] : ['org.settings'];
    if (!can(a.permissions, need)) throw new ForbiddenException('لا تملك صلاحية تعديل هذه القائمة');
  }

  /** قوائم الفواتير (الإلغاء والمرتجع) تصل للكاشير مع المنيو */
  private async touchMenu(companyId: string, kind: string) {
    if (kind === 'ORDER_RETURN' || kind === 'ORDER_VOID') await this.prisma.company.update({ where: { id: companyId }, data: { menuChangedAt: new Date() } });
  }

  @Post()
  @RequirePermission('org.settings', 'supply.settings')
  async create(@CurrentAdmin() a: AdminContext, @Body() dto: CreateReasonDto) {
    const kind = kindOf(dto.kind);
    this.guard(a, kind);
    await reasonsOf(this.prisma, a.companyId, kind, true); // يضمن وجود الافتراضية أولًا
    const dup = await this.prisma.reasonCode.findFirst({ where: { companyId: a.companyId, kind, OR: [{ code: dto.code }, { label: dto.label.trim() }] } });
    if (dup) throw new ConflictException(dup.code === dto.code ? 'الكود مستخدم' : 'يوجد سبب بنفس الاسم');
    await this.touchMenu(a.companyId, kind);
    const max = await this.prisma.reasonCode.aggregate({ where: { companyId: a.companyId, kind }, _max: { sortOrder: true } });
    return this.prisma.reasonCode.create({
      data: {
        companyId: a.companyId, kind, code: dto.code, label: dto.label.trim(), requiresNote: !!dto.requiresNote,
        sortOrder: dto.sortOrder ?? (max._max.sortOrder ?? 0) + 10,
      },
    });
  }

  @Put(':id')
  @RequirePermission('org.settings', 'supply.settings')
  async update(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateReasonDto) {
    const r = await this.prisma.reasonCode.findFirst({ where: { id, companyId: a.companyId } });
    if (!r) throw new NotFoundException();
    this.guard(a, r.kind);
    if (dto.label && dto.label.trim() !== r.label) {
      const dup = await this.prisma.reasonCode.findFirst({ where: { companyId: a.companyId, kind: r.kind, label: dto.label.trim(), NOT: { id } } });
      if (dup) throw new ConflictException('يوجد سبب بنفس الاسم');
    }
    if (dto.isActive === false) {
      const active = await this.prisma.reasonCode.count({ where: { companyId: a.companyId, kind: r.kind, isActive: true, NOT: { id } } });
      if (!active) throw new BadRequestException('يجب أن يبقى سبب واحد مفعّل على الأقل');
    }
    await this.touchMenu(a.companyId, r.kind);
    return this.prisma.reasonCode.update({
      where: { id },
      data: { label: dto.label?.trim(), requiresNote: dto.requiresNote, sortOrder: dto.sortOrder, isActive: dto.isActive },
    });
  }
}

/** للكاشير: قائمة الأسباب المفعّلة (يحفظها محليًا للعمل بدون إنترنت) */
@Controller('sync/reasons')
@UseGuards(DeviceAuthGuard)
export class DeviceReasonsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  list(@CurrentDevice() d: DeviceContext, @Query('kind') kind?: string) {
    return reasonsOf(this.prisma, d.companyId, kindOf(kind));
  }
}
