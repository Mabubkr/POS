import {
  BadRequestException, Body, Controller, Get, HttpCode, HttpException, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, Req, UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { IsEmail, IsIn, IsNumber, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { PlatformGuard, PlatformRoles } from '../platform/platform.guard';
import { assertTeamMember } from '../platform/team-member';

const TOPICS = ['QUESTION', 'QUOTE', 'SUPPORT', 'PARTNER', 'OTHER'];
const STATUSES = ['NEW', 'REPLIED', 'CLOSED'];

class ContactDto {
  @IsString() @MinLength(2, { message: 'اكتب اسمك' }) @MaxLength(100) name: string;
  // جوال سعودي (اختياري إن وُجد بريد)
  @IsOptional() @ValidateIf((_, v) => v !== '') @Matches(/^(\+?966|0)?5\d{8}$/, { message: 'رقم الجوال غير صحيح (مثال: 0501234567)' }) phone?: string;
  @IsOptional() @ValidateIf((_, v) => v !== '') @IsEmail({}, { message: 'البريد الإلكتروني غير صحيح' }) @MaxLength(150) email?: string;
  @IsOptional() @IsString() @MaxLength(120) company?: string;
  @IsOptional() @IsIn(TOPICS) topic?: string;
  @IsString() @MinLength(5, { message: 'اكتب رسالتك' }) @MaxLength(2000) message: string;
  @IsOptional() @IsString() @MaxLength(80) ref?: string;
  /** حقل مخفي: يملؤه الروبوت فقط */
  @IsOptional() @IsString() website?: string;
  /** متى فُتحت الصفحة (للتأكد أن إنسانًا كتب الرسالة) */
  @IsOptional() @IsNumber() openedAt?: number;
}

class ContactUpdateDto {
  @IsOptional() @IsIn(STATUSES) status?: string;
  @IsOptional() @IsString() @MaxLength(4000) adminNotes?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() ownerAdminId?: string | null;
}

// حدود في الذاكرة: 5 رسائل لكل عنوان في الساعة
const tries = new Map<string, number[]>();
function tooMany(ip: string) {
  const now = Date.now();
  const list = (tries.get(ip) ?? []).filter((t) => t > now - 3600_000);
  list.push(now);
  tries.set(ip, list);
  if (tries.size > 5000) tries.clear();
  return list.length > 5;
}

@Controller()
export class ContactController {
  constructor(private readonly prisma: PrismaService) {}

  // ───────────── الصفحة العامة ─────────────

  @Post('public/contact')
  @HttpCode(200)
  async submit(@Req() req: Request, @Body() dto: ContactDto) {
    // الروبوتات تملأ الحقل المخفي أو ترسل خلال أقل من 3 ثوانٍ — نرد بخطأ عام
    const took = Date.now() - Number(dto.openedAt ?? 0);
    if (dto.website || !(took > 3000 && took < 2 * 86400_000)) throw new BadRequestException('تعذّر إرسال الرسالة، أعد تحميل الصفحة وحاول مرة أخرى');
    const phone = dto.phone ? '0' + dto.phone.replace(/\D/g, '').replace(/^(966|0)/, '') : null;
    const email = dto.email?.trim().toLowerCase() || null;
    if (!phone && !email) throw new BadRequestException('اكتب جوالك أو بريدك الإلكتروني لنتمكن من الرد عليك');
    if (tooMany(req.ip ?? '?')) throw new HttpException('رسائل كثيرة من نفس الشبكة — حاول بعد ساعة', 429);
    if ((await this.prisma.contactMessage.count({ where: { createdAt: { gte: new Date(Date.now() - 86400_000) } } })) >= 300) {
      throw new HttpException('وصلنا للحد اليومي للرسائل — حاول غدًا أو اتصل بنا مباشرة', 429);
    }
    await this.prisma.contactMessage.create({ data: {
      name: dto.name.trim(), phone, email, company: dto.company?.trim() || null, topic: dto.topic ?? 'QUESTION',
      message: dto.message.trim(), source: dto.ref?.trim() || null, ip: req.ip ?? null,
    } });
    return { ok: true };
  }

  // ───────────── لوحة المنصة ─────────────

  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER', 'MANAGER', 'SALES')
  @Get('platform/contact')
  async list(@Query('status') status?: string) {
    const [messages, admins, counts] = await Promise.all([
      this.prisma.contactMessage.findMany({ where: status && STATUSES.includes(status) ? { status } : {}, orderBy: { createdAt: 'desc' }, take: 500 }),
      this.prisma.platformAdmin.findMany({ where: { isActive: true }, select: { id: true, name: true, role: true } }),
      this.prisma.contactMessage.groupBy({ by: ['status'], _count: true }),
    ]);
    return {
      messages: messages.map((m) => ({ ...m, owner: admins.find((a) => a.id === m.ownerAdminId)?.name ?? null })),
      team: admins.filter((a) => ['OWNER', 'MANAGER', 'SALES'].includes(a.role)).map((a) => ({ id: a.id, name: a.name })),
      counts: Object.fromEntries(counts.map((c) => [c.status, c._count])),
    };
  }

  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER', 'MANAGER', 'SALES')
  @Put('platform/contact/:id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ContactUpdateDto) {
    const m = await this.prisma.contactMessage.findUnique({ where: { id } });
    if (!m) throw new NotFoundException();
    await assertTeamMember(this.prisma, dto.ownerAdminId, ['OWNER', 'MANAGER', 'SALES']);
    await this.prisma.contactMessage.update({ where: { id }, data: {
      ...(dto.status ? { status: dto.status, ...(dto.status === 'REPLIED' && !m.repliedAt ? { repliedAt: new Date() } : {}) } : {}),
      ...(dto.adminNotes !== undefined ? { adminNotes: dto.adminNotes || null } : {}),
      ...(dto.ownerAdminId !== undefined ? { ownerAdminId: dto.ownerAdminId || null } : {}),
    } });
    return { ok: true };
  }
}
