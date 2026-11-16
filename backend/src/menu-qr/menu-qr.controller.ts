import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Put, UseGuards } from '@nestjs/common';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { companyState } from '../auth/access';

class BranchMenuDto {
  @IsBoolean() enabled: boolean;
}
class MenuSettingsDto {
  @IsOptional() @IsString() @MaxLength(300) menuNote?: string;
}

// رمز قصير بلا أحرف ملتبسة (0/O و1/l) ليسهل كتابته يدويًا إن لزم
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const newCode = () => Array.from(randomBytes(8), (b) => ALPHABET[b % ALPHABET.length]).join('');

// نسخة المنيو العامة في الذاكرة لدقيقة: مسح عشرات العملاء لا يكرر الاستعلام
const cache = new Map<string, { at: number; body: unknown }>();
const TTL = 60_000;
export const forgetMenu = () => cache.clear();

/**
 * المنيو الإلكتروني (QR) لكل فرع: نفس المنتجات والأسعار التي يبيع بها الكاشير في الفرع.
 * السعر المعروض = سعر «محلي» إن وُجد، وإلا سعر الفرع، وإلا السعر الأساسي — مثل الكاشير تمامًا.
 */
@Controller()
export class MenuQrController {
  constructor(private readonly prisma: PrismaService) {}

  // ───────────── لوحة التحكم ─────────────

