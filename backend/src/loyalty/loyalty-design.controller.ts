import { BadRequestException, Body, Controller, Delete, Get, Post, Put, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { randomUUID } from 'crypto';
import { IsBoolean, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { deleteUpload, saveUpload } from '../storage/files';

const IMAGE_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

class DesignDto {
  @IsOptional() @Matches(/^#[0-9a-fA-F]{6}$/, { message: 'اللون بصيغة #RRGGBB' }) color?: string | null;
  @IsOptional() @IsBoolean() dark?: boolean;
  @IsOptional() @IsString() @MaxLength(60) title?: string;
  @IsOptional() @IsString() @MaxLength(140) subtitle?: string;
  /** مزايا البرنامج: سطر لكل ميزة (حتى 4) */
  @IsOptional() @IsString() @MaxLength(300) perks?: string;
}

export const cleanPerks = (v: string | null | undefined) =>
  (v ?? '').split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 4).map((x) => x.slice(0, 70));

/** تصميم صفحة انضمام العملاء (تُفتح بمسح QR): اللون والغلاف والعناوين والمزايا، مثل المنيو الإلكتروني */
@Controller('admin/loyalty-design')
@UseGuards(AdminAuthGuard)
@RequirePermission('customers.manage')
export class LoyaltyDesignController {
  constructor(private readonly prisma: PrismaService) {}

  private get(companyId: string) {
    return this.prisma.company.findUniqueOrThrow({
      where: { id: companyId },
      select: { name: true, logoUrl: true, loyaltyEnabled: true, loyaltyEarnPerSar: true, loyaltyJoinCode: true, loyaltyColor: true, loyaltyDark: true, loyaltyCoverUrl: true, loyaltyTitle: true, loyaltySubtitle: true, loyaltyPerks: true },
    });
  }

  @Get()
  async read(@CurrentAdmin() a: AdminContext) {
    return this.get(a.companyId);
  }

  @Put()
  async save(@CurrentAdmin() a: AdminContext, @Body() dto: DesignDto) {
    await this.prisma.company.update({
      where: { id: a.companyId },
      data: {
        ...(dto.color !== undefined ? { loyaltyColor: dto.color || null } : {}),
        ...(dto.dark !== undefined ? { loyaltyDark: dto.dark } : {}),
        ...(dto.title !== undefined ? { loyaltyTitle: dto.title.trim() || null } : {}),
        ...(dto.subtitle !== undefined ? { loyaltySubtitle: dto.subtitle.trim() || null } : {}),
        ...(dto.perks !== undefined ? { loyaltyPerks: cleanPerks(dto.perks).join('\n') || null } : {}),
      },
    });
    return this.get(a.companyId);
  }

  @Post('cover')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 4 * 1024 * 1024 } }))
  async cover(@CurrentAdmin() a: AdminContext, @UploadedFile() file: { buffer: Buffer; mimetype: string } | undefined) {
    if (!file) throw new BadRequestException('لم يُرسل ملف');
    const ext = IMAGE_TYPES[file.mimetype];
    if (!ext) throw new BadRequestException('الصيغ المسموحة: JPG, PNG, WEBP');
    const url = `/uploads/loyalty/cover-${a.companyId.slice(0, 8)}-${randomUUID().slice(0, 8)}.${ext}`;
    await saveUpload(this.prisma, url, file.mimetype, file.buffer);
    const old = await this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { loyaltyCoverUrl: true } });
    await this.prisma.company.update({ where: { id: a.companyId }, data: { loyaltyCoverUrl: url } });
    await deleteUpload(this.prisma, old.loyaltyCoverUrl);
    return { coverUrl: url };
  }

  @Delete('cover')
  async removeCover(@CurrentAdmin() a: AdminContext) {
    const old = await this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { loyaltyCoverUrl: true } });
    await this.prisma.company.update({ where: { id: a.companyId }, data: { loyaltyCoverUrl: null } });
    await deleteUpload(this.prisma, old.loyaltyCoverUrl);
    return { coverUrl: null };
  }
}
