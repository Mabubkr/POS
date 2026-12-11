import { BadRequestException, Body, Controller, Get, HttpCode, HttpException, NotFoundException, Param, Post, Req } from '@nestjs/common';
import { IsBoolean, IsNumber, IsOptional, IsString, MaxLength } from 'class-validator';
import type { Request } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { normalizePhone } from './phone';
import { cleanPerks } from './loyalty-design.controller';

class JoinDto {
  @IsString() @MaxLength(20) phone: string;
  @IsOptional() @IsString() @MaxLength(60) name?: string;
  @IsOptional() @IsBoolean() marketingConsent?: boolean;
  // فخّ الروبوتات: حقل مخفي لا يملؤه إنسان، ووقت فتح الصفحة
  @IsOptional() @IsString() @MaxLength(200) website?: string;
  @IsOptional() @IsNumber() openedAt?: number;
}

/** حدود في الذاكرة: 10 محاولات للشبكة و3 للجوال في الساعة */
const byKey = new Map<string, number[]>();
export function tooMany(key: string, max: number, now = Date.now()) {
  const list = (byKey.get(key) ?? []).filter((t) => t > now - 3600_000);
  list.push(now);
  byKey.set(key, list);
  if (byKey.size > 20000) byKey.clear();
  return list.length > max;
}

/**
 * صفحة التسجيل العامة للعميل (QR): رمز المنشأة في الرابط فقط. لا نعيد أي بيانات عن العميل
 * (لا رصيد ولا اسم) حتى لا يُستخدم الجوال لاستخراج معلومات عن غيره؛ الرد دائمًا «تم».
 */
@Controller('public/loyalty')
export class LoyaltyPublicController {
  constructor(private readonly prisma: PrismaService) {}

  private async company(code: string) {
    const c = code && code.length <= 32 ? await this.prisma.company.findUnique({ where: { loyaltyJoinCode: code }, select: { id: true, name: true, nameEn: true, logoUrl: true, loyaltyEnabled: true, status: true, loyaltyColor: true, loyaltyDark: true, loyaltyCoverUrl: true, loyaltyTitle: true, loyaltySubtitle: true, loyaltyPerks: true } }) : null;
    if (!c || !c.loyaltyEnabled || c.status === 'SUSPENDED') throw new NotFoundException('الرابط غير صالح أو البرنامج غير مفعّل');
    return c;
  }

  @Get(':code')
  async info(@Param('code') code: string) {
    const c = await this.company(code);
    return {
      name: c.name, nameEn: c.nameEn, logoUrl: c.logoUrl,
      color: c.loyaltyColor, dark: c.loyaltyDark, coverUrl: c.loyaltyCoverUrl,
      title: c.loyaltyTitle, subtitle: c.loyaltySubtitle, perks: cleanPerks(c.loyaltyPerks),
    };
  }

  @Post(':code/join')
  @HttpCode(200)
  async join(@Req() req: Request, @Param('code') code: string, @Body() dto: JoinDto) {
    const took = Date.now() - Number(dto.openedAt ?? 0);
    if (dto.website || !(took > 1500 && took < 2 * 86400_000)) throw new BadRequestException('تعذّر التسجيل، أعد تحميل الصفحة وحاول مرة أخرى');
    const phone = normalizePhone(dto.phone);
    if (!phone) throw new BadRequestException('رقم الجوال غير صحيح (مثال: 0501234567)');
    const co = await this.company(code);
    if (tooMany(`ip:${req.ip ?? '?'}`, 10) || tooMany(`ph:${co.id}:${phone}`, 3)) throw new HttpException('محاولات كثيرة — حاول بعد ساعة', 429);

    const name = dto.name?.trim().slice(0, 60) || null;
    const consent = dto.marketingConsent === true;
    const existing = await this.prisma.customer.findUnique({ where: { companyId_phone: { companyId: co.id, phone } }, select: { id: true, name: true, marketingConsent: true } });
    if (!existing) {
      try {
        await this.prisma.customer.create({ data: { companyId: co.id, phone, name, joinedVia: 'QR', marketingConsent: consent, marketingConsentAt: consent ? new Date() : null } });
      } catch (e) {
        if ((e as { code?: string }).code !== 'P2002') throw e; // تسجيل متزامن بنفس الجوال: يكفي
      }
    } else {
      // لا نغيّر اسم عميل موجود من صفحة عامة (أي شخص يعرف الجوال)، ولا نسحب موافقته؛ نضيفها فقط
      await this.prisma.customer.update({
        where: { id: existing.id },
        data: {
          ...(existing.name ? {} : { name }),
          ...(consent && !existing.marketingConsent ? { marketingConsent: true, marketingConsentAt: new Date() } : {}),
        },
      });
    }
    return { ok: true };
  }
}
