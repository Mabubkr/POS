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
import { promises as fs } from 'fs';
import { join } from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { BranchPriceDto, CategoryDto, ModifierGroupDto, ProductDto } from './menu.dto';

export const UPLOAD_DIR = join(process.cwd(), 'uploads');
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
  createCategory(@CurrentAdmin() a: AdminContext, @Body() dto: CategoryDto) {
    return this.prisma.category.create({ data: { ...dto, companyId: a.companyId } });
  }

  @RequirePermission('menu.categories')
  @Put('categories/:id')
  async updateCategory(
    @CurrentAdmin() a: AdminContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CategoryDto,
  ) {
    await this.ownCategory(a, id);
    return this.prisma.category.update({ where: { id }, data: dto });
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
    const { modifierGroupIds, ...data } = dto;
    return this.prisma.product.create({
      data: {
        ...data,
        sku: data.sku || null,
        companyId: a.companyId,
        modifierGroups: { create: (modifierGroupIds ?? []).map((groupId, i) => ({ groupId, sortOrder: i })) },
      },
    });
  }

  @Put('products/:id')
  async updateProduct(
    @CurrentAdmin() a: AdminContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ProductDto,
  ) {
    await this.ownProduct(a, id);
    await this.ownCategory(a, dto.categoryId);
    await this.ownGroups(a, dto.modifierGroupIds);
    const { modifierGroupIds, ...data } = dto;
    return this.prisma.$transaction(async (tx) => {
      if (modifierGroupIds) {
        await tx.productModifierGroup.deleteMany({ where: { productId: id } });
        await tx.productModifierGroup.createMany({
          data: modifierGroupIds.map((groupId, i) => ({ productId: id, groupId, sortOrder: i })),
        });
      }
      return tx.product.update({ where: { id }, data: { ...data, sku: data.sku || null } });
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

    const dir = join(UPLOAD_DIR, 'products');
    await fs.mkdir(dir, { recursive: true });
    const name = `${id}-${randomUUID().slice(0, 8)}.${ext}`;
    await fs.writeFile(join(dir, name), file.buffer);
    await this.removeImageFile(product.imageUrl);
    return this.prisma.product.update({ where: { id }, data: { imageUrl: `/uploads/products/${name}` } });
  }

  @Delete('products/:id/image')
  async deleteImage(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    const product = await this.ownProduct(a, id);
    await this.removeImageFile(product.imageUrl);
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
  createGroup(@CurrentAdmin() a: AdminContext, @Body() dto: ModifierGroupDto) {
    this.checkGroup(dto);
    return this.prisma.modifierGroup.create({
      data: {
        companyId: a.companyId,
        name: dto.name,
        nameEn: dto.nameEn,
        minSelect: dto.minSelect,
        maxSelect: dto.maxSelect,
        modifiers: { create: dto.modifiers.map(({ id: _id, ...m }) => m) },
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
        if (m.id && group.modifiers.some((o) => o.id === m.id)) {
          await tx.modifier.update({ where: { id: m.id }, data });
        } else {
          await tx.modifier.create({ data: { ...data, groupId: id } });
        }
      }
      return tx.modifierGroup.findUnique({ where: { id }, include: { modifiers: true } });
    });
  }

  // ───────────── أدوات ─────────────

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

  private async removeImageFile(url: string | null) {
    if (!url?.startsWith('/uploads/products/')) return;
    await fs.unlink(join(UPLOAD_DIR, 'products', url.split('/').pop()!)).catch(() => undefined);
  }
}
