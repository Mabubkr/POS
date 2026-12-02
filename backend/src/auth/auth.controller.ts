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
import { Prisma } from '@prisma/client';
import { assertLoginAllowed, loginFailed, loginSucceeded } from './login-limit';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin } from './admin-auth.guard';
import { hashPassword, signJwt, verifyPassword } from './crypto';
import { hasLegacy, normalizePermissions } from './permissions';
import { FEATURES, companyState, forgetUser } from './access';
import { scopeOf } from './scope';
import { beginSetup, checkLoginCode, finishSetup, readTicket, TFA_OFF, tfaRequired, tfaTicket } from './two-factor';
import { platformMe, platformToken } from '../platform/platform-session';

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
  /** حين يطابق البريد وكلمة المرور حسابًا في منشأة وحسابًا في فريق المنصة: أيهما يُفتح */
  @IsOptional() @IsIn(['company', 'platform']) as?: 'company' | 'platform';
}
/** الخطوة الثانية في الدخول: التذكرة من الخطوة الأولى ورمز التطبيق أو رمز استرداد */
export class TwoFactorLoginDto {
  @IsString() ticket: string;
  @IsString() @MinLength(6) code: string;
}
export class TwoFactorCodeDto {
  @IsString() @MinLength(6) code: string;
}
export class TwoFactorOffDto {
  @IsString() password: string;
}

