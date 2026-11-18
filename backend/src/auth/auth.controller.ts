import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Injectable,
  Logger,
  OnModuleInit,
  Post,
  Put,
  Req,
  BadRequestException,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { IsEmail, IsIn, IsOptional, IsString, MinLength } from 'class-validator';
import type { Request } from 'express';
import { assertLoginAllowed, loginFailed, loginSucceeded } from './login-limit';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin } from './admin-auth.guard';
import { hashPassword, signJwt, verifyPassword } from './crypto';
import { hasLegacy, normalizePermissions } from './permissions';
import { FEATURES, companyState, forgetUser } from './access';
import { scopeOf } from './scope';

class ProfileDto {
  @IsOptional() @IsString() @MinLength(2) name?: string;
  @IsOptional() @IsIn(['ar', 'en']) locale?: 'ar' | 'en';
}
class PasswordDto {
  @IsString() current: string;
  @IsString() @MinLength(8, { message: 'كلمة المرور الجديدة 8 أحرف على الأقل' }) next: string;
}

class LoginDto {
  @IsEmail() email: string;
  @IsString() @MinLength(1) password: string;
}

/**
 * عند أول تشغيل: إن لم يوجد أي مستخدم بكلمة مرور، نمنح أول مستخدم بصلاحية "*"
 * حساب دخول للوحة التحكم:  admin@pos.local / admin123  (غيّرها من صفحة الموظفين)
 */
@Injectable()
export class AdminBootstrap implements OnModuleInit {
  private readonly log = new Logger('AdminBootstrap');
  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    // ترقية الأدوار القديمة (menu.manage، org.manage…) إلى الصلاحيات التفصيلية — مرة واحدة
    const roles = await this.prisma.role.findMany();
    for (const r of roles.filter((x) => hasLegacy(x.permissions))) {
      await this.prisma.role.update({ where: { id: r.id }, data: { permissions: normalizePermissions(r.permissions) } });
      this.log.log(`Role "${r.name}" permissions upgraded`);
    }

    const hasAdmin = await this.prisma.user.count({ where: { passwordHash: { not: null } } });
    if (hasAdmin) return;

    // خادم جديد فارغ (مثل Render): المنشأة الأولى ومديرها من متغيرات البيئة — لا كلمات مرور افتراضية
    const email = process.env.INITIAL_ADMIN_EMAIL?.trim().toLowerCase();
    const password = process.env.INITIAL_ADMIN_PASSWORD;
    if (email && password) {
      if (password.length < 10) {
        this.log.error('INITIAL_ADMIN_PASSWORD must be at least 10 characters — first admin NOT created');
        return;
      }
      let company = await this.prisma.company.findFirst({ orderBy: { createdAt: 'asc' } });
      company ??= await this.prisma.company.create({ data: { name: process.env.INITIAL_COMPANY_NAME?.trim() || 'المنشأة' } });
      if (!(await this.prisma.branch.count({ where: { companyId: company.id } }))) {
        await this.prisma.branch.create({ data: { companyId: company.id, name: 'الفرع الرئيسي' } });
      }
      const role = (await this.prisma.role.findFirst({ where: { companyId: company.id, permissions: { has: '*' } } }))
        ?? (await this.prisma.role.create({ data: { companyId: company.id, name: 'مدير النظام', permissions: ['*'] } }));
      await this.prisma.user.create({ data: { companyId: company.id, roleId: role.id, name: 'مدير النظام', email, passwordHash: hashPassword(password) } });
      this.log.warn(`First admin created: ${email} (company: ${company.name})`);
      return;
    }

    // التطوير المحلي فقط: تفعيل admin@pos.local / admin123 لأول مدير
    if (process.env.NODE_ENV === 'production') {
      this.log.error('No dashboard admin exists. Set INITIAL_ADMIN_EMAIL and INITIAL_ADMIN_PASSWORD, then restart.');
      return;
    }
    const owner = await this.prisma.user.findFirst({
      where: { role: { permissions: { has: '*' } } },
      orderBy: { createdAt: 'asc' },
    });
    if (!owner) return;
    await this.prisma.user.update({
      where: { id: owner.id },
      data: { email: owner.email ?? 'admin@pos.local', passwordHash: hashPassword('admin123') },
    });
    this.log.warn(`Dashboard login created: ${owner.email ?? 'admin@pos.local'} / admin123 (user: ${owner.name})`);
  }
}

