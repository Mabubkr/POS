import { oneBranch } from '../auth/scope';
import {
  BadRequestException,
  ForbiddenException, Body, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, Res, UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { InventoryItemType, StockDocType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsEmail, IsEnum, IsIn, IsInt, IsNumberString, IsOptional, IsString, IsUUID, Max, Min, MinLength, ValidateNested, ValidateIf, isUUID } from 'class-validator';
import { checkCode, ITEM_PREFIX, keepCode, nextCode } from '../org/codes';
import { businessDateOf, ymd } from '../org/business-day';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { writeJournalCsv } from './journal-export';
import { assertSince, branchesOf, dateRange, pageOf, sinceOn, sinceOnDocs, WinQuery } from '../common/list-window';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { Fx } from './fx';
import { ProductionService } from './production.service';
import { PurchasesService } from './purchases.service';
import { StockService } from './stock.service';
import { StockReportsService } from './stock-reports.service';

// ───── DTOs (الكميات والأسعار نصوص عشرية لتفادي أخطاء الكسور) ─────
class ItemDto {
  @IsString() @MinLength(1) name: string;
  @IsOptional() @IsString() nameEn?: string;
  @IsOptional() @IsString() sku?: string;
  @IsEnum(InventoryItemType) type: InventoryItemType;
  @IsOptional() @IsString() group?: string;
  @IsOptional() @IsUUID() categoryId?: string | null;
  @IsString() @MinLength(1) baseUnit: string;
  @IsOptional() @IsString() purchaseUnit?: string;
  @IsOptional() @IsNumberString() purchaseFactor?: string;
  // وحدة التخزين (للجرد والأرصدة): كم وحدة أساسية فيها
  @IsOptional() @IsString() storageUnit?: string;
  @IsOptional() @IsNumberString() storageFactor?: string;
  @IsOptional() @IsString() sapCode?: string;
  /** وزن الوحدة الأساسية بالكيلو (للأصناف المعدودة) لتقدير حمولة الرحلات */
  @IsOptional() @ValidateIf((_o, v) => v !== null && v !== '') @IsNumberString() unitWeightKg?: string | null;
  // التوريد للفروع
  @IsOptional() @IsIn(['WAREHOUSE', 'SUPPLIER']) supplyMode?: string;
  @IsOptional() @IsIn(['MANDATORY', 'OPTIONAL', 'EXEMPT']) franchisePolicy?: string;
  @IsOptional() @IsInt() @Min(1) shelfLifeDays?: number | null;
  @IsOptional() @IsNumberString() reorderLevel?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

class SupplierDto {
  @IsString() @MinLength(1) name: string;
  @IsOptional() @IsString() vatNumber?: string;
  @IsOptional() @IsString() crNumber?: string;
  @IsOptional() @IsString() phone?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() address?: string;
  @IsOptional() @IsInt() @Min(0) paymentTermsDays?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

class InvoiceLineDto {
  @IsUUID() itemId: string;
  @IsNumberString() quantity: string;
  @IsIn(['BASE', 'PURCHASE']) unit: 'BASE' | 'PURCHASE';
  @IsNumberString() unitPrice: string; // هللة لكل وحدة مُدخلة، قبل الضريبة
  @IsOptional() @IsInt() @Min(0) lineDiscount?: number;
  @IsOptional() @IsInt() @Min(0) taxRateBp?: number;
  @IsOptional() @IsUUID() poLineId?: string;
  @IsOptional() @IsDateString() expiryDate?: string;
}

class InvoiceDto {
  @IsUUID() branchId: string;
  @IsUUID() supplierId: string;
  @IsOptional() @IsString() supplierInvoiceNo?: string;
  @IsDateString() date: string;
  @IsOptional() @IsInt() @Min(0) discount?: number;
  @IsOptional() @IsInt() @Min(0) otherCharges?: number;
  @IsOptional() @IsInt() @Min(0) chargesVat?: number;
  @IsOptional() @IsString() notes?: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => InvoiceLineDto) lines: InvoiceLineDto[];
}

class ReturnLineDto {
  @IsUUID() invoiceLineId: string;
  @IsNumberString() baseQty: string;
}

class ReturnDto {
  @IsDateString() date: string;
  @IsOptional() @IsString() reason?: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => ReturnLineDto) lines: ReturnLineDto[];
}

class PaymentDto {
  @IsUUID() supplierId: string;
  @IsDateString() date: string;
  @IsInt() @Min(1) @Max(2_147_483_647) amount: number; // حد عمود Int في القاعدة، وإلا صار الطلب 500
  @IsIn(['CASH', 'BANK']) method: 'CASH' | 'BANK';
  @IsOptional() @IsString() reference?: string;
  @IsOptional() @IsString() notes?: string;
}

class QtyLineDto {
  @IsUUID() itemId: string;
  @IsNumberString() quantity: string;
  @IsOptional() @IsNumberString() unitCost?: string;
}

class StockDocDto {
  @IsEnum(StockDocType) type: StockDocType;
  @IsUUID() branchId: string;
  @IsOptional() @IsUUID() toBranchId?: string;
  @IsDateString() date: string;
  @IsOptional() @IsString() reason?: string;
  @IsOptional() @IsUUID() outputItemId?: string;
  @IsOptional() @IsNumberString() outputQty?: string;
  @IsOptional() @IsInt() @Min(0) extraCost?: number;
  @IsArray() @ValidateNested({ each: true }) @Type(() => QtyLineDto) lines: QtyLineDto[];
}

class CategoryDto {
  @IsString() @MinLength(1) name: string;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
  /** المجموعة الرئيسية (مستويان فقط). غير مذكور = بلا تغيير، وnull = مجموعة رئيسية */
  @IsOptional() @IsUUID() parentId?: string | null;
}

class SupplierItemDto {
  @IsUUID() itemId: string;
  @IsOptional() @IsString() supplierSku?: string;
  @IsOptional() @IsBoolean() isPreferred?: boolean;
}
class SupplierItemsDto {
  @IsArray() @ArrayMaxSize(3000) @ValidateNested({ each: true }) @Type(() => SupplierItemDto) items: SupplierItemDto[];
}

class ProductionOrderDto {
  @IsUUID() branchId: string;
  @IsDateString() date: string;
  @IsUUID() outputItemId: string;
  @IsNumberString() plannedQty: string;
  @IsOptional() @IsString() reason?: string;
}

class CompleteLineDto {
  @IsUUID() itemId: string;
  @IsNumberString() quantity: string;
}

class CompleteDto {
  @IsNumberString() outputQty: string;
  @IsOptional() @IsInt() @Min(0) extraCost?: number;
  @IsOptional() @IsString() reason?: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => CompleteLineDto) lines: CompleteLineDto[];
}

