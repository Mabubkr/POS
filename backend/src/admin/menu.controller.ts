import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { deleteUpload, saveUpload } from '../storage/files';
import { BranchPriceDto, CategoryDto, ModifierGroupDto, ProductDto } from './menu.dto';
import { checkCode, keepCode, nextCode, PRODUCT_PREFIX } from '../org/codes';

const IMAGE_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

interface UploadedImage {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

@Controller('admin/menu')
@UseGuards(AdminAuthGuard)
@RequirePermission('menu.products')
export class MenuAdminController {
  constructor(private readonly prisma: PrismaService) {}

  // ───────────── التصنيفات ─────────────

  @RequirePermission('menu.categories', 'menu.products', 'reports.view')
  @Get('categories')
  categories(@CurrentAdmin() a: AdminContext) {
    return this.prisma.category.findMany({
      where: { companyId: a.companyId },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { products: true } } },
    });
  }

  @RequirePermission('menu.categories')
  @Post('categories')
  async createCategory(@CurrentAdmin() a: AdminContext, @Body() dto: CategoryDto) {
    const taken = async (c: string) => !!(await this.prisma.category.count({ where: { companyId: a.companyId, code: c } }));
    const code = dto.code?.trim() ? checkCode(dto.code, 'CAT') : await nextCode(this.prisma, a.companyId, 'CAT', taken);
    if (dto.code?.trim() && (await taken(code))) throw new BadRequestException(`الكود ${code} مستخدم لفئة أخرى`);
    return this.prisma.category.create({ data: { ...dto, code, companyId: a.companyId } });
  }

  @RequirePermission('menu.categories')
  @Put('categories/:id')
  async updateCategory(
    @CurrentAdmin() a: AdminContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CategoryDto,
  ) {
    const old = await this.ownCategory(a, id);
    keepCode(old.code, dto.code);
    const { code, ...rest } = dto;
    let newCode: string | undefined;
    if (!old.code) {
      const taken = async (c: string) => !!(await this.prisma.category.count({ where: { companyId: a.companyId, code: c, id: { not: id } } }));
      newCode = code?.trim() ? checkCode(code, 'CAT') : await nextCode(this.prisma, a.companyId, 'CAT', taken);
      if (code?.trim() && (await taken(newCode))) throw new BadRequestException(`الكود ${newCode} مستخدم لفئة أخرى`);
    }
    return this.prisma.category.update({ where: { id }, data: { ...rest, ...(newCode ? { code: newCode } : {}) } });
  }

  /** الحذف = إخفاء (isActive=false) حتى لا تنكسر التقارير والطلبات القديمة */
  @RequirePermission('menu.categories')
  @Delete('categories/:id')
  async deleteCategory(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.ownCategory(a, id);
    return this.prisma.category.update({ where: { id }, data: { isActive: false } });
  }

  // ───────────── المنتجات ─────────────

  @RequirePermission('menu.products', 'recipes.manage')
  @Get('products')
  products(@CurrentAdmin() a: AdminContext) {
    return this.prisma.product
      .findMany({
        where: { companyId: a.companyId },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        include: { modifierGroups: true, branchPrices: true },
      })
      .then((list) =>
        list.map(({ modifierGroups, ...p }) => ({ ...p, modifierGroupIds: modifierGroups.map((g) => g.groupId) })),
      );
  }

  @Post('products')
  async createProduct(@CurrentAdmin() a: AdminContext, @Body() dto: ProductDto) {
    await this.ownCategory(a, dto.categoryId);
    await this.ownGroups(a, dto.modifierGroupIds);
    const parent = await this.sizeParent(a, null, dto);
    const kind = parent?.kind ?? dto.kind ?? 'FG';
    await this.checkStockItem(a, kind, dto.stockItemId);
    // الكود: مقاس = كود الأب + رمز المقاس (FG-0101-M)، وإلا تلقائي حسب النوع أو يدوي ببادئته
    const sku = parent
      ? `${parent.sku}-${dto.sizeCode!.toUpperCase()}`
      : dto.sku?.trim()
        ? checkCode(dto.sku, PRODUCT_PREFIX[kind])
        : await nextCode(this.prisma, a.companyId, PRODUCT_PREFIX[kind], (c) => this.skuTaken(a, c));
    if (await this.skuTaken(a, sku)) throw new BadRequestException(`الكود ${sku} مستخدم من قبل`);
    const { modifierGroupIds, ...data } = this.productData(dto, kind, parent);
    return this.prisma.$transaction(async (tx) => {
      const p = await tx.product.create({
        data: {
          ...data,
          sku,
          companyId: a.companyId,
          modifierGroups: { create: (modifierGroupIds ?? []).map((groupId, i) => ({ groupId, sortOrder: i })) },
        },
      });
      await this.syncResaleRecipe(tx, p.id, kind, data.stockItemId ?? null);
      return p;
    });
  }

  @Put('products/:id')
  async updateProduct(
    @CurrentAdmin() a: AdminContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ProductDto,
  ) {
    const existing = await this.ownProduct(a, id);
    await this.ownCategory(a, dto.categoryId);
    await this.ownGroups(a, dto.modifierGroupIds);
    keepCode(existing.sku, dto.sku);
    const parent = await this.sizeParent(a, id, { ...dto, parentId: dto.parentId === undefined ? existing.parentId : dto.parentId });
    const kind = parent?.kind ?? dto.kind ?? existing.kind;
    await this.checkStockItem(a, kind, dto.stockItemId === undefined ? existing.stockItemId : dto.stockItemId);
    const hasSizes = await this.prisma.product.count({ where: { parentId: id } });
    if (hasSizes && dto.parentId) throw new BadRequestException('منتج له مقاسات لا يكون مقاسًا لمنتج آخر');
    if (hasSizes && kind === 'RD') throw new BadRequestException('منتج له مقاسات يبقى مُحضّرًا (FG)');
    // كود قديم فارغ (قبل الأكواد): يُعيَّن الآن
    const sku = existing.sku ?? (parent ? `${parent.sku}-${dto.sizeCode!.toUpperCase()}`
      : dto.sku?.trim() ? checkCode(dto.sku, PRODUCT_PREFIX[kind]) : await nextCode(this.prisma, a.companyId, PRODUCT_PREFIX[kind], (c) => this.skuTaken(a, c)));
    const { modifierGroupIds, ...data } = this.productData(dto, kind, parent);
    return this.prisma.$transaction(async (tx) => {
      if (modifierGroupIds) {
        await tx.productModifierGroup.deleteMany({ where: { productId: id } });
        await tx.productModifierGroup.createMany({
          data: modifierGroupIds.map((groupId, i) => ({ productId: id, groupId, sortOrder: i })),
        });
      }
      const p = await tx.product.update({ where: { id }, data: { ...data, sku } });
      // المقاسات تتبع تصنيف الأب ونوعه دائمًا
      if (hasSizes) {
        await tx.product.updateMany({ where: { parentId: id }, data: { categoryId: p.categoryId, kind: p.kind } });
        // اسم المقاس = اسم الأب + المقاس («لاتيه وسط») فيبقى متسقًا بعد إعادة تسمية الأب
        await tx.$executeRaw`UPDATE "Product" SET "name" = ${p.name} || ' ' || "sizeName",
          "nameEn" = CASE WHEN ${p.nameEn}::text IS NULL THEN "nameEn" ELSE ${p.nameEn} || ' ' || "sizeCode" END
          WHERE "parentId" = ${id}::uuid`;
      }
      await this.syncResaleRecipe(tx, id, kind, data.stockItemId ?? null);
      return p;
    });
  }

  @Delete('products/:id')
  async deleteProduct(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.ownProduct(a, id);
    return this.prisma.product.update({ where: { id }, data: { isActive: false } });
  }

  /** رفع صورة المنتج (JPG/PNG/WEBP حتى 2 ميجابايت) — الحقل: file */
  @Post('products/:id/image')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 2 * 1024 * 1024 } }))
  async uploadImage(
    @CurrentAdmin() a: AdminContext,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: UploadedImage | undefined,
  ) {
    const product = await this.ownProduct(a, id);
    if (!file) throw new BadRequestException('لم يُرسل ملف');
    const ext = IMAGE_TYPES[file.mimetype];
    if (!ext) throw new BadRequestException('الصيغ المسموحة: JPG, PNG, WEBP');

    const url = `/uploads/products/${id}-${randomUUID().slice(0, 8)}.${ext}`;
    await saveUpload(this.prisma, url, file.mimetype, file.buffer);
    await deleteUpload(this.prisma, product.imageUrl);
    return this.prisma.product.update({ where: { id }, data: { imageUrl: url } });
  }

  @Delete('products/:id/image')
  async deleteImage(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    const product = await this.ownProduct(a, id);
    await deleteUpload(this.prisma, product.imageUrl);
    return this.prisma.product.update({ where: { id }, data: { imageUrl: null } });
  }

  /** سعر خاص أو إيقاف المنتج في فرع معيّن */
  @Put('products/:id/branch-price')
  async setBranchPrice(
    @CurrentAdmin() a: AdminContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: BranchPriceDto,
  ) {
    const product = await this.ownProduct(a, id);
    const branch = await this.prisma.branch.findFirst({ where: { id: dto.branchId, companyId: a.companyId } });
    if (!branch) throw new NotFoundException('الفرع غير موجود');
    const key = { branchId_productId: { branchId: dto.branchId, productId: id } };
    if (dto.price == null && dto.isAvailable !== false) {
      await this.prisma.branchPrice.deleteMany({ where: { branchId: dto.branchId, productId: id } });
      return { removed: true };
    }
    const data = { price: dto.price ?? product.price, isAvailable: dto.isAvailable ?? true };
    return this.prisma.branchPrice.upsert({
      where: key,
      create: { branchId: dto.branchId, productId: id, ...data },
      update: data,
    });
  }

  // ───────────── مجموعات الإضافات ─────────────

  @RequirePermission('menu.modifiers', 'menu.products')
  @Get('modifier-groups')
  groups(@CurrentAdmin() a: AdminContext) {
    return this.prisma.modifierGroup.findMany({
      where: { companyId: a.companyId },
      orderBy: { name: 'asc' },
      include: { modifiers: { orderBy: { name: 'asc' } }, _count: { select: { products: true } } },
    });
  }

  @RequirePermission('menu.modifiers')
  @Post('modifier-groups')
  async createGroup(@CurrentAdmin() a: AdminContext, @Body() dto: ModifierGroupDto) {
    this.checkGroup(dto);
    return this.prisma.modifierGroup.create({
      data: {
        companyId: a.companyId,
        name: dto.name,
        nameEn: dto.nameEn,
        minSelect: dto.minSelect,
        maxSelect: dto.maxSelect,
        modifiers: { create: await this.withModifierCodes(a, dto.modifiers.map(({ id: _id, ...m }) => m)) },
      },
      include: { modifiers: true },
    });
  }

  /** الإضافات المحذوفة من القائمة تُخفى (isActive=false) ولا تُحذف */
  @RequirePermission('menu.modifiers')
  @Put('modifier-groups/:id')
  async updateGroup(
    @CurrentAdmin() a: AdminContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModifierGroupDto,
  ) {
    this.checkGroup(dto);
    const group = await this.prisma.modifierGroup.findFirst({
      where: { id, companyId: a.companyId },
      include: { modifiers: true },
    });
    if (!group) throw new NotFoundException();
    const keep = new Set(dto.modifiers.filter((m) => m.id).map((m) => m.id!));
    return this.prisma.$transaction(async (tx) => {
      await tx.modifierGroup.update({
        where: { id },
        data: { name: dto.name, nameEn: dto.nameEn, minSelect: dto.minSelect, maxSelect: dto.maxSelect },
      });
      for (const old of group.modifiers) {
        if (!keep.has(old.id)) await tx.modifier.update({ where: { id: old.id }, data: { isActive: false } });
      }
      for (const m of dto.modifiers) {
        const data = { name: m.name, nameEn: m.nameEn, price: m.price, isActive: m.isActive ?? true };
        const old = m.id ? group.modifiers.find((o) => o.id === m.id) : undefined;
        if (old) {
          keepCode(old.sku, m.sku);
          const sku = old.sku ?? (await this.withModifierCodes(a, [m]))[0].sku;
          await tx.modifier.update({ where: { id: m.id }, data: { ...data, sku } });
        } else {
          const [withCode] = await this.withModifierCodes(a, [m]);
          await tx.modifier.create({ data: { ...data, sku: withCode.sku, groupId: id } });
        }
      }
      return tx.modifierGroup.findUnique({ where: { id }, include: { modifiers: true } });
    });
  }

  // ───────────── أدوات ─────────────

  private async skuTaken(a: AdminContext, sku: string) {
    return (await this.prisma.product.count({ where: { companyId: a.companyId, sku } })) > 0;
  }

  /** المنتج الأب لمقاس: من نفس المنشأة، ليس هو نفسه مقاسًا، وله كود */
  private async sizeParent(a: AdminContext, selfId: string | null, dto: ProductDto) {
    if (!dto.parentId) return null;
    if (dto.parentId === selfId) throw new BadRequestException('لا يكون المنتج مقاسًا لنفسه');
    const parent = await this.prisma.product.findFirst({ where: { id: dto.parentId, companyId: a.companyId } });
    if (!parent) throw new NotFoundException('المنتج الأب غير موجود');
    if (parent.parentId) throw new BadRequestException('المنتج الأب لا يكون مقاسًا');
    if (!parent.sku) throw new BadRequestException('أعطِ المنتج الأب كودًا أولًا');
    if (parent.kind === 'RD') throw new BadRequestException('المقاسات للمنتجات المُحضّرة (FG)؛ المنتج الجاهز بأحجام مختلفة يُسجَّل منتجات منفصلة');
    if (!dto.sizeName?.trim() || !dto.sizeCode) throw new BadRequestException('اسم المقاس ورمزه مطلوبان (مثل: وسط، M)');
    return parent;
  }

  /** RD: صنف مخزون من نوع «منتج جاهز» يُخصم 1:1 */
  private async checkStockItem(a: AdminContext, kind: string, stockItemId?: string | null) {
    if (kind !== 'RD') return;
    if (!stockItemId) throw new BadRequestException('المنتج الجاهز (RD) يحتاج صنف المخزون الذي يُخصم عند بيعه');
    const item = await this.prisma.inventoryItem.findFirst({ where: { id: stockItemId, companyId: a.companyId } });
    if (!item) throw new BadRequestException('صنف المخزون غير موجود');
  }

  private productData(dto: ProductDto, kind: string, parent: { id: string; categoryId: string; name: string; nameEn: string | null } | null) {
    const { sku: _s, parentId: _p, ...rest } = dto;
    return {
      ...rest,
      ...(parent ? {
        name: `${parent.name} ${dto.sizeName!.trim()}`,
        nameEn: parent.nameEn ? `${parent.nameEn} ${dto.sizeCode!.toUpperCase()}` : dto.nameEn,
      } : {}),
      kind,
      shortName: dto.shortName?.trim() || null,
      sapCode: dto.sapCode?.trim() || null,
      stockItemId: kind === 'RD' ? dto.stockItemId ?? null : null,
      parentId: parent?.id ?? null,
      categoryId: parent?.categoryId ?? dto.categoryId,
      sizeName: parent ? dto.sizeName!.trim() : null,
      sizeCode: parent ? dto.sizeCode!.toUpperCase() : null,
    };
  }

  /** وصفة المنتج الجاهز = صنف المخزون نفسه بكمية 1، فيعمل خصم المخزون والتكلفة كما في أي وصفة */
  private async syncResaleRecipe(tx: Prisma.TransactionClient, productId: string, kind: string, stockItemId: string | null) {
    if (kind !== 'RD' || !stockItemId) return;
    await tx.recipeLine.deleteMany({ where: { productId } });
    await tx.recipeLine.create({ data: { productId, itemId: stockItemId, quantity: '1' } });
  }

  /** كود MD- لكل إضافة بلا كود (أو التحقق من الكود اليدوي) */
  private async withModifierCodes<T extends { sku?: string }>(a: AdminContext, mods: T[]) {
    const taken = async (c: string) => (await this.prisma.modifier.count({ where: { sku: c, group: { companyId: a.companyId } } })) > 0;
    const out: (T & { sku: string })[] = [];
    for (const m of mods) {
      const sku = m.sku?.trim() ? checkCode(m.sku, 'MD') : await nextCode(this.prisma, a.companyId, 'MD', taken);
      out.push({ ...m, sku });
    }
    return out;
  }

  private checkGroup(dto: ModifierGroupDto) {
    if (dto.minSelect > dto.maxSelect) throw new BadRequestException('الحد الأدنى أكبر من الحد الأقصى');
  }

  private async ownCategory(a: AdminContext, id: string) {
    const c = await this.prisma.category.findFirst({ where: { id, companyId: a.companyId } });
    if (!c) throw new NotFoundException('التصنيف غير موجود');
    return c;
  }

  private async ownProduct(a: AdminContext, id: string) {
    const p = await this.prisma.product.findFirst({ where: { id, companyId: a.companyId } });
    if (!p) throw new NotFoundException('المنتج غير موجود');
    return p;
  }

  private async ownGroups(a: AdminContext, ids?: string[]) {
    if (!ids?.length) return;
    const n = await this.prisma.modifierGroup.count({ where: { id: { in: ids }, companyId: a.companyId } });
    if (n !== new Set(ids).size) throw new BadRequestException('مجموعة إضافات غير صحيحة');
  }
}
