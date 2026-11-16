import {
  BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { randomUUID } from 'crypto';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { deleteUpload, saveUpload } from '../storage/files';
import { forgetMenu } from './menu-qr.controller';

/** مسببات الحساسية الشائعة (هيئة الغذاء والدواء) وشارات المنيو */
export const ALLERGENS = ['MILK', 'EGG', 'NUTS', 'PEANUT', 'GLUTEN', 'SOY', 'FISH', 'SHELLFISH', 'SESAME', 'MUSTARD', 'CELERY', 'SULPHITES', 'LUPIN', 'MOLLUSCS'] as const;
export const TAGS = ['NEW', 'POPULAR', 'SIGNATURE', 'SEASONAL', 'VEGAN', 'HEALTHY', 'SPICY'] as const;

const IMAGE_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
interface UploadedImage { buffer: Buffer; mimetype: string; size: number }
const BIG = { limits: { fileSize: 4 * 1024 * 1024 } };

class ThemeDto {
  @IsOptional() @Matches(/^#[0-9a-fA-F]{6}$/, { message: 'اللون بصيغة #RRGGBB' }) color?: string | null;
  @IsOptional() @IsBoolean() dark?: boolean;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}
class BannerDto {
  @IsOptional() @IsString() @MaxLength(80) title?: string;
  @IsOptional() @IsString() @MaxLength(80) titleEn?: string;
  @IsOptional() @IsString() @MaxLength(140) subtitle?: string;
  @IsOptional() @IsString() @MaxLength(140) subtitleEn?: string;
  @IsOptional() @IsIn(['NONE', 'CATEGORY', 'PRODUCT']) linkType?: string;
  @IsOptional() @IsUUID() linkId?: string | null;
  @IsOptional() @IsArray() @ArrayMaxSize(1000) @IsUUID('all', { each: true }) branchIds?: string[];
  @IsOptional() @IsString() startsAt?: string | null;
  @IsOptional() @IsString() endsAt?: string | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class OrderDto { @IsArray() @IsUUID('all', { each: true }) ids!: string[] }
class CategoryMenuDto { @IsBoolean() menuHidden!: boolean }
class ProductMenuDto {
  @IsOptional() @IsArray() @IsIn(ALLERGENS as unknown as string[], { each: true }) allergens?: string[];
  @IsOptional() @IsArray() @IsIn(TAGS as unknown as string[], { each: true }) menuTags?: string[];
  @IsOptional() @IsBoolean() menuHidden?: boolean;
}

const dateOrNull = (v: string | null | undefined) => {
  if (v == null || v === '') return null;
  const d = new Date(v);
  if (Number.isNaN(+d)) throw new BadRequestException('تاريخ غير صحيح');
  return d;
};

/**
 * إخراج المنيو الإلكتروني: الهوية (الغلاف واللون والنمط)، والبانرات، وصور الأقسام،
 * والحساسية والشارات، والإخفاء من المنيو فقط. المنتجات والأسعار نفسها من منيو الكاشير.
 */
@Controller('admin/menu-qr')
@UseGuards(AdminAuthGuard)
@RequirePermission('menu.products')
export class MenuDesignController {
  constructor(private readonly prisma: PrismaService) {}

  private async image(file: UploadedImage | undefined, folder: string, key: string) {
    if (!file) throw new BadRequestException('لم يُرسل ملف');
    const ext = IMAGE_TYPES[file.mimetype];
    if (!ext) throw new BadRequestException('الصيغ المسموحة: JPG, PNG, WEBP');
    const url = `/uploads/${folder}/${key}-${randomUUID().slice(0, 8)}.${ext}`;
    await saveUpload(this.prisma, url, file.mimetype, file.buffer);
    return url;
  }

  @Get('design')
  async design(@CurrentAdmin() a: AdminContext) {
    const [company, banners, categories, products, branches] = await Promise.all([
      this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { name: true, logoUrl: true, menuNote: true, menuCoverUrl: true, menuColor: true, menuDark: true } }),
      this.prisma.menuBanner.findMany({ where: { companyId: a.companyId }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] }),
      this.prisma.category.findMany({
        where: { companyId: a.companyId, isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true, nameEn: true, color: true, menuImageUrl: true, menuHidden: true, _count: { select: { products: { where: { isActive: true, parentId: null } } } } },
      }),
      this.prisma.product.findMany({
        where: { companyId: a.companyId, isActive: true, parentId: null }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true, categoryId: true, imageUrl: true, calories: true, description: true, allergens: true, menuTags: true, menuHidden: true },
      }),
      this.prisma.branch.findMany({ where: { companyId: a.companyId, isActive: true }, select: { id: true, name: true, menuCode: true, menuEnabled: true }, orderBy: { createdAt: 'asc' } }),
    ]);
    return {
      theme: { coverUrl: company.menuCoverUrl, color: company.menuColor, dark: company.menuDark, note: company.menuNote, logoUrl: company.logoUrl, name: company.name },
      banners, categories: categories.map(({ _count, ...c }) => ({ ...c, products: _count.products })), products, branches,
      catalog: { allergens: ALLERGENS, tags: TAGS },
    };
  }

  // ───── الهوية ─────
  @Put('theme')
  async theme(@CurrentAdmin() a: AdminContext, @Body() dto: ThemeDto) {
    await this.prisma.company.update({
      where: { id: a.companyId },
      data: {
        ...(dto.color !== undefined ? { menuColor: dto.color || null } : {}),
        ...(dto.dark !== undefined ? { menuDark: dto.dark } : {}),
        ...(dto.note !== undefined ? { menuNote: dto.note.trim() || null } : {}),
      },
    });
    forgetMenu();
    return { ok: true };
  }

  @Post('cover')
  @UseInterceptors(FileInterceptor('file', BIG))
  async cover(@CurrentAdmin() a: AdminContext, @UploadedFile() file: UploadedImage | undefined) {
    const c = await this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { menuCoverUrl: true } });
    const url = await this.image(file, 'menu', `cover-${a.companyId.slice(0, 8)}`);
    await deleteUpload(this.prisma, c.menuCoverUrl);
    await this.prisma.company.update({ where: { id: a.companyId }, data: { menuCoverUrl: url } });
    forgetMenu();
    return { coverUrl: url };
  }

  @Delete('cover')
  async deleteCover(@CurrentAdmin() a: AdminContext) {
    const c = await this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { menuCoverUrl: true } });
    await deleteUpload(this.prisma, c.menuCoverUrl);
    await this.prisma.company.update({ where: { id: a.companyId }, data: { menuCoverUrl: null } });
    forgetMenu();
    return { coverUrl: null };
  }

  // ───── البانرات ─────
  private async checkLink(a: AdminContext, type: string | undefined, id: string | null | undefined) {
    if (!type || type === 'NONE' || !id) return;
    const ok = type === 'CATEGORY'
      ? await this.prisma.category.count({ where: { id, companyId: a.companyId } })
      : await this.prisma.product.count({ where: { id, companyId: a.companyId } });
    if (!ok) throw new BadRequestException('الرابط غير موجود');
  }
  private async ownBanner(a: AdminContext, id: string) {
    const b = await this.prisma.menuBanner.findFirst({ where: { id, companyId: a.companyId } });
    if (!b) throw new NotFoundException();
    return b;
  }

  /** بانر جديد: صورة (الحقل file) — بقية البيانات تُعدّل بعدها */
  @Post('banners')
  @UseInterceptors(FileInterceptor('file', BIG))
  async addBanner(@CurrentAdmin() a: AdminContext, @UploadedFile() file: UploadedImage | undefined) {
    const id = randomUUID();
    const url = await this.image(file, 'menu', `banner-${id.slice(0, 8)}`);
    const last = await this.prisma.menuBanner.aggregate({ where: { companyId: a.companyId }, _max: { sortOrder: true } });
    const b = await this.prisma.menuBanner.create({ data: { id, companyId: a.companyId, imageUrl: url, sortOrder: (last._max.sortOrder ?? 0) + 1 } });
    forgetMenu();
    return b;
  }

  @Put('banners/order')
  async order(@CurrentAdmin() a: AdminContext, @Body() dto: OrderDto) {
    await this.prisma.$transaction(dto.ids.map((id, i) => this.prisma.menuBanner.updateMany({ where: { id, companyId: a.companyId }, data: { sortOrder: i } })));
    forgetMenu();
    return { ok: true };
  }

  @Put('banners/:id')
  async updateBanner(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: BannerDto) {
    await this.ownBanner(a, id);
    await this.checkLink(a, dto.linkType, dto.linkId);
    const startsAt = dto.startsAt !== undefined ? dateOrNull(dto.startsAt) : undefined;
    const endsAt = dto.endsAt !== undefined ? dateOrNull(dto.endsAt) : undefined;
    if (startsAt && endsAt && +endsAt <= +startsAt) throw new BadRequestException('تاريخ النهاية قبل البداية');
    if (dto.branchIds?.length) {
      const n = await this.prisma.branch.count({ where: { id: { in: dto.branchIds }, companyId: a.companyId } });
      if (n !== dto.branchIds.length) throw new BadRequestException('فرع غير موجود');
    }
    const t = (v: string | undefined) => (v === undefined ? undefined : v.trim() || null);
    const b = await this.prisma.menuBanner.update({
      where: { id },
      data: {
        title: t(dto.title), titleEn: t(dto.titleEn), subtitle: t(dto.subtitle), subtitleEn: t(dto.subtitleEn),
        ...(dto.linkType !== undefined ? { linkType: dto.linkType, linkId: dto.linkType === 'NONE' ? null : dto.linkId ?? null } : {}),
        ...(dto.branchIds !== undefined ? { branchIds: dto.branchIds } : {}),
        ...(startsAt !== undefined ? { startsAt } : {}), ...(endsAt !== undefined ? { endsAt } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    forgetMenu();
    return b;
  }

  @Post('banners/:id/image')
  @UseInterceptors(FileInterceptor('file', BIG))
  async bannerImage(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: UploadedImage | undefined) {
    const old = await this.ownBanner(a, id);
    const url = await this.image(file, 'menu', `banner-${id.slice(0, 8)}`);
    await deleteUpload(this.prisma, old.imageUrl);
    const b = await this.prisma.menuBanner.update({ where: { id }, data: { imageUrl: url } });
    forgetMenu();
    return b;
  }

  @Delete('banners/:id')
  async deleteBanner(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    const b = await this.ownBanner(a, id);
    await deleteUpload(this.prisma, b.imageUrl);
    await this.prisma.menuBanner.delete({ where: { id } });
    forgetMenu();
    return { ok: true };
  }

  // ───── الأقسام ─────
  private async ownCategory(a: AdminContext, id: string) {
    const c = await this.prisma.category.findFirst({ where: { id, companyId: a.companyId } });
    if (!c) throw new NotFoundException();
    return c;
  }

  @Put('categories/:id')
  async category(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CategoryMenuDto) {
    await this.ownCategory(a, id);
    const c = await this.prisma.category.update({ where: { id }, data: { menuHidden: dto.menuHidden }, select: { id: true, menuHidden: true } });
    forgetMenu();
    return c;
  }

  @Post('categories/:id/image')
  @UseInterceptors(FileInterceptor('file', BIG))
  async categoryImage(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: UploadedImage | undefined) {
    const old = await this.ownCategory(a, id);
    const url = await this.image(file, 'menu', `cat-${id.slice(0, 8)}`);
    await deleteUpload(this.prisma, old.menuImageUrl);
    await this.prisma.category.update({ where: { id }, data: { menuImageUrl: url } });
    forgetMenu();
    return { menuImageUrl: url };
  }

  @Delete('categories/:id/image')
  async deleteCategoryImage(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    const old = await this.ownCategory(a, id);
    await deleteUpload(this.prisma, old.menuImageUrl);
    await this.prisma.category.update({ where: { id }, data: { menuImageUrl: null } });
    forgetMenu();
    return { menuImageUrl: null };
  }

  // ───── المنتجات ─────
  @Put('products/:id')
  async product(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ProductMenuDto) {
    const p = await this.prisma.product.findFirst({ where: { id, companyId: a.companyId } });
    if (!p) throw new NotFoundException();
    const r = await this.prisma.product.update({
      where: { id },
      data: {
        ...(dto.allergens ? { allergens: [...new Set(dto.allergens)] } : {}),
        ...(dto.menuTags ? { menuTags: [...new Set(dto.menuTags)] } : {}),
        ...(dto.menuHidden !== undefined ? { menuHidden: dto.menuHidden } : {}),
      },
      select: { id: true, allergens: true, menuTags: true, menuHidden: true },
    });
    forgetMenu();
    return r;
  }
}