class ModifierRecipeLineDto {
  @IsUUID() itemId: string;
  @IsOptional() @IsNumberString() quantity?: string;
  @IsOptional() @IsUUID() replacesItemId?: string;
}
class ModifierRecipeDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => ModifierRecipeLineDto) lines: ModifierRecipeLineDto[];
}

class SubstituteDto {
  @IsUUID() itemId: string;
  @IsNumberString() quantity: string;
}

/** سطر وصفة المنتج: مع بدائل مرتبة بالأولوية (الأول يُستعمل أولًا إن نقص الأساسي) */
class RecipeLineDto extends QtyLineDto {
  /** نسبة الهدر % فوق الكمية (الافتراضي 0) */
  @IsOptional() @IsNumberString() lossPct?: string;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => SubstituteDto) substitutes?: SubstituteDto[];
}

class RecipeDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => RecipeLineDto) lines: RecipeLineDto[];
}

class ProductionRecipeDto {
  @IsNumberString() outputQty: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => QtyLineDto) lines: QtyLineDto[];
}

@Controller('admin/inventory')
@UseGuards(AdminAuthGuard)
@RequirePermission('inventory.items')
export class InventoryController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly purchases: PurchasesService,
    private readonly stock: StockService,
    private readonly production: ProductionService,
    private readonly stockReports: StockReportsService,
    private readonly audit: AuditService,
  ) {}

  // ───────────── تصنيفات المخزون ─────────────

  /** ينقل نصوص "المجموعة" القديمة إلى تصنيفات حقيقية (مرة واحدة لكل صنف) */
  private async migrateGroups(companyId: string) {
    const legacy = await this.prisma.inventoryItem.findMany({
      where: { companyId, categoryId: null, group: { not: null } },
      select: { id: true, group: true },
    });
    for (const it of legacy) {
      // «أب > ابن» (أو ›) ينشئ مجموعة رئيسية وفرعية تحتها؛ الصنف يتبع الفرعية ويحمل اسمها في group
      const parts = it.group!.split(/[>›]/).map((p) => p.trim()).filter(Boolean).slice(0, 2);
      if (!parts.length) continue;
      const upsert = (name: string, parentId?: string) =>
        this.prisma.inventoryCategory.upsert({ where: { companyId_name: { companyId, name } }, update: {}, create: { companyId, name, ...(parentId ? { parentId } : {}) } });
      const parent = parts.length === 2 ? await upsert(parts[0]) : null;
      const leaf = parts[parts.length - 1];
      let cat = await upsert(leaf, parent && !parent.parentId ? parent.id : undefined);
      // الفرعية الموجودة سلفًا بلا أب تُربط بالأب المذكور إن كانت بلا أبناء
      if (parent && !parent.parentId && !cat.parentId && cat.id !== parent.id && !(await this.prisma.inventoryCategory.count({ where: { parentId: cat.id } }))) {
        cat = await this.prisma.inventoryCategory.update({ where: { id: cat.id }, data: { parentId: parent.id } });
      }
      await this.prisma.inventoryItem.update({ where: { id: it.id }, data: { categoryId: cat.id, group: cat.name } });
    }
  }

  /** مجموعة أب صالحة: من الشركة، رئيسية (مستويان فقط)، وليست المجموعة نفسها، والمجموعة ليس لها فروع */
  private async checkParent(companyId: string, parentId: string | null | undefined, selfId?: string) {
    if (!parentId) return;
    if (parentId === selfId) throw new BadRequestException('المجموعة لا تكون أبًا لنفسها');
    const p = await this.prisma.inventoryCategory.findFirst({ where: { id: parentId, companyId } });
    if (!p) throw new BadRequestException('المجموعة الرئيسية غير موجودة');
    if (p.parentId) throw new BadRequestException('المستويات مستويان فقط: اختر مجموعة رئيسية');
    if (selfId && (await this.prisma.inventoryCategory.count({ where: { parentId: selfId } }))) {
      throw new BadRequestException('هذه المجموعة لها مجموعات فرعية فلا تُنقل تحت مجموعة أخرى');
    }
  }

  @RequirePermission('inventory.items', 'inventory.purchases', 'inventory.stock', 'inventory.production', 'recipes.manage', 'inventory.reports')
  @Get('categories')
  async categories(@CurrentAdmin() a: AdminContext) {
    await this.migrateGroups(a.companyId);
    const list = await this.prisma.inventoryCategory.findMany({
      where: { companyId: a.companyId },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { items: true } } },
    });
    const byId = new Map(list.map((c) => [c.id, c]));
    const rows = list.map(({ _count, ...c }) => {
      const parent = c.parentId ? byId.get(c.parentId) : undefined;
      return { ...c, itemCount: _count.items, level: parent ? 1 : 0, path: parent ? `${parent.name} › ${c.name}` : c.name };
    });
    // الشجرة: كل رئيسية يتبعها فروعها
    const tops = rows.filter((r) => !r.parentId || !byId.has(r.parentId));
    return tops.flatMap((t) => [t, ...rows.filter((r) => r.parentId === t.id)]);
  }

  @Post('categories')
  async createCategory(@CurrentAdmin() a: AdminContext, @Body() dto: CategoryDto) {
    await this.checkParent(a.companyId, dto.parentId);
    return this.prisma.inventoryCategory.create({
      data: { companyId: a.companyId, name: dto.name.trim(), sortOrder: dto.sortOrder ?? 0, isActive: dto.isActive ?? true, parentId: dto.parentId ?? null },
    }).catch(() => { throw new BadRequestException('يوجد تصنيف بنفس الاسم'); });
  }

  @Put('categories/:id')
  async updateCategory(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CategoryDto) {
    const c = await this.prisma.inventoryCategory.findFirst({ where: { id, companyId: a.companyId } });
    if (!c) throw new NotFoundException();
    const name = dto.name.trim();
    if (dto.parentId !== undefined) await this.checkParent(a.companyId, dto.parentId, id);
    const [updated] = await this.prisma.$transaction([
      this.prisma.inventoryCategory.update({
        where: { id },
        data: { name, sortOrder: dto.sortOrder ?? c.sortOrder, isActive: dto.isActive ?? c.isActive, ...(dto.parentId !== undefined ? { parentId: dto.parentId } : {}) },
      }),
      this.prisma.inventoryItem.updateMany({ where: { categoryId: id }, data: { group: name } }),
    ]).catch(() => { throw new BadRequestException('يوجد تصنيف بنفس الاسم'); });
    return updated;
  }

  @Delete('categories/:id')
  async deleteCategory(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    const c = await this.prisma.inventoryCategory.findFirst({ where: { id, companyId: a.companyId } });
    if (!c) throw new NotFoundException();
    await this.prisma.$transaction([
      this.prisma.inventoryItem.updateMany({ where: { categoryId: id }, data: { categoryId: null, group: null } }),
      this.prisma.inventoryCategory.delete({ where: { id } }),
    ]);
    return { deleted: true };
  }

  private async categoryFor(companyId: string, categoryId?: string | null) {
    if (!categoryId) return null;
    const c = await this.prisma.inventoryCategory.findFirst({ where: { id: categoryId, companyId } });
    if (!c) throw new BadRequestException('التصنيف غير موجود');
    return c;
  }

  // ───────────── الأصناف ─────────────

  @RequirePermission('inventory.items', 'inventory.purchases', 'inventory.stock', 'recipes.manage', 'inventory.reports')
  @Get('items')
  async items(@CurrentAdmin() a: AdminContext) {
    await this.migrateGroups(a.companyId);
    const items = await this.prisma.inventoryItem.findMany({
      where: { companyId: a.companyId },
      orderBy: [{ group: 'asc' }, { name: 'asc' }],
      include: { levels: true, productionOutputs: { include: { lines: true } }, category: { select: { id: true, name: true } } },
    });
    return items.map(({ levels: all, productionOutputs, category, ...i }) => {
      // أرصدة فروع نطاق المستخدم فقط
      const levels = a.branchIds ? all.filter((l) => a.branchIds!.includes(l.branchId)) : all;
      const qty = levels.reduce((s, l) => s.add(l.quantity), Fx.ZERO);
      const value = levels.reduce((s, l) => s.add(l.value), Fx.ZERO);
      return {
        ...i,
        category: category?.name ?? null,
        purchaseFactor: i.purchaseFactor.toString(),
        reorderLevel: i.reorderLevel?.toString() ?? null,
        totalQty: qty.toFixed(4),
        totalValue: value.round(),
        avgCost: (qty.isPos() ? value.div(qty) : levels.reduce((m, l) => m.max(Fx.of(l.lastCost)), Fx.ZERO)).toFixed(6),
        levels: levels.map((l) => ({ branchId: l.branchId, quantity: l.quantity.toString(), value: Fx.of(l.value).round() })),
        productionRecipe: productionOutputs[0]
          ? { outputQty: productionOutputs[0].outputQty.toString(), lines: productionOutputs[0].lines.map((x) => ({ itemId: x.itemId, quantity: x.quantity.toString() })) }
          : null,
      };
    });
  }

  @Post('items')
  async createItem(@CurrentAdmin() a: AdminContext, @Body() dto: ItemDto) {
    const cat = await this.categoryFor(a.companyId, dto.categoryId);
    const prefix = ITEM_PREFIX[dto.type];
    const sku = dto.sku?.trim() ? checkCode(dto.sku, prefix) : await nextCode(this.prisma, a.companyId, prefix, (c) => this.itemSkuTaken(a.companyId, c));
    if (await this.itemSkuTaken(a.companyId, sku)) throw new BadRequestException(`الكود ${sku} مستخدم من قبل`);
    return this.prisma.inventoryItem.create({ data: { ...this.itemData(dto, a.companyId), sku, categoryId: cat?.id ?? null, group: cat?.name ?? null } });
  }

  private async itemSkuTaken(companyId: string, sku: string) {
    return (await this.prisma.inventoryItem.count({ where: { companyId, sku } })) > 0;
  }

  @Put('items/:id')
  async updateItem(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ItemDto) {
    const item = await this.prisma.inventoryItem.findFirst({ where: { id, companyId: a.companyId } });
    if (!item) throw new NotFoundException();
    // تغيير الوحدة الأساسية بعد وجود حركات يفسد الكميات التاريخية
    if (item.baseUnit !== dto.baseUnit && (await this.prisma.stockMovement.count({ where: { itemId: id } }))) {
      throw new BadRequestException('لا يمكن تغيير الوحدة الأساسية لصنف له حركات');
    }
    keepCode(item.sku, dto.sku);
    // النوع يحدد بادئة الكود: تغييره مسموح فقط لصنف بلا حركات، ويأخذ كودًا جديدًا
    let sku = item.sku;
    const prefix = ITEM_PREFIX[dto.type];
    if (item.type !== dto.type || !sku) {
      if (sku && (await this.prisma.stockMovement.count({ where: { itemId: id } }))) {
        throw new BadRequestException('لا يمكن تغيير نوع صنف له حركات؛ أوقفه وأنشئ صنفًا جديدًا بالنوع الصحيح');
      }
      if (!sku || !sku.startsWith(`${prefix}-`)) sku = await nextCode(this.prisma, a.companyId, prefix, (c) => this.itemSkuTaken(a.companyId, c));
    }
    const cat = await this.categoryFor(a.companyId, dto.categoryId);
    const { companyId: _c, ...data } = this.itemData(dto, a.companyId, item.isActive);
    return this.prisma.inventoryItem.update({ where: { id }, data: { ...data, sku, categoryId: cat?.id ?? null, group: cat?.name ?? null } });
  }

  private itemData(dto: ItemDto, companyId: string, wasActive?: boolean) {
    // MinLength(1) يقبل المسافات ثم يُقصّ فيُحفظ اسم/وحدة فارغة
    if (!dto.name.trim()) throw new BadRequestException('اسم الصنف مطلوب');
    if (!dto.baseUnit.trim()) throw new BadRequestException('الوحدة الأساسية مطلوبة');
    if (dto.purchaseUnit && !Fx.of(dto.purchaseFactor ?? 0).isPos()) {
      throw new BadRequestException('أدخل كم وحدة أساسية في وحدة الشراء');
    }
    if (dto.storageUnit && !Fx.of(dto.storageFactor ?? 0).isPos()) {
      throw new BadRequestException('أدخل كم وحدة أساسية في وحدة التخزين');
    }
    return {
      companyId,
      name: dto.name.trim(), nameEn: dto.nameEn, type: dto.type, group: dto.group,
      baseUnit: dto.baseUnit.trim(), purchaseUnit: dto.purchaseUnit || null,
      purchaseFactor: dto.purchaseUnit ? Fx.of(dto.purchaseFactor!).toFixed(4) : '1',
      storageUnit: dto.storageUnit?.trim() || null,
      storageFactor: dto.storageUnit ? Fx.of(dto.storageFactor!).toFixed(4) : '1',
      sapCode: dto.sapCode?.trim() || null,
      ...(dto.unitWeightKg !== undefined ? { unitWeightKg: dto.unitWeightKg && Fx.of(dto.unitWeightKg).isPos() ? Fx.of(dto.unitWeightKg).toFixed(4) : null } : {}),
      supplyMode: dto.supplyMode,
      franchisePolicy: dto.franchisePolicy,
      ...(dto.shelfLifeDays !== undefined ? { shelfLifeDays: dto.shelfLifeDays || null } : {}),
      reorderLevel: dto.reorderLevel ? Fx.of(dto.reorderLevel).toFixed(4) : null,
      // التعديل بلا isActive يُبقي الحالة (لا يعيد تفعيل صنف موقوف)
      isActive: dto.isActive ?? wasActive ?? true,
    };
  }

  @Put('items/:id/production-recipe')
  productionRecipe(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ProductionRecipeDto) {
    return this.stock.setProductionRecipe(a.companyId, id, dto.outputQty, dto.lines);
  }

  // ───────────── وصفات المنيو ─────────────

  @RequirePermission('recipes.manage')
  @Get('recipes')
  async recipes(@CurrentAdmin() a: AdminContext) {
    const products = await this.prisma.product.findMany({
      // المنتج ذو المقاسات لا يُباع بنفسه (الوصفة لكل مقاس)، والجاهز RD وصفته صنفه نفسه تلقائيًا
      where: { companyId: a.companyId, isActive: true, kind: 'FG', sizes: { none: {} } },
      select: { id: true },
      orderBy: { name: 'asc' },
    });
    return Promise.all(products.map((p) => this.stock.recipeWithCost(a.companyId, p.id)));
  }

  @RequirePermission('recipes.manage')
  @Put('recipes/:productId')
  async setRecipe(@CurrentAdmin() a: AdminContext, @Param('productId', ParseUUIDPipe) productId: string, @Body() dto: RecipeDto) {
    const p = await this.prisma.product.findFirst({ where: { id: productId, companyId: a.companyId }, select: { kind: true } });
    if (p?.kind === 'RD') throw new BadRequestException('المنتج الجاهز (RD) يُخصم صنف مخزونه تلقائيًا؛ غيّره من صفحة المنتجات');
    return this.stock.setRecipe(a.companyId, productId, dto.lines);
  }

  /** وصفات الإضافات: ما يُخصم من المخزون عند اختيار الإضافة مع المنتج */
  @RequirePermission('recipes.manage')
  @Get('modifier-recipes')
  modifierRecipes(@CurrentAdmin() a: AdminContext) {
    return this.stock.modifierRecipes(a.companyId);
  }

  @RequirePermission('recipes.manage')
  @Put('modifier-recipes/:modifierId')
  setModifierRecipe(@CurrentAdmin() a: AdminContext, @Param('modifierId', ParseUUIDPipe) modifierId: string, @Body() dto: ModifierRecipeDto) {
    return this.stock.setModifierRecipe(a.companyId, modifierId, dto.lines);
  }

  // ───────────── الموردون ─────────────

  @RequirePermission('inventory.suppliers', 'inventory.purchases', 'inventory.payments')
  @Get('suppliers')
  async suppliers(@CurrentAdmin() a: AdminContext) {
    const list = await this.prisma.supplier.findMany({ where: { companyId: a.companyId }, orderBy: { name: 'asc' } });
    const balances = await this.prisma.journalLine.groupBy({
      by: ['supplierId'],
      where: { account: '2100', entry: { companyId: a.companyId }, supplierId: { not: null } },
      _sum: { debit: true, credit: true },
    });
    // المراجعة: رصيد المورد على مستوى المنشأة كلها — لا يُعرض لمستخدم محصور في فروع
    return list.map((s) => {
      const b = balances.find((x) => x.supplierId === s.id);
      if (a.branchIds) return { ...s, balance: null };
      return { ...s, balance: b ? Fx.of(b._sum.credit ?? 0).sub(b._sum.debit ?? 0).round() : 0 };
    });
  }

  /** كل روابط (مورد ← صنف) في الشركة: تُستعمل لتصفية أصناف فاتورة الشراء بحسب المورد */
  @RequirePermission('inventory.suppliers', 'inventory.purchases')
  @Get('supplier-items')
  supplierItems(@CurrentAdmin() a: AdminContext) {
    return this.prisma.supplierItem.findMany({
      where: { supplier: { companyId: a.companyId } },
      select: { supplierId: true, itemId: true, supplierSku: true, isPreferred: true },
    });
  }

  /** يستبدل مجموعة الأصناف التي يوردها المورد بالقائمة المرسلة */
  @RequirePermission('inventory.suppliers')
  @Put('suppliers/:id/items')
  async setSupplierItems(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SupplierItemsDto) {
    const supplier = await this.prisma.supplier.findFirst({ where: { id, companyId: a.companyId }, select: { id: true } });
    if (!supplier) throw new NotFoundException();
    const ids = [...new Set(dto.items.map((i) => i.itemId))];
    if (ids.length) {
      const found = await this.prisma.inventoryItem.count({ where: { id: { in: ids }, companyId: a.companyId } });
      if (found !== ids.length) throw new BadRequestException('صنف غير موجود');
    }
    const seen = new Set<string>();
    const data = dto.items.filter((i) => !seen.has(i.itemId) && seen.add(i.itemId)).map((i) => ({
      supplierId: id, itemId: i.itemId, supplierSku: i.supplierSku?.trim() || null, isPreferred: !!i.isPreferred,
    }));
    await this.prisma.$transaction([
      this.prisma.supplierItem.deleteMany({ where: { supplierId: id } }),
      this.prisma.supplierItem.createMany({ data }),
    ]);
    return { count: data.length };
  }

  @RequirePermission('inventory.suppliers')
  @Post('suppliers')
  createSupplier(@CurrentAdmin() a: AdminContext, @Body() dto: SupplierDto) {
    return this.prisma.supplier.create({ data: { ...dto, name: this.supplierName(dto), companyId: a.companyId } });
  }

  /** الاسم بعد القص؛ المسافات وحدها ليست اسمًا */
  private supplierName(dto: SupplierDto) {
    const name = dto.name.trim();
    if (!name) throw new BadRequestException('اسم المورد مطلوب');
    return name;
  }

  @RequirePermission('inventory.suppliers')
  @Put('suppliers/:id')
  async updateSupplier(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SupplierDto) {
    const s = await this.prisma.supplier.findFirst({ where: { id, companyId: a.companyId } });
    if (!s) throw new NotFoundException();
    return this.prisma.supplier.update({ where: { id }, data: { ...dto, name: this.supplierName(dto) } });
  }

  @RequirePermission('inventory.suppliers', 'inventory.payments')
  @Get('suppliers/:id/statement')
  statement(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    // كشف حساب المورد يشمل فواتير كل الفروع: للإدارة المركزية
    if (a.branchIds) throw new ForbiddenException('كشف حساب المورد للإدارة المركزية');
    return this.purchases.statement(a.companyId, id);
  }

  @RequirePermission('inventory.payments')
  @Post('supplier-payments')
  pay(@CurrentAdmin() a: AdminContext, @Body() dto: PaymentDto) {
    return this.purchases.addPayment(a.companyId, a.userId, dto);
  }

  // ───────────── فواتير المشتريات ─────────────

  @RequirePermission('inventory.purchases', 'inventory.post')
  @Get('purchase-invoices')
  invoices(@CurrentAdmin() a: AdminContext, @Query('status') status?: string, @Query('supplierId') supplierId?: string, @Query() w: WinQuery = {}) {
    const b = branchesOf(a.branchIds, w.branchId);
    const d = dateRange(w);
    return this.prisma.purchaseInvoice.findMany({
      where: {
        companyId: a.companyId,
        ...(status ? { status: status as 'DRAFT' | 'POSTED' } : {}),
        ...(supplierId ? { supplierId } : {}),
        ...(b ? { branchId: { in: b } } : {}),
        ...(d ? { date: d } : {}),
        ...sinceOn(a.since),
      },
      orderBy: [{ date: 'desc' }, { number: 'desc' }],
      ...pageOf(w),
      include: { supplier: { select: { name: true } }, _count: { select: { lines: true, returns: true } } },
    });
  }

  @RequirePermission('inventory.purchases', 'inventory.post')
  @Get('purchase-invoices/:id')
  async invoice(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    const inv = await this.prisma.purchaseInvoice.findFirst({
      where: { id, companyId: a.companyId },
      include: { lines: true, supplier: true, returns: { select: { id: true, number: true, status: true, total: true, date: true } } },
    });
    if (!inv) throw new NotFoundException();
    assertSince(a.since, inv.branchId, inv.date);
    return inv;
  }

  @RequirePermission('inventory.purchases')
  @Post('purchase-invoices')
  createInvoice(@CurrentAdmin() a: AdminContext, @Body() dto: InvoiceDto) {
    return this.purchases.createInvoice(a.companyId, a.userId, dto);
  }

  @RequirePermission('inventory.purchases')
  @Put('purchase-invoices/:id')
  updateInvoice(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: InvoiceDto) {
    return this.purchases.updateInvoice(a.companyId, id, dto);
  }

  @RequirePermission('inventory.purchases')
  @Delete('purchase-invoices/:id')
  deleteInvoice(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.purchases.deleteDraft(a.companyId, id);
  }

  @RequirePermission('inventory.post')
  @Post('purchase-invoices/:id/post')
  postInvoice(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.purchases.postInvoice(a.companyId, a.userId, id);
  }

  @RequirePermission('inventory.purchases')
  @Get('purchase-invoices/:id/returnable')
  returnable(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.purchases.returnable(a.companyId, id);
  }

  @RequirePermission('inventory.purchases')
  @Post('purchase-invoices/:id/returns')
  createReturn(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReturnDto) {
    return this.purchases.createReturn(a.companyId, a.userId, id, dto);
  }

  // ───────────── مرتجعات المشتريات ─────────────

  @RequirePermission('inventory.purchases', 'inventory.post')
  @Get('purchase-returns')
  returns(@CurrentAdmin() a: AdminContext, @Query() w: WinQuery = {}) {
    const b = branchesOf(a.branchIds, w.branchId);
    const d = dateRange(w);
    return this.prisma.purchaseReturn.findMany({
      where: { companyId: a.companyId, ...(b ? { branchId: { in: b } } : {}), ...(d ? { date: d } : {}), ...sinceOn(a.since) },
      orderBy: [{ date: 'desc' }, { number: 'desc' }],
      ...pageOf(w),
      include: { supplier: { select: { name: true } }, invoice: { select: { number: true } }, lines: true },
    });
  }

  @RequirePermission('inventory.post')
  @Post('purchase-returns/:id/post')
  postReturn(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.purchases.postReturn(a.companyId, a.userId, id);
  }

  @RequirePermission('inventory.purchases')
  @Delete('purchase-returns/:id')
  deleteReturn(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.purchases.deleteReturnDraft(a.companyId, id);
  }

  // ───────────── مستندات المخزون (تصنيع، تحويل، جرد، هالك، افتتاحي) ─────────────

  @RequirePermission('inventory.stock', 'inventory.post')
  @Get('documents')
  docs(@CurrentAdmin() a: AdminContext, @Query('type') type?: string, @Query() w: WinQuery = {}) {
    if (type && !(type in StockDocType)) throw new BadRequestException('نوع غير صحيح');
    const branches = branchesOf(a.branchIds, w.branchId);
    const range = dateRange(w);
    return this.prisma.stockDocument.findMany({
      where: {
        companyId: a.companyId, ...(type ? { type: type as StockDocType } : {}),
        ...(branches ? { OR: [{ branchId: { in: branches } }, { toBranchId: { in: branches } }] } : {}),
        ...(range ? { date: range } : {}),
        ...sinceOnDocs(a.since),
      },
      orderBy: [{ date: 'desc' }, { number: 'desc' }],
      ...pageOf(w),
      include: { lines: true },
    });
  }

  @RequirePermission('inventory.stock')
  @Post('documents')
  createDoc(@CurrentAdmin() a: AdminContext, @Body() dto: StockDocDto) {
    return this.stock.createDoc(a.companyId, a.userId, dto);
  }

  @RequirePermission('inventory.post')
  @Post('documents/:id/post')
  async postDoc(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.ownDoc(a, id);
    return this.stock.postDoc(a.companyId, a.userId, id);
  }

  @RequirePermission('inventory.stock')
  @Delete('documents/:id')
  async deleteDoc(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.ownDoc(a, id);
    return this.stock.deleteDocDraft(a.companyId, id);
  }

  /** المراجعة: الفرع المستلم يرى التحويل، لكن ترحيله أو حذفه للفرع المرسِل (صاحب المستند) */
  private async ownDoc(a: AdminContext, id: string) {
    if (!a.branchIds) return;
    const d = await this.prisma.stockDocument.findFirst({ where: { id, companyId: a.companyId }, select: { branchId: true } });
    if (d && !a.branchIds.includes(d.branchId)) throw new ForbiddenException('هذا المستند يتبع فرعًا آخر — يرحّله الفرع المرسِل');
  }

  // ───────────── التصنيع ─────────────

  @RequirePermission('inventory.production', 'inventory.reports')
  @Get('production/orders')
  productionOrders(@CurrentAdmin() a: AdminContext, @Query('status') status?: string, @Query('branchId') branchId?: string, @Query('from') from?: string, @Query('to') to?: string, @Query() w: WinQuery = {}) {
    dateRange(w);
    return this.production.list(a.companyId, { status, branchId: oneBranch(a, branchId), from, to, since: a.since, ...pageOf(w) });
  }

  @RequirePermission('inventory.production')
  @Post('production/orders')
  createProductionOrder(@CurrentAdmin() a: AdminContext, @Body() dto: ProductionOrderDto) {
    return this.production.create(a.companyId, a.userId, dto);
  }

  @RequirePermission('inventory.production')
  @Get('production/orders/:id/availability')
  productionAvailability(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.production.availability(a.companyId, id);
  }

  @RequirePermission('inventory.production')
  @Post('production/orders/:id/sub-order/:itemId')
  productionSubOrder(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string) {
    return this.production.createSubOrder(a.companyId, a.userId, id, itemId);
  }

  @RequirePermission('inventory.production')
  @Post('production/orders/:id/complete')
  completeProduction(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CompleteDto) {
    return this.production.complete(a.companyId, a.userId, id, dto);
  }

  @RequirePermission('inventory.production')
  @Delete('production/orders/:id')
  deleteProductionOrder(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.stock.deleteDocDraft(a.companyId, id);
  }

  @RequirePermission('inventory.production', 'inventory.reports')
  @Get('reports/production')
  productionReport(@CurrentAdmin() a: AdminContext, @Query('from') from: string, @Query('to') to: string, @Query('branchId') branchId?: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from ?? '') || !/^\d{4}-\d{2}-\d{2}$/.test(to ?? '')) throw new BadRequestException('حدد الفترة YYYY-MM-DD');
    return this.production.report(a.companyId, from, to, oneBranch(a, branchId));
  }

  // ───────────── التقارير ─────────────

  // ───── تقارير تحليلية: حركة الخامات، فروقات الجرد، تحت الحد، الهدر، الراكد ─────
  private async period(companyId: string, from?: string, to?: string) {
    // «اليوم» = يوم العمل الحالي بتوقيت المنشأة لا تاريخ UTC
    const co = await this.prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { dayCutoffMinutes: true } });
    const today = ymd(businessDateOf(new Date(), co.dayCutoffMinutes));
    const f = from || `${today.slice(0, 8)}01`;
    const t = to || today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || !/^\d{4}-\d{2}-\d{2}$/.test(t)) throw new BadRequestException('صيغة التاريخ YYYY-MM-DD');
    if (f > t) throw new BadRequestException('تاريخ البداية بعد النهاية');
    if (+new Date(t) - +new Date(f) > 400 * 86400_000) throw new BadRequestException('المدة أطول من 400 يوم');
    return { f, t };
  }
  /** فرع اشترته شركة الامتياز: الحركات من تاريخ الشراء فقط */
  private fromSince(a: AdminContext, branchId: string, from?: string) {
    const s = a.since?.[branchId];
    return s && (!from || from < s) ? s : from;
  }
  /** الفروع المسموحة: الفرع المختار أو كل فروع المستخدم (undefined = كل الشركة) */
  private scoped(a: AdminContext, branchId?: string) {
    if (branchId) {
      if (a.branchIds && !a.branchIds.includes(branchId)) throw new ForbiddenException('الفرع خارج نطاقك');
      return [branchId];
    }
    return a.branchIds ?? undefined;
  }

  @Get('reports/movement-summary')
  @RequirePermission('inventory.reports')
  async movementSummary(@CurrentAdmin() a: AdminContext, @Query('from') from?: string, @Query('to') to?: string, @Query('branchId') branchId?: string) {
    const { f, t } = await this.period(a.companyId, from, to);
    return this.stockReports.movementSummary(a.companyId, f, t, this.scoped(a, branchId), a.since);
  }

  @Get('reports/count-variance')
  @RequirePermission('inventory.reports')
  async countVariance(@CurrentAdmin() a: AdminContext, @Query('from') from?: string, @Query('to') to?: string, @Query('branchId') branchId?: string) {
    const { f, t } = await this.period(a.companyId, from, to);
    return this.stockReports.countVariance(a.companyId, f, t, this.scoped(a, branchId), a.since);
  }

  @Get('reports/below-reorder')
  @RequirePermission('inventory.reports')
  belowReorder(@CurrentAdmin() a: AdminContext, @Query('branchId') branchId?: string) {
    return this.stockReports.belowReorder(a.companyId, this.scoped(a, branchId));
  }

  @Get('reports/waste')
  @RequirePermission('inventory.reports')
  async wasteReport(@CurrentAdmin() a: AdminContext, @Query('from') from?: string, @Query('to') to?: string, @Query('branchId') branchId?: string) {
    const { f, t } = await this.period(a.companyId, from, to);
    return this.stockReports.waste(a.companyId, f, t, this.scoped(a, branchId), a.since);
  }

  @Get('reports/unused')
  @RequirePermission('inventory.reports')
  unusedReport(@CurrentAdmin() a: AdminContext, @Query('days') days = '30', @Query('branchId') branchId?: string) {
    const d = Math.min(365, Math.max(1, parseInt(days) || 30));
    return this.stockReports.unused(a.companyId, d, this.scoped(a, branchId));
  }

  @Get('reports/valuation')
  @RequirePermission('inventory.reports')
  valuation(@CurrentAdmin() a: AdminContext, @Query('branchId') branchId?: string) {
    return this.stock.valuation(a.companyId, oneBranch(a, branchId));
  }

  @Get('reports/item-card')
  @RequirePermission('inventory.reports')
  itemCard(
    @CurrentAdmin() a: AdminContext,
    @Query('itemId', ParseUUIDPipe) itemId: string,
    @Query('branchId', ParseUUIDPipe) branchId: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.stock.itemCard(a.companyId, itemId, branchId, this.fromSince(a, branchId, from), to);
  }

  @Get('reports/trial-balance')
  @RequirePermission('inventory.reports')
  trialBalance(@CurrentAdmin() a: AdminContext, @Query('from') from?: string, @Query('to') to?: string, @Query('branchId') branchId?: string) {
    const b = oneBranch(a, branchId);
    return this.stock.trialBalance(a.companyId, b ? this.fromSince(a, b, from) : from, to, b);
  }

  @Get('reports/journal')
  @RequirePermission('inventory.reports')
  journal(@CurrentAdmin() a: AdminContext, @Query('page') page = '1') {
    if (a.branchIds) throw new ForbiddenException('دفتر القيود على مستوى المنشأة للإدارة المركزية');
    return this.stock.journalList(a.companyId, Math.max(1, parseInt(page) || 1));
  }

  /**
   * تصدير دفتر اليومية CSV لفترة (للمحاسب أو للاستيراد في برنامج المحاسبة): سطر لكل بند، وكل قيد كامل ومتوازن.
   * الإدارة المركزية فقط، والفترة إلزامية وحدّها سنة. التصدير يُسجَّل في سجل التدقيق.
   */
  @Get('reports/journal/export')
  @RequirePermission('inventory.reports')
  async exportJournal(
    @CurrentAdmin() a: AdminContext,
    @Res() res: Response,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('branchId') branchId?: string,
  ) {
    if (a.branchIds) throw new ForbiddenException('دفتر القيود على مستوى المنشأة للإدارة المركزية');
    if (!from || !to) throw new BadRequestException('حدّد الفترة: من وإلى');
    const win = dateRange({ from, to }); // يرفض التاريخ غير الصحيح
    if (from > to) throw new BadRequestException('تاريخ البداية بعد النهاية');
    if (new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime() > 366 * 86400_000) throw new BadRequestException('الفترة أطول من سنة: قسّمها على فترات');
    if (branchId !== undefined) {
      if (!isUUID(branchId)) throw new BadRequestException('معرّف الفرع غير صحيح');
      if (!(await this.prisma.branch.findFirst({ where: { id: branchId, companyId: a.companyId }, select: { id: true } }))) throw new NotFoundException('الفرع غير موجود');
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="journal-${from}_${to}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    try {
      const r = await writeJournalCsv(
        this.prisma,
        (chunk) => new Promise<void>((ok, fail) => (res.write(chunk, 'utf8', (e) => (e ? fail(e) : ok())))),
        { companyId: a.companyId, from: win!.gte!, to: win!.lte!, branchId },
      );
      res.end();
      await this.audit.record({
        companyId: a.companyId, userId: a.userId, action: 'journal.export', label: 'تصدير دفتر اليومية (CSV)',
        entity: 'journal', meta: { from, to, branchId: branchId ?? null, entries: r.entries, lines: r.lines },
      });
    } catch (e) {
      // ملف مقطوع لا يُسلَّم على أنه كامل: نقطع الاتصال بدل إنهائه بسلام
      res.destroy(e as Error);
    }
  }
}
