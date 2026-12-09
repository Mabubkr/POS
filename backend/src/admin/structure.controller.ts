import {
  ForbiddenException, BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEmail, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, Min, MinLength } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { dupCode } from './org.controller';

const CODE = /^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/;
const CODE_MSG = 'الكود حروف إنجليزية وأرقام وشرطة، حتى 20 خانة';

/** الاسم يُقصّ قبل التحقق: مسافات فقط = فارغ فيُرفض (لا يُحفظ اسم فارغ) */
const trimmed = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

class RegionDto {
  @Matches(CODE, { message: CODE_MSG }) code: string;
  @trimmed() @IsString() @MinLength(1) name: string;
  @IsOptional() @IsString() nameEn?: string;
  @IsOptional() @IsUUID() parentId?: string | null;
  /** مستوى العقدة لتجميع المبيعات: منطقة / مدينة / حي */
  @IsOptional() @IsIn(['REGION', 'CITY', 'DISTRICT']) level?: string;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

class FranchiseeDto {
  @Matches(CODE, { message: CODE_MSG }) code: string;
  @trimmed() @IsString() @MinLength(1) name: string;
  @IsOptional() @IsString() nameEn?: string;
  @IsOptional() @Matches(/^3\d{13}3$/, { message: 'الرقم الضريبي 15 رقمًا يبدأ وينتهي بـ 3' }) vatNumber?: string;
  @IsOptional() @IsString() crNumber?: string;
  @IsOptional() @IsString() street?: string;
  @IsOptional() @Matches(/^\d{4}$/, { message: 'رقم المبنى 4 أرقام' }) buildingNumber?: string;
  @IsOptional() @IsString() district?: string;
  @IsOptional() @IsString() city?: string;
  @IsOptional() @Matches(/^\d{5}$/, { message: 'الرمز البريدي 5 أرقام' }) postalCode?: string;
  @IsOptional() @IsString() contactName?: string;
  @IsOptional() @IsString() phone?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsInt() @Min(0) @Max(10000) royaltyBp?: number;
  @IsOptional() @IsInt() @Min(0) @Max(10000) marketingBp?: number;
  @IsOptional() @IsInt() @Min(0) marketingThreshold?: number | null;
  @IsOptional() @IsIn(['MONTHLY', 'QUARTERLY']) feePeriod?: string;
  @IsOptional() @IsString() notes?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

const blank = <T extends object>(dto: T) =>
  Object.fromEntries(Object.entries(dto).map(([k, v]) => [k, typeof v === 'string' ? v.trim() || null : v])) as T;

/** الهيكل التنظيمي: المناطق وشركات الامتياز. لا حذف: إيقاف فقط، لأن الفروع والتقارير تحمل أكوادها. */
/** المناطق وشركات الامتياز تُدار مركزيًا */
function central(a: AdminContext) {
  if (a.branchIds) throw new ForbiddenException('إدارة المناطق وشركات الامتياز للإدارة المركزية');
}

@Controller('admin')
@UseGuards(AdminAuthGuard)
export class StructureController {
  constructor(private readonly prisma: PrismaService) {}

  // ───────────── المناطق ─────────────

  @RequirePermission() // تحتاجها فلاتر التقارير في كل الصفحات
  @Get('regions')
  async regions(@CurrentAdmin() a: AdminContext) {
    const list = await this.prisma.region.findMany({
      where: { companyId: a.companyId },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { branches: true } } },
    });
    const out = list.map(({ _count, ...r }) => ({ ...r, branchCount: _count.branches }));
    if (!a.branchIds) return out;
    // المستخدم المحصور: مناطق فروعه وأصولها فقط
    const mine = await this.prisma.branch.findMany({ where: { id: { in: a.branchIds } }, select: { regionId: true } });
    const keep = new Set<string>();
    const parent = new Map(list.map((r) => [r.id, r.parentId]));
    for (const b of mine) for (let r = b.regionId; r && !keep.has(r); r = parent.get(r) ?? null) keep.add(r);
    return out.filter((r) => keep.has(r.id));
  }

