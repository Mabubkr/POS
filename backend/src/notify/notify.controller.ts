import { BadRequestException, Body, Controller, Get, HttpCode, HttpException, HttpStatus, Logger, Post, Put, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { createHash, randomBytes } from 'crypto';
import { IsBoolean, IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { hashPassword } from '../auth/crypto';
import { assertLoginAllowed, loginFailed } from '../auth/login-limit';
import { forgetUser } from '../auth/access';
import { appUrl, emailHtml, NotifyService } from './notify.service';
import { emailProvider, smsProvider } from './providers';

const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const RESET_MS = 30 * 60_000;

class ForgotDto {
  @IsEmail({}, { message: 'البريد الإلكتروني غير صحيح' }) @MaxLength(200) email: string;
}
class ResetDto {
  @IsString() @MinLength(20) @MaxLength(200) token: string;
  @IsString() @MinLength(8, { message: 'كلمة المرور 8 أحرف على الأقل' }) @MaxLength(200) password: string;
}
class SettingsDto {
  @IsOptional() @IsBoolean() notifyDigest?: boolean;
  @IsOptional() @IsBoolean() notifySms?: boolean;
}
class TestDto {
  @IsIn(['EMAIL', 'SMS']) channel: 'EMAIL' | 'SMS';
  @IsString() @MinLength(5) @MaxLength(200) to: string;
}

/**
 * نسيت كلمة المرور: رابط صالح 30 دقيقة للبريد المسجّل. الرد واحد دائمًا (لا يكشف هل البريد مسجّل)،
 * والطلبات محدودة لكل بريد وعنوان. التعيين يُبطل الجلسات السابقة.
 */
@Controller('auth')
export class PasswordResetController {
  private readonly log = new Logger('PasswordReset');
  constructor(private readonly prisma: PrismaService, private readonly notify: NotifyService) {}

  @Post('forgot')
  @HttpCode(200)
  async forgot(@Req() req: Request, @Body() dto: ForgotDto) {
    const email = dto.email.trim().toLowerCase();
    assertLoginAllowed('forgot', email, req.ip);
    loginFailed('forgot', email, req.ip); // كل طلب يُحسب: 5 لكل بريد في 15 دقيقة
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    // لا ننتظر: زمن الرد لا يكشف هل البريد مسجّل
    this.sendReset(email, origin).catch((e) => this.log.warn((e as Error).message));
    return { ok: true, message: 'إن كان البريد مسجّلًا فستصلك رسالة بالرابط خلال دقائق' };
  }

  private async sendReset(email: string, origin: string) {
    // الرابط من APP_URL فقط في الإنتاج: ترويسة Origin يرسلها أي أحد، فقد يصل للضحية رابط حقيقي يشير لموقع المهاجم
    const base = appUrl() || (process.env.NODE_ENV === 'production' ? '' : origin);
    if (!base) {
      this.log.warn('APP_URL غير مضبوط: لا تُرسل روابط استعادة كلمة المرور');
      return;
    }
    const user = await this.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' }, isActive: true, isSystem: false, passwordHash: { not: null } },
      select: { id: true, name: true, email: true, companyId: true },
    });
    if (user) {
      const token = randomBytes(32).toString('base64url');
      await this.prisma.passwordReset.create({ data: { userId: user.id, tokenHash: sha(token), expiresAt: new Date(Date.now() + RESET_MS) } });
      const url = `${base}/reset-password?t=${token}`;
      const n = await this.notify.enqueue(this.prisma, {
        companyId: user.companyId, userId: user.id, channel: 'EMAIL', to: user.email!, kind: 'PASSWORD_RESET',
        subject: 'إعادة تعيين كلمة المرور',
        body: `مرحبًا ${user.name}،\nطلبتَ إعادة تعيين كلمة المرور. افتح الرابط خلال 30 دقيقة:\n${url}\nإن لم تطلب ذلك فتجاهل الرسالة.`,
        html: emailHtml('إعادة تعيين كلمة المرور', [`مرحبًا ${user.name}،`, 'طلبتَ إعادة تعيين كلمة المرور. الرابط صالح 30 دقيقة.', 'إن لم تطلب ذلك فتجاهل الرسالة؛ كلمة مرورك لم تتغير.'], { url, label: 'تعيين كلمة مرور جديدة' }),
      });
      await this.notify.sendNow(n.id);
    }
  }

  @Post('reset')
  @HttpCode(200)
  async reset(@Body() dto: ResetDto) {
    const r = await this.prisma.passwordReset.findUnique({ where: { tokenHash: sha(dto.token) } });
    if (!r || r.usedAt || r.expiresAt < new Date()) throw new BadRequestException('الرابط غير صالح أو انتهت مدته؛ اطلب رابطًا جديدًا');
    const used = await this.prisma.passwordReset.updateMany({ where: { id: r.id, usedAt: null }, data: { usedAt: new Date() } });
    if (!used.count) throw new BadRequestException('الرابط استُخدم مسبقًا');
    const u = await this.prisma.user.findUnique({ where: { id: r.userId }, select: { isActive: true } });
    if (!u?.isActive) throw new BadRequestException('الرابط غير صالح أو انتهت مدته؛ اطلب رابطًا جديدًا');
    await this.prisma.user.update({
      where: { id: r.userId },
      data: { passwordHash: hashPassword(dto.password), mustChangePassword: false, tokenVersion: { increment: 1 } },
    });
    // روابط أخرى معلّقة لنفس المستخدم تُبطل
    await this.prisma.passwordReset.updateMany({ where: { userId: r.userId, usedAt: null }, data: { usedAt: new Date() } });
    forgetUser(r.userId);
    return { ok: true };
  }
}