  @UseGuards(AdminAuthGuard)
  @RequirePermission('menu.products', 'org.branches')
  @Get('admin/menu-qr')
  async list(@CurrentAdmin() a: AdminContext) {
    const [company, branches] = await Promise.all([
      this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { name: true, logoUrl: true, menuNote: true } }),
      this.prisma.branch.findMany({
        where: { companyId: a.companyId, isActive: true, ...(a.branchIds ? { id: { in: a.branchIds } } : {}) },
        orderBy: { createdAt: 'asc' },
        select: { id: true, name: true, nameEn: true, menuCode: true, menuEnabled: true },
      }),
    ]);
    const missing = await this.prisma.product.count({ where: { companyId: a.companyId, isActive: true, OR: [{ imageUrl: null }, { calories: null }] } });
    const total = await this.prisma.product.count({ where: { companyId: a.companyId, isActive: true } });
    return { company, branches, products: { total, incomplete: missing } };
  }

  @UseGuards(AdminAuthGuard)
  @RequirePermission('menu.products', 'org.branches')
  @Put('admin/menu-qr/branches/:id')
  async setBranch(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: BranchMenuDto) {
    const b = await this.prisma.branch.findFirst({ where: { id, companyId: a.companyId } });
    if (!b) throw new NotFoundException();
    // الرمز يُنشأ مرة واحدة ويبقى ثابتًا، حتى لا يتعطل QR المطبوع عند الإيقاف ثم التفعيل
    let code = b.menuCode;
    while (!code) {
      const c = newCode();
      if (!(await this.prisma.branch.findUnique({ where: { menuCode: c } }))) code = c;
    }
    const r = await this.prisma.branch.update({ where: { id }, data: { menuEnabled: dto.enabled, menuCode: code }, select: { id: true, menuCode: true, menuEnabled: true } });
    cache.delete(code);
    return r;
  }

  @UseGuards(AdminAuthGuard)
  @RequirePermission('menu.products')
  @Put('admin/menu-qr/settings')
  async settings(@CurrentAdmin() a: AdminContext, @Body() dto: MenuSettingsDto) {
    await this.prisma.company.update({ where: { id: a.companyId }, data: { menuNote: dto.menuNote?.trim() || null } });
    forgetMenu();
    return { ok: true };
  }

  // ───────────── الصفحة العامة (بدون تسجيل دخول) ─────────────

  @Get('public/menu/:code')
  async menu(@Param('code') code: string) {
    const hit = cache.get(code);
    if (hit && Date.now() - hit.at < TTL) return hit.body;
    const branch = /^[a-z0-9]{6,16}$/.test(code)
      ? await this.prisma.branch.findUnique({ where: { menuCode: code }, include: { company: true } })
      : null;
    const unavailable = () => new NotFoundException('المنيو غير متاح حاليًا');
    if (!branch || !branch.menuEnabled || !branch.isActive) throw unavailable();
    const state = await companyState(this.prisma, branch.companyId);
    if (state.suspended || !state.features.includes('qrmenu')) throw unavailable();

    const [categories, products, groups] = await Promise.all([
      this.prisma.category.findMany({ where: { companyId: branch.companyId, isActive: true, menuHidden: false }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      this.prisma.product.findMany({
        where: { companyId: branch.companyId, isActive: true, menuHidden: false },
        include: {
          branchPrices: { where: { branchId: branch.id } },
          channelPrices: { where: { providerId: null, orderType: { in: ['DINE_IN', 'TAKEAWAY'] } } },
          modifierGroups: { orderBy: { sortOrder: 'asc' }, select: { groupId: true } },
        },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      this.prisma.modifierGroup.findMany({
        where: { companyId: branch.companyId },
        include: { modifiers: { where: { isActive: true }, orderBy: { price: 'asc' } } },
      }),
    ]);

    const available = products.filter((p) => p.branchPrices[0]?.isAvailable ?? true);
    const priced = available
      .map((p) => {
        const base = p.branchPrices[0]?.price ?? p.price;
        const dineIn = p.channelPrices.find((c) => c.orderType === 'DINE_IN')?.price ?? base;
        const takeaway = p.channelPrices.find((c) => c.orderType === 'TAKEAWAY')?.price ?? base;
        return {
          id: p.id, categoryId: p.categoryId, name: p.name, nameEn: p.nameEn, description: p.description,
          imageUrl: p.imageUrl, calories: p.calories, price: dineIn, allergens: p.allergens, tags: p.menuTags,
          // يظهر فقط إن اختلف سعر السفري عن المحلي
          takeawayPrice: takeaway !== dineIn ? takeaway : null,
          options: p.modifierGroups
            .map((l) => groups.find((g) => g.id === l.groupId))
            .filter((g): g is NonNullable<typeof g> => !!g && g.modifiers.length > 0)
            .map((g) => ({
              name: g.name, nameEn: g.nameEn, required: g.minSelect > 0, max: g.maxSelect,
              choices: g.modifiers.map((m) => ({ name: m.name, nameEn: m.nameEn, price: m.price })),
            })),
          parentId: p.parentId, sizeName: p.sizeName,
        };
      });
    // المقاسات تُعرض داخل منتجها الأب (صغير/وسط/كبير بأسعارها) لا كمنتجات مستقلة
    const items = priced
      .filter((p) => !p.parentId)
      .map(({ parentId: _p, sizeName: _s, ...p }) => {
        const sizes = priced.filter((x) => x.parentId === p.id).map((x) => ({ name: x.sizeName ?? x.name, price: x.price, takeawayPrice: x.takeawayPrice }));
        const hadSizes = products.some((x) => x.parentId === p.id);
        if (!sizes.length) return hadSizes ? null : { ...p, sizes: [] };
        return { ...p, price: sizes[0].price, takeawayPrice: null, sizes };
      })
      .filter((p): p is NonNullable<typeof p> => !!p);

    // البانرات السارية لهذا الفرع (كل الفروع إن لم تُحدَّد فروع)
    const now = new Date();
    const banners = (await this.prisma.menuBanner.findMany({
      where: {
        companyId: branch.companyId, isActive: true,
        AND: [{ OR: [{ startsAt: null }, { startsAt: { lte: now } }] }, { OR: [{ endsAt: null }, { endsAt: { gt: now } }] }],
      },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    })).filter((b) => !b.branchIds.length || b.branchIds.includes(branch.id))
      .map((b) => ({ id: b.id, title: b.title, titleEn: b.titleEn, subtitle: b.subtitle, subtitleEn: b.subtitleEn, imageUrl: b.imageUrl, linkType: b.linkType, linkId: b.linkId }));
    const body = {
      theme: { coverUrl: branch.company.menuCoverUrl, color: branch.company.menuColor, dark: branch.company.menuDark },
      banners,
      company: { name: branch.company.name, nameEn: branch.company.nameEn, logoUrl: branch.company.logoUrl },
      branch: { name: branch.name, nameEn: branch.nameEn, city: branch.city },
      note: branch.company.menuNote,
      categories: categories
        .map((c) => ({ id: c.id, name: c.name, nameEn: c.nameEn, color: c.color, imageUrl: c.menuImageUrl, products: items.filter((p) => p.categoryId === c.id) }))
        .filter((c) => c.products.length > 0),
      updatedAt: new Date().toISOString(),
    };
    cache.set(code, { at: Date.now(), body });
    if (cache.size > 2000) cache.clear();
    return body;
  }
}
