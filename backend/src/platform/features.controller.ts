import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Put, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsDateString, IsIn, IsOptional, IsString, MaxLength, ValidateIf, ValidateNested } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { ALL_FEATURES, DEFAULT_FEATURES, FEATURES, effectiveFeatures, forgetCompany } from '../auth/access';
import { CurrentPlatform, PlatformCtx, PlatformGuard, PlatformRoles } from './platform.guard';

class OverrideDto {
  @IsIn(ALL_FEATURES) feature!: string;
  @IsIn(['ADD', 'REMOVE']) mode!: 'ADD' | 'REMOVE';
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsDateString() expiresAt?: string | null;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
}
class OverridesDto {
  @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => OverrideDto) overrides!: OverrideDto[];
}

const label = (k: string) => FEATURES.find((f) => f.key === k)?.label ?? k;
const active = (o: { expiresAt: Date | null }) => !o.expiresAt || +o.expiresAt > Date.now();

/**
 * خصائص المنشأة: الباقة هي الأساس، ولكل منشأة استثناءات (تفعيل إضافي أو إيقاف)، اختياريًا حتى تاريخ.
 * عند انتهاء التاريخ يعود الوضع حسب الباقة تلقائيًا، والبيانات لا تُحذف عند إيقاف خاصية.
 */
@Controller('platform/companies')
@UseGuards(PlatformGuard)
export class CompanyFeaturesController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  @Get(':id/features')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    const c = await this.prisma.company.findUnique({ where: { id }, include: { planRef: true, features: { orderBy: { feature: 'asc' } } } });
    if (!c) throw new NotFoundException();
    const plan = c.planRef ? c.planRef.features : DEFAULT_FEATURES;
    return {
      catalog: FEATURES,
      plan: { code: c.planCode, name: c.planRef?.name ?? null, features: plan },
      overrides: c.features.map((o) => ({ feature: o.feature, mode: o.mode, expiresAt: o.expiresAt, note: o.note, by: o.createdByName, updatedAt: o.updatedAt, active: active(o) })),
      effective: effectiveFeatures(plan, c.features.filter(active)),
    };
  }

  /** يستبدل استثناءات المنشأة بالقائمة المرسلة، ويسجّل كل تغيير في سجل تدقيقها */
  @PlatformRoles('OWNER', 'MANAGER')
  @Put(':id/features')
  async save(@CurrentPlatform() p: PlatformCtx, @Param('id', ParseUUIDPipe) id: string, @Body() dto: OverridesDto) {
    const c = await this.prisma.company.findUnique({ where: { id }, include: { planRef: true, features: true } });
    if (!c) throw new NotFoundException();
    const plan = c.planRef ? c.planRef.features : DEFAULT_FEATURES;
    const keys = new Set<string>();
    for (const o of dto.overrides) {
      if (keys.has(o.feature)) throw new BadRequestException(`الخاصية مكررة: ${label(o.feature)}`);
      keys.add(o.feature);
      // استثناء بلا أثر: تفعيل ما في الباقة أصلًا، أو إيقاف ما ليس فيها
      if (o.mode === 'ADD' && plan.includes(o.feature)) throw new BadRequestException(`«${label(o.feature)}» ضمن الباقة أصلًا — لا حاجة لتفعيلها إضافيًا`);
      if (o.mode === 'REMOVE' && !plan.includes(o.feature)) throw new BadRequestException(`«${label(o.feature)}» ليست ضمن الباقة — لا حاجة لإيقافها`);
      if (o.expiresAt && +new Date(o.expiresAt) <= Date.now()) throw new BadRequestException(`تاريخ انتهاء «${label(o.feature)}» في الماضي`);
    }
    const before = new Map(c.features.map((o) => [o.feature, o]));
    const changes: string[] = [];
    await this.prisma.$transaction(async (tx) => {
      for (const o of c.features) {
        if (!keys.has(o.feature)) {
          await tx.companyFeature.delete({ where: { id: o.id } });
          changes.push(`«${label(o.feature)}» عادت حسب الباقة`);
        }
      }
      for (const o of dto.overrides) {
        const expiresAt = o.expiresAt ? new Date(o.expiresAt) : null;
        const old = before.get(o.feature);
        const data = { mode: o.mode, expiresAt, note: o.note?.trim() || null, createdByName: p.name };
        if (old) {
          if (old.mode === o.mode && +(old.expiresAt ?? 0) === +(expiresAt ?? 0) && (old.note ?? null) === data.note) continue;
          await tx.companyFeature.update({ where: { id: old.id }, data });
        } else {
          await tx.companyFeature.create({ data: { companyId: id, feature: o.feature, ...data } });
        }
        const until = expiresAt ? ` حتى ${expiresAt.toISOString().slice(0, 10)}` : '';
        changes.push(`«${label(o.feature)}» ${o.mode === 'ADD' ? 'مفعّلة إضافيًا' : 'موقوفة'}${until}`);
      }
    });
    forgetCompany(id);
    // تفعيل التجزئة أو إيقافها يغيّر ما يصل للكاشير (الباركودات وصيغ الملصقات): الأجهزة تسحب المنيو من جديد
    const touchesRetail = dto.overrides.some((o) => o.feature === 'retail') || c.features.some((o) => o.feature === 'retail' && !keys.has(o.feature));
    if (changes.length && touchesRetail) await this.prisma.company.update({ where: { id }, data: { menuChangedAt: new Date() } });
    if (changes.length) {
      await this.audit.record({
        companyId: id, userId: null, userName: `${p.name} (فريق المنصة)`, action: 'platform.features',
        label: `تعديل خصائص المنشأة: ${changes.join('، ')}`.slice(0, 500), entity: 'company', entityId: id, entityName: c.name,
        meta: { overrides: dto.overrides },
      });
    }
    return this.get(id);
  }
}