@Controller('auth')
export class AuthController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Req() req: Request) {
    // العنوان الحقيقي للزائر (الخادم يثق بوكيل Render فقط: trust proxy في main.ts)
    const ip = req.ip ?? null;
    assertLoginAllowed('admin', dto.email, ip);
    const user = await this.prisma.user.findFirst({
      where: { email: dto.email.toLowerCase(), isActive: true },
      include: { role: true, company: true },
    });
    if (!user || !verifyPassword(dto.password, user.passwordHash)) {
      loginFailed('admin', dto.email, ip);
      // محاولة فاشلة لمستخدم معروف تُسجَّل في منشأته (تنبيه لمحاولات التخمين)
      if (user) await this.audit.record({ companyId: user.companyId, userId: user.id, userName: user.name, action: 'auth.login_failed', label: 'محاولة دخول فاشلة (كلمة مرور خاطئة)', entity: 'user', entityId: user.id, entityName: user.name, ip });
      throw new UnauthorizedException('البريد أو كلمة المرور غير صحيحة');
    }
    loginSucceeded('admin', dto.email);
    const state = await companyState(this.prisma, user.companyId);
    if (state.suspended) throw new ForbiddenException(state.reason ?? 'حساب المنشأة موقوف');
    const permissions = normalizePermissions(user.role.permissions);
    const token = signJwt({ sub: user.id, companyId: user.companyId, permissions, tv: user.tokenVersion, ...(user.mustChangePassword ? { mcp: true } : {}) });
    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    await this.audit.record({ companyId: user.companyId, userId: user.id, userName: user.name, action: 'auth.login', label: 'تسجيل دخول للوحة التحكم', entity: 'user', entityId: user.id, entityName: user.name, ip });
    return { token, ...(await this.sessionOf(user.id)) };
  }

  /** بيانات الجلسة: المستخدم والمنشأة والخصائص المتاحة في باقتها */
  private async sessionOf(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { role: true, company: { include: { planRef: true } } } });
    const state = await companyState(this.prisma, user.companyId);
    const scope = await scopeOf(this.prisma, user.id);
    return {
      user: {
        id: user.id, name: user.name, email: user.email, role: user.role.name, permissions: normalizePermissions(user.role.permissions),
        locale: user.locale, lastLoginAt: user.lastLoginAt, mustChangePassword: user.mustChangePassword,
        // نطاق البيانات: الواجهة تخفي ما لا يخص فروعه
        scope: { type: scope.scope, label: scope.label, branchCount: scope.branchIds?.length ?? null, franchiseeId: scope.franchiseeId },
      },
      company: {
        id: user.company.id, name: user.company.name, logoUrl: user.company.logoUrl,
        features: state.features, isDemo: user.company.isDemo,
        dayCutoffMinutes: user.company.dayCutoffMinutes,
        plan: user.company.planRef?.name ?? user.company.plan, subscriptionEndsAt: user.company.subscriptionEndsAt,
      },
    };
  }

  @Get('me')
  @UseGuards(AdminAuthGuard)
  async me(@CurrentAdmin() admin: AdminContext) {
    const s = await this.sessionOf(admin.userId);
    // جلسة الدعم الفني: تظهر للواجهة لعرض الشريط وتعطيل ما لا يُسمح به
    return admin.support ? { ...s, support: admin.support } : s;
  }

  /** حسابي: الاسم واللغة */
  @Put('me')
  @UseGuards(AdminAuthGuard)
  async updateMe(@CurrentAdmin() admin: AdminContext, @Body() dto: ProfileDto) {
    await this.prisma.user.update({
      where: { id: admin.userId },
      data: { ...(dto.name ? { name: dto.name.trim() } : {}), ...(dto.locale ? { locale: dto.locale } : {}) },
    });
    return this.sessionOf(admin.userId);
  }

  /** تغيير كلمة المرور: تنتهي الجلسات على الأجهزة الأخرى، ويُعاد رمز جديد لهذا الجهاز */
  @Put('me/password')
  @UseGuards(AdminAuthGuard)
  async changePassword(@CurrentAdmin() admin: AdminContext, @Body() dto: PasswordDto) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: admin.userId } });
    if (!verifyPassword(dto.current, u.passwordHash)) throw new BadRequestException('كلمة المرور الحالية غير صحيحة');
    if (dto.current === dto.next) throw new BadRequestException('اختر كلمة مرور مختلفة عن الحالية');
    // تغيير المؤقتة يفتح باقي الشاشات (الرمز الجديد بلا mcp)
    return this.revokeAndReissue(admin, { passwordHash: hashPassword(dto.next), mustChangePassword: false });
  }

  /** الخروج من كل الأجهزة الأخرى */
  @Post('logout-all')
  @HttpCode(200)
  @UseGuards(AdminAuthGuard)
  async logoutAll(@CurrentAdmin() admin: AdminContext) {
    return this.revokeAndReissue(admin, {});
  }

  /** خصائص الباقات (أسماؤها) لعرضها للمستخدم */
  @Get('features')
  features() {
    return FEATURES;
  }

  private async revokeAndReissue(admin: AdminContext, data: { passwordHash?: string; mustChangePassword?: boolean }) {
    const u = await this.prisma.user.update({ where: { id: admin.userId }, data: { ...data, tokenVersion: { increment: 1 } } });
    forgetUser(u.id);
    return { token: signJwt({ sub: u.id, companyId: u.companyId, permissions: admin.permissions, tv: u.tokenVersion }) };
  }
}
