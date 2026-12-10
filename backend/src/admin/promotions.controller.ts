import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';

/**
 * العروض: خصومات تلقائية تُطبَّق في الكاشير على أصناف أو فئات أو مقاسات.
 * المحرك نفسه يعمل في الكاشير بدون إنترنت؛ هنا الإدارة فقط (إنشاء، جدولة، إيقاف، إحصاءات).
 */

export const PROMO_KINDS = ['PERCENT', 'AMOUNT', 'FIXED_PRICE', 'BUY_GET'] as const;
const ORDER_TYPES = ['DRIVE_THRU', 'DINE_IN', 'TAKEAWAY', 'DELIVERY'];

class PromotionDto {
  @IsString() @MinLength(2, { message: 'اسم العرض مطلوب' }) @MaxLength(60) name: string;
  @IsOptional() @IsString() @MaxLength(60) nameEn?: string;
  @IsOptional() @IsString() @MaxLength(200) description?: string;
  @IsIn(PROMO_KINDS as unknown as string[]) kind: string;
  @IsInt() @Min(0) @Max(1_000_000) value: number;
  @IsOptional() @IsInt() @Min(1) @Max(20) buyQty?: number;
  @IsOptional() @IsInt() @Min(1) @Max(20) getQty?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(300) @IsUUID('all', { each: true }) productIds?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsUUID('all', { each: true }) categoryIds?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(30, { each: true }) sizeNames?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(1000) @IsUUID('all', { each: true }) branchIds?: string[];
  @IsOptional() @IsArray() @IsIn(ORDER_TYPES, { each: true }) orderTypes?: string[];
  @IsOptional() @IsDateString() startsAt?: string | null;
  @IsOptional() @IsDateString() endsAt?: string | null;
  @IsOptional() @IsArray() @IsInt({ each: true }) @Min(0, { each: true }) @Max(6, { each: true }) days?: number[];
  @IsOptional() @IsInt() @Min(0) @Max(1439) fromMinute?: number | null;
  @IsOptional() @IsInt() @Min(0) @Max(1439) toMinute?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(100) maxUnits?: number | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

class ActiveDto {
  @IsBoolean() isActive: boolean;
}

const uniq = <T>(a?: T[]) => [...new Set(a ?? [])];

@Controller('admin/promotions')
@UseGuards(AdminAuthGuard)
@RequirePermission('promotions.manage')
export class PromotionsController {
  constructor(private readonly prisma: PrismaService) {}

  /** حالة العرض الآن: PAUSED موقوف، SCHEDULED لم يبدأ، ENDED انتهى، ACTIVE ساري */
  private async who(a: AdminContext) {
    return (await this.prisma.user.findUnique({ where: { id: a.userId }, select: { name: true } }))?.name ?? null;
  }

  private status(p: { isActive: boolean; startsAt: Date | null; endsAt: Date | null }) {
    const now = Date.now();
    if (!p.isActive) return 'PAUSED';
    if (p.endsAt && p.endsAt.getTime() < now) return 'ENDED';
    if (p.startsAt && p.startsAt.getTime() > now) return 'SCHEDULED';
    return 'ACTIVE';
  }

