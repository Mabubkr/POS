import {
  BadRequestException, Body, Controller, Get, HttpCode, Injectable, Logger, NotFoundException, OnModuleInit, Param, Post, Put, UseGuards,
} from '@nestjs/common';
import { ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { ALL_FEATURES, DEFAULT_FEATURES, FEATURES, forgetCompany } from '../auth/access';
import { PlatformGuard, PlatformRoles } from './platform.guard';

class PlanDto {
  @IsString() @MinLength(2) @MaxLength(60) name: string;
  @IsOptional() @IsString() @MaxLength(300) description?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(0) priceMonthly?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(1) @Max(10000) maxBranches?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(1) @Max(100000) maxDevices?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(1) @Max(100000) maxUsers?: number | null;
  @IsArray() @ArrayUnique() @IsIn(ALL_FEATURES, { each: true }) features: string[];
  @IsOptional() @IsBoolean() isTrial?: boolean;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(1) @Max(90) trialDays?: number | null;
  @IsOptional() @IsInt() sort?: number;
}
class ArchiveDto {
  @IsBoolean() archived: boolean;
}

/** الباقات الافتراضية عند أول تشغيل (تُعدَّل من لوحة المنصة) */
@Injectable()
export class PlansBootstrap implements OnModuleInit {
  private readonly log = new Logger('Plans');
  constructor(private readonly prisma: PrismaService) {}
  async onModuleInit() {
    if (await this.prisma.plan.count()) return;
    await this.prisma.plan.createMany({ data: [
      { code: 'trial', name: 'تجريبية', description: 'لرابط الديمو: كل الخصائص لفترة محدودة', maxBranches: 2, maxDevices: 3, maxUsers: 3, features: DEFAULT_FEATURES, isTrial: true, trialDays: 14, sort: 0 },
      { code: 'basic', name: 'أساسية', description: 'نقاط البيع والمنيو والتقارير والفوترة الإلكترونية', maxBranches: 1, maxDevices: 2, maxUsers: 3, features: ['zatca'], sort: 10 },
      { code: 'pro', name: 'احترافية', description: 'الأساسية + المخزون والوصفات والمشتريات وقنوات التوصيل', maxBranches: 5, maxDevices: 10, maxUsers: 10, features: ['zatca', 'inventory', 'purchasing', 'channels', 'import', 'qrmenu'], sort: 20 },
      { code: 'enterprise', name: 'المؤسسات', description: 'كل الخصائص بما فيها التصنيع، بحدود حسب الاتفاق', features: DEFAULT_FEATURES, sort: 30 },
    ], skipDuplicates: true }); // نسختان تبدآن معًا على قاعدة فارغة (اختبارات متوازية، أو أكثر من خادم): لا تتعارضان
    this.log.log('Default plans created');
  }
}

@Controller('platform/plans')
@UseGuards(PlatformGuard)
export class PlansController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list() {
    const [plans, counts] = await Promise.all([
      this.prisma.plan.findMany({ orderBy: [{ archived: 'asc' }, { sort: 'asc' }] }),
      this.prisma.company.groupBy({ by: ['planCode'], _count: true }),
    ]);
    return {
      plans: plans.map((p) => ({ ...p, companies: counts.find((c) => c.planCode === p.code)?._count ?? 0 })),
      features: FEATURES,
    };
  }

  /** إنشاء أو تعديل باقة. تغيير الخصائص يسري على شركاتها خلال 30 ثانية */
  @PlatformRoles('OWNER', 'MANAGER')
  @Put(':code')
  async save(@Param('code') code: string, @Body() dto: PlanDto) {
    if (!/^[a-z0-9-]{2,30}$/.test(code)) throw new BadRequestException('رمز الباقة: حروف إنجليزية صغيرة وأرقام فقط (مثل pro)');
    const data = {
      name: dto.name.trim(), description: dto.description?.trim() || null, priceMonthly: dto.priceMonthly ?? null,
      maxBranches: dto.maxBranches ?? null, maxDevices: dto.maxDevices ?? null, maxUsers: dto.maxUsers ?? null,
      features: dto.features, isTrial: dto.isTrial ?? false, trialDays: dto.isTrial ? dto.trialDays ?? 14 : null, sort: dto.sort ?? 100,
    };
    await this.prisma.plan.upsert({ where: { code }, create: { code, ...data }, update: data });
    // اسم الباقة المعروض للشركات المرتبطة بها
    await this.prisma.company.updateMany({ where: { planCode: code }, data: { plan: data.name } });
    forgetCompany();
    return { code };
  }

  @PlatformRoles('OWNER', 'MANAGER')
  @Post(':code/archive')
  @HttpCode(200)
  async archive(@Param('code') code: string, @Body() dto: ArchiveDto) {
    if (!(await this.prisma.plan.findUnique({ where: { code } }))) throw new NotFoundException();
    await this.prisma.plan.update({ where: { code }, data: { archived: dto.archived } });
    return { ok: true };
  }

  /** نسخ حدود الباقة (الفروع/الأجهزة/المستخدمين) إلى كل شركاتها */
  @PlatformRoles('OWNER', 'MANAGER')
  @Post(':code/apply-limits')
  @HttpCode(200)
  async applyLimits(@Param('code') code: string) {
    const p = await this.prisma.plan.findUnique({ where: { code } });
    if (!p) throw new NotFoundException();
    const r = await this.prisma.company.updateMany({ where: { planCode: code }, data: { maxBranches: p.maxBranches, maxDevices: p.maxDevices, maxUsers: p.maxUsers } });
    return { changed: r.count };
  }
}
