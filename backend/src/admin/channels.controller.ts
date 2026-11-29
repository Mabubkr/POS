import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { OrderType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsNumberString, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested,
} from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';

/**
 * قنوات البيع: سعر المنتج يمكن أن يختلف حسب نوع الطلب (محلي/سفري/توصيل)
 * ولكل مزود توصيل (هنقرستيشن، جاهز…). ترتيب تحديد السعر في الكاشير:
 *   1) سعر خاص لهذا المزود  2) سعر خاص لنوع الطلب  3) سعر الفرع/الأساسي (+ نسبة زيادة المزود إن وُجدت)
 */

class ProviderDto {
  @IsString() @MinLength(1) name: string;
  @IsInt() @Min(0) @Max(10000) markupBp: number;
  @IsInt() @Min(0) @Max(10000) commissionBp: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsInt() sortOrder?: number;
}

class ChannelPriceDto {
  @IsEnum(OrderType) orderType: OrderType;
  @IsOptional() @IsUUID() providerId?: string | null;
  @IsInt() @Min(0) price: number;
}

class ProductPricesDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => ChannelPriceDto) prices: ChannelPriceDto[];
}

/** تكلفة إضافية حسب القناة: مكوّن مخزون يُستهلك فوق الوصفة */
class ChannelCostDto {
  @IsEnum(OrderType) orderType: OrderType;
  @IsOptional() @IsUUID() providerId?: string | null;
  @IsOptional() @IsUUID() productId?: string | null;
  @IsUUID() itemId: string;
  @IsNumberString() quantity: string;
  @IsIn(['ITEM', 'ORDER']) per: 'ITEM' | 'ORDER';
  @IsOptional() @IsString() @MaxLength(120) note?: string;
}