  @Get()
  async list(@CurrentAdmin() a: AdminContext) {
    const rows = await this.prisma.promotion.findMany({ where: { companyId: a.companyId }, orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }] });
    return rows.map((p) => ({ ...p, status: this.status(p) }));
  }

  /** عدد مرات الاستخدام وإجمالي الخصم لكل عرض خلال آخر N يومًا (من الطلبات المدفوعة) */
  @Get('stats')
  async stats(@CurrentAdmin() a: AdminContext, @Query('days') daysQ?: string) {
    const days = Math.min(365, Math.max(1, parseInt(daysQ ?? '30', 10) || 30));
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await this.prisma.$queryRaw<{ id: string; uses: bigint; amount: bigint; orders: bigint }[]>(Prisma.sql`
      SELECT x->>'id' AS id,
             COUNT(DISTINCT o."id") AS orders,
             COUNT(*) AS uses,
             COALESCE(SUM((x->>'amount')::bigint), 0) AS amount
      FROM "Order" o, jsonb_array_elements(CASE WHEN jsonb_typeof(o."promotions") = 'array' THEN o."promotions" ELSE '[]'::jsonb END) x
      WHERE o."companyId" = ${a.companyId}::uuid
        AND o."status" = 'PAID'
        AND o."createdAt" >= ${since}
        AND jsonb_typeof(o."promotions") = 'array'
      GROUP BY 1`);
    return {
      days,
      items: rows.map((r) => ({ id: r.id, orders: Number(r.orders), uses: Number(r.uses), amount: Number(r.amount) })),
    };
  }

  /** خيارات النموذج: المنتجات (مع المقاس) والفئات والفروع والمقاسات المستخدمة */
  @Get('options')
  async options(@CurrentAdmin() a: AdminContext) {
    const [products, categories, branches] = await Promise.all([
      this.prisma.product.findMany({
        where: { companyId: a.companyId, isActive: true },
        select: { id: true, name: true, categoryId: true, parentId: true, sizeName: true, price: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      this.prisma.category.findMany({ where: { companyId: a.companyId, isActive: true }, select: { id: true, name: true }, orderBy: { sortOrder: 'asc' } }),
      this.prisma.branch.findMany({ where: { companyId: a.companyId }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    ]);
    const sizes = [...new Set(products.map((p) => p.sizeName?.trim()).filter((x): x is string => !!x))];
    return { products, categories, branches, sizes };
  }

  /** يتحقق من المنطق ومن أن المعرّفات تخص المنشأة ويجهّز بيانات الحفظ */
  private async build(a: AdminContext, dto: PromotionDto, wasActive?: boolean) {
    const kind = dto.kind;
    // MinLength يحسب المسافات؛ الاسم بعد القص هو ما يُحفظ فيجب أن يبقى اسمًا
    if (dto.name.trim().length < 2) throw new BadRequestException('اسم العرض مطلوب');
    if (kind === 'PERCENT' && (dto.value < 1 || dto.value > 100)) throw new BadRequestException('النسبة بين 1 و100');
    if ((kind === 'AMOUNT' || kind === 'FIXED_PRICE') && dto.value < 1) throw new BadRequestException(kind === 'AMOUNT' ? 'مبلغ الخصم مطلوب' : 'السعر مطلوب');
    if (kind === 'BUY_GET') {
      if (!dto.buyQty || !dto.getQty) throw new BadRequestException('حدّد كمية الشراء وكمية الهدية');
      if (dto.value < 1 || dto.value > 100) throw new BadRequestException('نسبة الخصم على الهدية بين 1 و100 (100 = مجانًا)');
    }
    const productIds = uniq(dto.productIds);
    const categoryIds = uniq(dto.categoryIds);
    const sizeNames = uniq((dto.sizeNames ?? []).map((s) => s.trim()).filter(Boolean));
    const branchIds = uniq(dto.branchIds);
    if (!productIds.length && !categoryIds.length && !sizeNames.length) {
      // عرض بلا استهداف = كل المنيو؛ مسموح لكن للنسبة فقط حتى لا يُخفَّض كل شيء بسعر ثابت بالخطأ
      if (kind === 'FIXED_PRICE') throw new BadRequestException('السعر الثابت يحتاج صنفًا أو فئة محددة');
    }
    const [pc, cc, bc] = await Promise.all([
      productIds.length ? this.prisma.product.count({ where: { companyId: a.companyId, id: { in: productIds } } }) : 0,
      categoryIds.length ? this.prisma.category.count({ where: { companyId: a.companyId, id: { in: categoryIds } } }) : 0,
      branchIds.length ? this.prisma.branch.count({ where: { companyId: a.companyId, id: { in: branchIds } } }) : 0,
    ]);
    if (pc !== productIds.length || cc !== categoryIds.length || bc !== branchIds.length) throw new BadRequestException('أحد الأصناف أو الفئات أو الفروع غير موجود');
    const startsAt = dto.startsAt ? new Date(dto.startsAt) : null;
    const endsAt = dto.endsAt ? new Date(dto.endsAt) : null;
    if (startsAt && endsAt && endsAt <= startsAt) throw new BadRequestException('تاريخ النهاية يجب أن يكون بعد البداية');
    const hasFrom = dto.fromMinute != null, hasTo = dto.toMinute != null;
    if (hasFrom !== hasTo) throw new BadRequestException('حدّد بداية الفترة اليومية ونهايتها معًا');
    if (hasFrom && dto.fromMinute === dto.toMinute) throw new BadRequestException('بداية الفترة ونهايتها متطابقتان');
    return {
      name: dto.name.trim(),
      nameEn: dto.nameEn?.trim() || null,
      description: dto.description?.trim() || null,
      kind,
      value: dto.value,
      buyQty: kind === 'BUY_GET' ? dto.buyQty! : null,
      getQty: kind === 'BUY_GET' ? dto.getQty! : null,
      productIds, categoryIds, sizeNames, branchIds,
      orderTypes: uniq(dto.orderTypes),
      startsAt, endsAt,
      days: uniq(dto.days).sort(),
      fromMinute: dto.fromMinute ?? null,
      toMinute: dto.toMinute ?? null,
      maxUnits: dto.maxUnits ?? null,
      // التعديل بلا isActive يُبقي الحالة كما هي (لا يعيد تفعيل عرض موقوف)
      isActive: dto.isActive ?? wasActive ?? true,
    };
  }

  @Post()
  async create(@CurrentAdmin() a: AdminContext, @Body() dto: PromotionDto) {
    const data = await this.build(a, dto);
    const p = await this.prisma.promotion.create({ data: { ...data, companyId: a.companyId, createdByName: await this.who(a) } });
    return { ...p, status: this.status(p) };
  }

  @Put(':id')
  async update(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PromotionDto) {
    const cur = await this.prisma.promotion.findFirst({ where: { id, companyId: a.companyId } });
    if (!cur) throw new NotFoundException();
    const p = await this.prisma.promotion.update({ where: { id }, data: await this.build(a, dto, cur.isActive) });
    return { ...p, status: this.status(p) };
  }

  @Put(':id/active')
  async setActive(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ActiveDto) {
    const cur = await this.prisma.promotion.findFirst({ where: { id, companyId: a.companyId } });
    if (!cur) throw new NotFoundException();
    const p = await this.prisma.promotion.update({ where: { id }, data: { isActive: dto.isActive } });
    return { ...p, status: this.status(p) };
  }

  /** نسخة موقوفة من العرض لتعديلها (موسم جديد مثلًا) */
  @Post(':id/duplicate')
  async duplicate(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    const cur = await this.prisma.promotion.findFirst({ where: { id, companyId: a.companyId } });
    if (!cur) throw new NotFoundException();
    const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = cur;
    const p = await this.prisma.promotion.create({ data: { ...rest, name: `${cur.name} (نسخة)`, isActive: false, createdByName: await this.who(a) } });
    return { ...p, status: this.status(p) };
  }

  /** الحذف لا يمس الطلبات القديمة: اسم العرض ومبلغه محفوظان في كل طلب */
  @Delete(':id')
  async remove(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    const cur = await this.prisma.promotion.findFirst({ where: { id, companyId: a.companyId } });
    if (!cur) throw new NotFoundException();
    await this.prisma.promotion.delete({ where: { id } });
    return { ok: true };
  }
}
