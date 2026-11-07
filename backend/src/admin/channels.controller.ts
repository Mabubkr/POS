import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { OrderType } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsEnum, IsInt, IsOptional, IsString, IsUUID, Max, Min, MinLength, ValidateNested } from 'class-validator';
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
}