@Controller('admin/channels')
@UseGuards(AdminAuthGuard)
@RequirePermission('menu.channels')
export class ChannelsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('providers')
  @RequirePermission('menu.channels', 'menu.products', 'reports.view')
  providers(@CurrentAdmin() a: AdminContext) {
    return this.prisma.deliveryProvider.findMany({ where: { companyId: a.companyId }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
  }

  @Post('providers')
  createProvider(@CurrentAdmin() a: AdminContext, @Body() dto: ProviderDto) {
    return this.prisma.deliveryProvider.create({ data: { ...dto, name: dto.name.trim(), companyId: a.companyId } });
  }

  @Put('providers/:id')
  async updateProvider(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ProviderDto) {
    const p = await this.prisma.deliveryProvider.findFirst({ where: { id, companyId: a.companyId } });
    if (!p) throw new NotFoundException();
    return this.prisma.deliveryProvider.update({ where: { id }, data: { ...dto, name: dto.name.trim() } });
  }

  /** كل أسعار القنوات لكل المنتجات (لجدول الأسعار) */
  @Get('prices')
  @RequirePermission('menu.channels', 'menu.products')
  prices(@CurrentAdmin() a: AdminContext) {
    return this.prisma.productChannelPrice.findMany({ where: { product: { companyId: a.companyId } } });
  }

  /** استبدال أسعار القنوات لمنتج واحد */
  @Put('prices/:productId')
  async setPrices(@CurrentAdmin() a: AdminContext, @Param('productId', ParseUUIDPipe) productId: string, @Body() dto: ProductPricesDto) {
    const product = await this.prisma.product.findFirst({ where: { id: productId, companyId: a.companyId } });
    if (!product) throw new NotFoundException('المنتج غير موجود');
    const providerIds = [...new Set(dto.prices.map((p) => p.providerId).filter(Boolean))] as string[];
    if (providerIds.length) {
      const n = await this.prisma.deliveryProvider.count({ where: { companyId: a.companyId, id: { in: providerIds } } });
      if (n !== providerIds.length) throw new BadRequestException('مزود توصيل غير صحيح');
    }
    for (const p of dto.prices) {
      if (p.providerId && p.orderType !== 'DELIVERY') throw new BadRequestException('سعر المزود يكون لطلبات التوصيل فقط');
    }
    // مفتاح فريد يدويًا (PostgreSQL لا يمنع تكرار NULL في القيد الفريد)
    const keys = new Set<string>();
    for (const p of dto.prices) {
      const k = `${p.orderType}|${p.providerId ?? ''}`;
      if (keys.has(k)) throw new BadRequestException('سعر مكرر لنفس القناة');
      keys.add(k);
    }
    await this.prisma.$transaction([
      this.prisma.productChannelPrice.deleteMany({ where: { productId } }),
      this.prisma.productChannelPrice.createMany({
        data: dto.prices.map((p) => ({ productId, orderType: p.orderType, providerId: p.providerId || null, price: p.price })),
      }),
    ]);
    return this.prisma.productChannelPrice.findMany({ where: { productId } });
  }

  // ───── التكلفة الإضافية حسب القناة ─────

  /** القواعد مع أسماء المنتج والمكوّن وتكلفته الحالية (متوسط كل الفروع) */
  @Get('costs')
  @RequirePermission('menu.channels', 'recipes.manage', 'reports.view')
  async costs(@CurrentAdmin() a: AdminContext) {
    const rows = await this.prisma.channelCost.findMany({
      where: { companyId: a.companyId },
      include: {
        product: { select: { name: true, sizeName: true } },
        provider: { select: { name: true } },
        item: { select: { name: true, baseUnit: true } },
      },
      orderBy: [{ orderType: 'asc' }, { createdAt: 'asc' }],
    });
    const avg = rows.length ? await this.prisma.$queryRaw<{ itemId: string; avg: number }[]>`
      SELECT "itemId"::text, (CASE WHEN SUM(quantity) > 0 THEN SUM(value) / SUM(quantity) ELSE MAX("lastCost") END)::float AS avg
      FROM "StockLevel" WHERE "itemId" = ANY(${[...new Set(rows.map((r) => r.itemId))]}::uuid[]) GROUP BY "itemId"` : [];
    return rows.map((r) => ({
      id: r.id, orderType: r.orderType, providerId: r.providerId, providerName: r.provider?.name ?? null,
      productId: r.productId, productName: r.product ? `${r.product.name}${r.product.sizeName ? ` — ${r.product.sizeName}` : ''}` : null,
      itemId: r.itemId, itemName: r.item.name, baseUnit: r.item.baseUnit, quantity: r.quantity.toString(), per: r.per, note: r.note,
      // تكلفة القاعدة الواحدة بالهللة (الكمية × متوسط تكلفة المكوّن)
      unitCost: Math.round(Number(r.quantity) * (avg.find((x) => x.itemId === r.itemId)?.avg ?? 0)),
    }));
  }

  @Post('costs')
  @RequirePermission('menu.channels')
  async addCost(@CurrentAdmin() a: AdminContext, @Body() dto: ChannelCostDto) {
    if (Number(dto.quantity) <= 0) throw new BadRequestException('الكمية أكبر من صفر');
    if (dto.providerId && dto.orderType !== 'DELIVERY') throw new BadRequestException('مزوّد التوصيل يكون لطلبات التوصيل فقط');
    const [item, provider, product] = await Promise.all([
      this.prisma.inventoryItem.findFirst({ where: { id: dto.itemId, companyId: a.companyId } }),
      dto.providerId ? this.prisma.deliveryProvider.findFirst({ where: { id: dto.providerId, companyId: a.companyId } }) : true,
      dto.productId ? this.prisma.product.findFirst({ where: { id: dto.productId, companyId: a.companyId } }) : true,
    ]);
    if (!item) throw new BadRequestException('صنف المخزون غير موجود');
    if (!provider) throw new BadRequestException('مزوّد توصيل غير صحيح');
    if (!product) throw new BadRequestException('المنتج غير موجود');
    const dup = await this.prisma.channelCost.findFirst({
      where: { companyId: a.companyId, orderType: dto.orderType, providerId: dto.providerId || null, productId: dto.productId || null, itemId: dto.itemId },
    });
    if (dup) throw new BadRequestException('هذا المكوّن مضاف لنفس القناة والمنتج؛ عدّل كميته بحذفه وإضافته');
    return this.prisma.channelCost.create({
      data: {
        companyId: a.companyId, orderType: dto.orderType, providerId: dto.providerId || null, productId: dto.productId || null,
        itemId: dto.itemId, quantity: dto.quantity, per: dto.per, note: dto.note?.trim() || null,
      },
    });
  }

  @Delete('costs/:id')
  @RequirePermission('menu.channels')
  async deleteCost(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    const r = await this.prisma.channelCost.findFirst({ where: { id, companyId: a.companyId } });
    if (!r) throw new NotFoundException();
    await this.prisma.channelCost.delete({ where: { id } });
    return { ok: true };
  }
}