  @RequirePermission('org.branches')
  @Post('regions')
  async createRegion(@CurrentAdmin() a: AdminContext, @Body() dto: RegionDto) {
    central(a);
    await this.checkParent(a, null, dto.parentId);
    return this.prisma.region.create({ data: { ...blank(dto), name: dto.name.trim(), code: dto.code.toUpperCase(), companyId: a.companyId } }).catch(dupCode);
  }

  @RequirePermission('org.branches')
  @Put('regions/:id')
  async updateRegion(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RegionDto) {
    central(a);
    const r = await this.prisma.region.findFirst({ where: { id, companyId: a.companyId } });
    if (!r) throw new NotFoundException('المنطقة غير موجودة');
    if (dto.code.toUpperCase() !== r.code) throw new BadRequestException(`كود المنطقة ${r.code} ثابت ولا يتغير`);
    await this.checkParent(a, id, dto.parentId);
    return this.prisma.region.update({ where: { id }, data: { ...blank(dto), name: dto.name.trim(), code: r.code, parentId: dto.parentId || null } });
  }

  /** المنطقة الأم من نفس الشركة، وبلا حلقات (منطقة لا تكون أمًّا لنفسها أو لأحد أصولها) */
  private async checkParent(a: AdminContext, id: string | null, parentId?: string | null) {
    if (!parentId) return;
    const all = await this.prisma.region.findMany({ where: { companyId: a.companyId }, select: { id: true, parentId: true } });
    const parent = new Map(all.map((r) => [r.id, r.parentId]));
    if (!parent.has(parentId)) throw new BadRequestException('المنطقة الأم غير صحيحة');
    for (let p: string | null | undefined = parentId, n = 0; p && n < 50; p = parent.get(p), n++) {
      if (p === id) throw new BadRequestException('لا يمكن أن تكون المنطقة تابعة لنفسها');
    }
  }

  // ───────────── شركات الامتياز ─────────────

  @RequirePermission('org.branches')
  @Get('franchisees')
  async franchisees(@CurrentAdmin() a: AdminContext) {
    const list = await this.prisma.franchisee.findMany({
      where: { companyId: a.companyId, ...(a.branchIds ? { branches: { some: { id: { in: a.branchIds } } } } : {}) },
      orderBy: { name: 'asc' },
      include: { branches: { where: a.branchIds ? { id: { in: a.branchIds } } : {}, select: { id: true, name: true, code: true, status: true } } },
    });
    return list;
  }

  @RequirePermission('org.branches')
  @Post('franchisees')
  createFranchisee(@CurrentAdmin() a: AdminContext, @Body() dto: FranchiseeDto) {
    central(a);
    return this.prisma.franchisee.create({ data: { ...blank(dto), name: dto.name.trim(), code: dto.code.toUpperCase(), companyId: a.companyId } }).catch(dupCode);
  }

  @RequirePermission('org.branches')
  @Put('franchisees/:id')
  async updateFranchisee(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: FranchiseeDto) {
    central(a);
    const f = await this.prisma.franchisee.findFirst({ where: { id, companyId: a.companyId } });
    if (!f) throw new NotFoundException('شركة الامتياز غير موجودة');
    if (dto.code.toUpperCase() !== f.code) throw new BadRequestException(`كود شركة الامتياز ${f.code} ثابت ولا يتغير`);
    // تغيير الرقم الضريبي بعد ربط أجهزة فروعها بالهيئة يتطلب إعادة ربطها
    if (f.vatNumber && dto.vatNumber !== undefined && (dto.vatNumber || null) !== f.vatNumber) {
      const linked = await this.prisma.device.count({ where: { branch: { franchiseeId: id }, zatcaStatus: { not: 'NONE' } } });
      if (linked) throw new BadRequestException(`لا يمكن تغيير الرقم الضريبي: ${linked} جهاز من فروعها مربوط بالهيئة بالرقم الحالي`);
    }
    return this.prisma.franchisee.update({ where: { id }, data: { ...blank(dto), name: dto.name.trim(), code: f.code } });
  }
}