/** إعدادات الإشعارات وسجلها للمنشأة */
@Controller('admin/notifications')
@UseGuards(AdminAuthGuard)
export class NotificationsController {
  constructor(private readonly prisma: PrismaService, private readonly notify: NotifyService) {}

  @RequirePermission('org.settings')
  @Get()
  async list(@CurrentAdmin() a: AdminContext) {
    const [c, rows] = await Promise.all([
      this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { notifyDigest: true, notifySms: true } }),
      this.prisma.notification.findMany({
        where: { companyId: a.companyId }, orderBy: { createdAt: 'desc' }, take: 100,
        select: { id: true, channel: true, to: true, subject: true, kind: true, status: true, attempts: true, lastError: true, createdAt: true, sentAt: true },
      }),
    ]);
    return {
      settings: c,
      providers: { email: emailProvider(), sms: smsProvider(), appUrl: !!appUrl() },
      // جزء من المستقبل فقط يظهر (خصوصية): البريد والجوال مقنّعان
      rows: rows.map((r) => ({ ...r, to: r.channel === 'EMAIL' ? r.to.replace(/^(.).*(@.*)$/, '$1***$2') : r.to.replace(/\d(?=\d{3})/g, '•') })),
    };
  }

  @RequirePermission('org.settings')
  @Put('settings')
  async settings(@CurrentAdmin() a: AdminContext, @Body() dto: SettingsDto) {
    await this.prisma.company.update({ where: { id: a.companyId }, data: { ...(dto.notifyDigest !== undefined ? { notifyDigest: dto.notifyDigest } : {}), ...(dto.notifySms !== undefined ? { notifySms: dto.notifySms } : {}) } });
    return this.list(a);
  }

  /** رسالة تجربة: للتأكد من إعداد المزوّد */
  @RequirePermission('org.settings')
  @Post('test')
  async test(@CurrentAdmin() a: AdminContext, @Body() dto: TestDto) {
    if (dto.channel === 'EMAIL' && !/^\S+@\S+\.\S+$/.test(dto.to)) throw new BadRequestException('البريد غير صحيح');
    const recent = await this.prisma.notification.count({ where: { companyId: a.companyId, kind: 'TEST', createdAt: { gte: new Date(Date.now() - 3600_000) } } });
    if (recent >= 10) throw new HttpException('حد رسائل التجربة 10 في الساعة؛ حاول لاحقًا', HttpStatus.TOO_MANY_REQUESTS);
    const n = await this.notify.enqueue(this.prisma, {
      companyId: a.companyId, userId: a.userId, channel: dto.channel, to: dto.to.trim(), kind: 'TEST',
      subject: 'رسالة تجربة', body: 'هذه رسالة تجربة من نظام نقاط البيع: الإرسال يعمل.',
    });
    await this.notify.sendNow(n.id);
    return this.prisma.notification.findUniqueOrThrow({ where: { id: n.id }, select: { status: true, lastError: true } });
  }
}