/** حالة الحساب اللازمة لإصدار رمز الدخول */
interface TokenUser { id: string; companyId: string; tokenVersion: number; mustChangePassword: boolean; totpEnabledAt: Date | null }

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
      // كلمة من متغيرات البيئة: مؤقتة، يغيّرها المدير عند أول دخول
      await this.prisma.user.create({ data: { companyId: company.id, roleId: role.id, name: 'مدير النظام', email, passwordHash: hashPassword(password), mustChangePassword: true } });
      this.log.warn(`First admin created: ${email} (company: ${company.name}) — temporary password, change it at first login, then remove INITIAL_ADMIN_PASSWORD`);
      return;
    }

    // التطوير المحلي فقط: تفعيل admin@pos.local / admin123 لأول مدير
    if (process.env.NODE_ENV === 'production') {
      // المسار المعتاد في الإنتاج: المنشآت تُنشأ من لوحة المنصة، فلا منشأة من متغيرات البيئة
      this.log.log('No company admin yet — create companies from the platform console (Companies → New company).');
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
    const email = dto.email.toLowerCase();
    // صفحة دخول واحدة: حساب في منشأة أو في فريق المنصة (حسابان منفصلان قد يشتركان في البريد)
    const [found, pa] = await Promise.all([
      this.prisma.user.findFirst({ where: { email, isActive: true }, include: { role: true, company: true } }),
      this.prisma.platformAdmin.findUnique({ where: { email } }),
    ]);
    const companyOk = !!found && verifyPassword(dto.password, found.passwordHash);
    const platformOk = !!pa?.isActive && verifyPassword(dto.password, pa.passwordHash);
    if (platformOk && (!companyOk || dto.as === 'platform')) {
      loginSucceeded('admin', dto.email);
      if (companyOk && !dto.as) return this.choice(found!.company.name);
      return this.platformLogin(pa!);
    }
    if (companyOk && platformOk && !dto.as) {
      loginSucceeded('admin', dto.email);
      return this.choice(found!.company.name);
    }
    const user = found;
    if (!user || !companyOk) {
      loginFailed('admin', dto.email, ip);
      // محاولة فاشلة لمستخدم معروف تُسجَّل في منشأته (تنبيه لمحاولات التخمين)
      if (user) await this.audit.record({ companyId: user.companyId, userId: user.id, userName: user.name, action: 'auth.login_failed', label: 'محاولة دخول فاشلة (كلمة مرور خاطئة)', entity: 'user', entityId: user.id, entityName: user.name, ip });
      throw new UnauthorizedException('البريد أو كلمة المرور غير صحيحة');
    }
    loginSucceeded('admin', dto.email);
    const state = await companyState(this.prisma, user.companyId);
    if (state.suspended) throw new ForbiddenException(state.reason ?? 'حساب المنشأة موقوف');
    // التحقق الثنائي مفعّل: تذكرة للخطوة الثانية بدل رمز الدخول
    if (user.totpEnabledAt) return { kind: 'company', twoFactor: true, ticket: tfaTicket('admin', user.id, user.tokenVersion) };
    return { kind: 'company', ...(await this.completeLogin(user, ip)) };
  }

  /** البريد وكلمة المرور يفتحان منشأة ولوحة المنصة: المستخدم يختار، ثم يُعاد الطلب مع as */
  private choice(companyName: string) {
    return { choose: true, options: [{ as: 'company', label: companyName }, { as: 'platform', label: 'إدارة المنصة' }] };
  }

  /** دخول عضو فريق المنصة من الصفحة الموحّدة: نفس قيود /platform/auth/login (التحقق الثنائي بتذكرة المنصة) */
  private async platformLogin(a: { id: string; name: string; email: string; role: string; tokenVersion: number; totpEnabledAt: Date | null; totpRecovery: string[]; mustChangePassword: boolean }) {
    if (a.totpEnabledAt) return { kind: 'platform', twoFactor: true, ticket: tfaTicket('platform', a.id, a.tokenVersion) };
    await this.prisma.platformAdmin.update({ where: { id: a.id }, data: { lastLoginAt: new Date() } });
    return { kind: 'platform', token: platformToken(a), admin: platformMe(a) };
  }

  /** الخطوة الثانية: رمز التطبيق (أو رمز استرداد) بعد كلمة المرور الصحيحة */
  @Post('login/2fa')
  @HttpCode(200)
  async loginTwoFactor(@Body() dto: TwoFactorLoginDto, @Req() req: Request) {
    const ip = req.ip ?? null;
    const t = readTicket('admin', dto.ticket);
    if (!t) throw new UnauthorizedException('انتهت مهلة الدخول — أدخل كلمة المرور من جديد');
    assertLoginAllowed('admin-2fa', t.sub, ip);
    const user = await this.prisma.user.findFirst({ where: { id: t.sub, isActive: true }, include: { role: true, company: true } });
    if (!user || user.tokenVersion !== t.tv || !user.totpEnabledAt) throw new UnauthorizedException('انتهت مهلة الدخول — أدخل كلمة المرور من جديد');
    const update = checkLoginCode(user, dto.code);
    if (!update) {
      loginFailed('admin-2fa', t.sub, ip);
      await this.audit.record({ companyId: user.companyId, userId: user.id, userName: user.name, action: 'auth.login_failed', label: 'محاولة دخول فاشلة (رمز التحقق الثنائي خاطئ)', entity: 'user', entityId: user.id, entityName: user.name, ip });
      throw new UnauthorizedException('رمز التحقق غير صحيح');
    }
    loginSucceeded('admin-2fa', t.sub);
    await this.prisma.user.update({ where: { id: user.id }, data: update });
    if (update.totpRecovery) {
      await this.audit.record({ companyId: user.companyId, userId: user.id, userName: user.name, action: 'auth.recovery_code', label: `دخول برمز استرداد (متبقٍ ${update.totpRecovery.length})`, entity: 'user', entityId: user.id, entityName: user.name, ip });
    }
    return this.completeLogin(user, ip);
  }

  private async completeLogin(user: TokenUser & { name: string; role: { permissions: string[] }; company: { twoFactorPolicy: string } }, ip: string | null) {
    const permissions = normalizePermissions(user.role.permissions);
    const token = this.tokenFor(user, permissions, user.company.twoFactorPolicy);
    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    await this.audit.record({ companyId: user.companyId, userId: user.id, userName: user.name, action: 'auth.login', label: 'تسجيل دخول للوحة التحكم', entity: 'user', entityId: user.id, entityName: user.name, ip });
    return { token, ...(await this.sessionOf(user.id)) };
  }

  /** رمز الدخول بقيود الحساب الحالية: كلمة مرور مؤقتة، وتحقق ثنائي إلزامي لم يُفعَّل */
  private tokenFor(u: TokenUser, permissions: string[], policy: string) {
    const tfs = !u.totpEnabledAt && tfaRequired(policy, permissions);
    return signJwt({ sub: u.id, companyId: u.companyId, permissions, tv: u.tokenVersion, ...(u.mustChangePassword ? { mcp: true } : {}), ...(tfs ? { tfs: true } : {}) });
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
        twoFactor: {
          enabled: !!user.totpEnabledAt,
          required: tfaRequired(user.company.twoFactorPolicy, normalizePermissions(user.role.permissions)),
          recoveryLeft: user.totpRecovery.length,
        },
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

  // ───────────── التحقق الثنائي ─────────────

  /** البدء: سر جديد ورابط otpauth (يُعرض رمز QR في الواجهة)، ولا يُفعَّل قبل أول رمز صحيح */
  @Post('me/2fa/setup')
  @HttpCode(200)
  @UseGuards(AdminAuthGuard)
  async twoFactorSetup(@CurrentAdmin() admin: AdminContext) {
    if (admin.support) throw new ForbiddenException('هذا الإجراء غير متاح لفريق الدعم');
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: admin.userId }, include: { company: true } });
    if (u.totpEnabledAt) throw new BadRequestException('التحقق الثنائي مفعّل — أوقفه أولًا لإعادة الإعداد');
    const s = beginSetup(`زمام · ${u.company.name}`, u.email ?? u.name);
    await this.prisma.user.update({ where: { id: u.id }, data: { totpPending: s.pending } });
    return { secret: s.secret, uri: s.uri };
  }

  /** التفعيل بأول رمز من التطبيق: رموز الاسترداد تُعرض مرة واحدة، ورمز دخول جديد (الجلسات الأخرى تنتهي) */
  @Post('me/2fa/enable')
  @HttpCode(200)
  @UseGuards(AdminAuthGuard)
  async twoFactorEnable(@CurrentAdmin() admin: AdminContext, @Body() dto: TwoFactorCodeDto) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: admin.userId } });
    const done = finishSetup(u, dto.code);
    if (!done) throw new BadRequestException('الرمز غير صحيح — تأكد من وقت الجوال وأدخل الرمز الظاهر الآن');
    const r = await this.revokeAndReissue(admin, done.data);
    await this.audit.record({ companyId: u.companyId, userId: u.id, userName: u.name, action: 'auth.2fa_on', label: 'تفعيل التحقق الثنائي', entity: 'user', entityId: u.id, entityName: u.name });
    return { ...r, recoveryCodes: done.recoveryCodes };
  }

  /** الإيقاف بكلمة المرور، إلا إن كان إلزاميًا في المنشأة */
  @Post('me/2fa/disable')
  @HttpCode(200)
  @UseGuards(AdminAuthGuard)
  async twoFactorDisable(@CurrentAdmin() admin: AdminContext, @Body() dto: TwoFactorOffDto) {
    if (admin.support) throw new ForbiddenException('هذا الإجراء غير متاح لفريق الدعم');
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: admin.userId }, include: { company: true } });
    if (!verifyPassword(dto.password, u.passwordHash)) throw new BadRequestException('كلمة المرور غير صحيحة');
    if (tfaRequired(u.company.twoFactorPolicy, admin.permissions)) throw new BadRequestException('التحقق الثنائي إلزامي لحسابك في منشأتك ولا يمكن إيقافه');
    const r = await this.revokeAndReissue(admin, TFA_OFF);
    await this.audit.record({ companyId: u.companyId, userId: u.id, userName: u.name, action: 'auth.2fa_off', label: 'إيقاف التحقق الثنائي', entity: 'user', entityId: u.id, entityName: u.name });
    return r;
  }

  private async revokeAndReissue(admin: AdminContext, data: Prisma.UserUpdateInput) {
    const u = await this.prisma.user.update({ where: { id: admin.userId }, data: { ...data, tokenVersion: { increment: 1 } }, include: { company: true } });
    forgetUser(u.id);
    // الرمز الجديد يحمل قيود الحساب كما هي الآن (لا يُسقط قيد كلمة المرور المؤقتة أو التحقق الإلزامي)
    return { token: this.tokenFor(u, admin.permissions, u.company.twoFactorPolicy) };
  }
}
