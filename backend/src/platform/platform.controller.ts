import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  IsBoolean, IsDateString, IsEmail, IsIn, IsInt, IsOptional, IsString, Matches, Max, Min, MinLength, ValidateIf,
} from 'class-validator';
import type { Request } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { assertLoginAllowed, loginFailed, loginSucceeded } from '../auth/login-limit';
import { beginSetup, checkLoginCode, finishSetup, readTicket, TFA_OFF, tfaTicket } from '../auth/two-factor';
import { TwoFactorCodeDto, TwoFactorLoginDto } from '../auth/auth.controller';
import { AuditService } from '../audit/audit.service';
import { forgetCompany } from '../auth/access';
import { hashPassword, signJwt, verifyPassword } from '../auth/crypto';
import {
  CurrentPlatform, PLATFORM_ROLES, PlatformCtx, PlatformGuard, PlatformRole, PlatformRoles, ROLE_ABILITIES, ROLE_LABELS, forgetPlatformAdmin,
} from './platform.guard';

/**
 * لوحة المنصة: فريق مالك النظام يدير الشركات (العملاء) — إنشاء، إيقاف، الباقة والحدود، كلمة مرور المدير، الفريق.
 * دخولها منفصل تمامًا عن دخول الشركات، ولا تفتح بيانات تشغيل أي شركة.
 */

/**
 * أول مالك للمنصة عند التشغيل إن لم يوجد:
 *  - الإنتاج: PLATFORM_ADMIN_EMAIL + PLATFORM_ADMIN_PASSWORD فقط — حساب مستقل عن أي منشأة،
 *    كلمة مروره مؤقتة يغيّرها عند أول دخول ثم يعدّ التحقق الثنائي. بدونهما لا يُنشأ مالك.
 *  - التطوير المحلي: إن غابا يُنسخ مدير المنشأة الأولى (admin@pos.local) للتجربة.
 */
@Injectable()
export class PlatformBootstrap implements OnModuleInit {
  private readonly log = new Logger('Platform');
  constructor(private readonly prisma: PrismaService) {}
  async onModuleInit() {
    if (await this.prisma.platformAdmin.count()) return;
    const email = process.env.PLATFORM_ADMIN_EMAIL?.trim().toLowerCase();
    const password = process.env.PLATFORM_ADMIN_PASSWORD;
    if (email && password) {
      if (password.length < 10) {
        this.log.error('PLATFORM_ADMIN_PASSWORD must be at least 10 characters — platform owner NOT created');
        return;
      }
      await this.prisma.platformAdmin.create({ data: { name: 'مالك المنصة', email, passwordHash: hashPassword(password), role: 'OWNER', mustChangePassword: true } });
      this.log.warn(`Platform owner created: ${email} — temporary password, change it at first login, then remove PLATFORM_ADMIN_PASSWORD`);
      return;
    }
    if (process.env.NODE_ENV === 'production') {
      this.log.error('No platform owner exists. Set PLATFORM_ADMIN_EMAIL and PLATFORM_ADMIN_PASSWORD, then restart.');
      return;
    }
    const fromEmail = (process.env.INITIAL_ADMIN_EMAIL ?? 'admin@pos.local').trim().toLowerCase();
    // مدير المنشأة قد يُنشأ في نفس التشغيل (AdminBootstrap) — ننتظر لحظة
    for (let i = 0; i < 10; i++) {
      const u = await this.prisma.user.findFirst({ where: { email: fromEmail, passwordHash: { not: null } }, orderBy: { createdAt: 'asc' } });
      if (u) {
        await this.prisma.platformAdmin.create({ data: { name: u.name, email: fromEmail, passwordHash: u.passwordHash!, role: 'OWNER' } });
        this.log.warn(`Platform owner created from company admin: ${fromEmail} (same password)`);
        return;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

class LoginDto {
  @IsEmail() email: string;
  @IsString() @MinLength(1) password: string;
}

class CreateCompanyDto {
  @IsString() @MinLength(2) name: string;
  @IsOptional() @IsString() nameEn?: string;
  @IsOptional() @Matches(/^3\d{13}3$/, { message: 'الرقم الضريبي 15 رقمًا يبدأ وينتهي بـ 3' }) vatNumber?: string;
  @IsOptional() @IsString() crNumber?: string;
  @IsString() @MinLength(2) adminName: string;
  @IsEmail() adminEmail: string;
  @IsString() @MinLength(10, { message: 'كلمة مرور المدير 10 أحرف على الأقل' }) adminPassword: string;
  @IsOptional() @IsString() branchName?: string;
  @IsOptional() @IsString() planCode?: string;
  @IsOptional() @IsInt() @Min(1) @Max(10000) maxBranches?: number;
  @IsOptional() @IsInt() @Min(1) @Max(100000) maxDevices?: number;
  @IsOptional() @IsInt() @Min(1) @Max(100000) maxUsers?: number;
  @IsOptional() @IsDateString() subscriptionEndsAt?: string;
  @IsOptional() @IsString() platformNotes?: string;
}

class UpdateCompanyDto {
  @IsOptional() @IsString() @MinLength(2) name?: string;
  @IsOptional() @IsIn(['ACTIVE', 'SUSPENDED']) status?: 'ACTIVE' | 'SUSPENDED';
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() planCode?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(1) maxBranches?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(1) maxDevices?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(1) maxUsers?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsDateString() subscriptionEndsAt?: string | null;
  @IsOptional() @IsString() platformNotes?: string | null;
  /** تحويل شركة تجريبية إلى اشتراك فعلي */
  @IsOptional() @IsBoolean() isDemo?: boolean;
}

class ResetPasswordDto {
  @IsString() @MinLength(10, { message: 'كلمة المرور 10 أحرف على الأقل' }) password: string;
}

class ChangeOwnPasswordDto {
  @IsString() current: string;
  @IsString() @MinLength(10, { message: 'كلمة المرور 10 أحرف على الأقل' }) next: string;
}

class MemberDto {
  @IsString() @MinLength(2) name: string;
  @IsEmail() email: string;
  @IsOptional() @IsString() phone?: string;
  @IsIn(PLATFORM_ROLES as unknown as string[]) role: PlatformRole;
  @IsOptional() @IsString() @MinLength(10, { message: 'كلمة المرور 10 أحرف على الأقل' }) password?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  /** فقد العضو جواله: يُلغى التحقق الثنائي ويُعيد إعداده عند الدخول التالي */
  @IsOptional() @IsBoolean() resetTwoFactor?: boolean;
}

/**
 * رمز دخول المنصة بقيود الحساب الحالية: كلمة مرور مؤقتة تُغيَّر أولًا (mcp)،
 * ثم التحقق الثنائي الإلزامي لكل الفريق (tfs) — قبلهما لا يُتاح إلا تغييرهما.
 */
const platformToken = (a: { id: string; tokenVersion: number; totpEnabledAt: Date | null; mustChangePassword: boolean }) =>
  signJwt({
    sub: a.id, companyId: '', permissions: [], scope: 'platform', tv: a.tokenVersion,
    ...(a.mustChangePassword ? { mcp: true } : {}), ...(a.totpEnabledAt ? {} : { tfs: true }),
  }, 8);

const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000);

@Controller('platform')
export class PlatformController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  // ───────────── الدخول والحساب ─────────────

  @Post('auth/login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Req() req: Request) {
    const ip = req.ip ?? null;
    assertLoginAllowed('platform', dto.email, ip);
    const a = await this.prisma.platformAdmin.findUnique({ where: { email: dto.email.toLowerCase() } });
    if (!a?.isActive || !verifyPassword(dto.password, a.passwordHash)) {
      loginFailed('platform', dto.email, ip);
      throw new UnauthorizedException('البريد أو كلمة المرور غير صحيحة');
    }
    loginSucceeded('platform', dto.email);
    if (a.totpEnabledAt) return { twoFactor: true, ticket: tfaTicket('platform', a.id, a.tokenVersion) };
    await this.prisma.platformAdmin.update({ where: { id: a.id }, data: { lastLoginAt: new Date() } });
    return { token: platformToken(a), admin: this.meOf(a) };
  }

  /** الخطوة الثانية: رمز التطبيق أو رمز استرداد */
  @Post('auth/login/2fa')
  @HttpCode(200)
  async loginTwoFactor(@Body() dto: TwoFactorLoginDto, @Req() req: Request) {
    const ip = req.ip ?? null;
    const t = readTicket('platform', dto.ticket);
    if (!t) throw new UnauthorizedException('انتهت مهلة الدخول — أدخل كلمة المرور من جديد');
    assertLoginAllowed('platform-2fa', t.sub, ip);
    const a = await this.prisma.platformAdmin.findUnique({ where: { id: t.sub } });
    if (!a?.isActive || a.tokenVersion !== t.tv || !a.totpEnabledAt) throw new UnauthorizedException('انتهت مهلة الدخول — أدخل كلمة المرور من جديد');
    const update = checkLoginCode(a, dto.code);
    if (!update) {
      loginFailed('platform-2fa', t.sub, ip);
      throw new UnauthorizedException('رمز التحقق غير صحيح');
    }
    loginSucceeded('platform-2fa', t.sub);
    await this.prisma.platformAdmin.update({ where: { id: a.id }, data: { ...update, lastLoginAt: new Date() } });
    return { token: platformToken(a), admin: this.meOf(a) };
  }

  private meOf(a: { name: string; email: string; role: string; mustChangePassword?: boolean; totpEnabledAt?: Date | null; totpRecovery?: string[] }) {
    const role = a.role as PlatformRole;
    return {
      name: a.name, email: a.email, role, roleLabel: ROLE_LABELS[role], abilities: ROLE_ABILITIES[role] ?? [],
      mustChangePassword: !!a.mustChangePassword,
      twoFactor: { enabled: !!a.totpEnabledAt, required: true, recoveryLeft: a.totpRecovery?.length ?? 0 },
    };
  }

  @UseGuards(PlatformGuard)
  @Post('me/2fa/setup')
  @HttpCode(200)
  async twoFactorSetup(@CurrentPlatform() p: PlatformCtx) {
    const a = await this.prisma.platformAdmin.findUniqueOrThrow({ where: { id: p.adminId } });
    if (a.totpEnabledAt) throw new BadRequestException('التحقق الثنائي مفعّل — اطلب من مالك المنصة إعادة ضبطه لإعادة الإعداد');
    const s = beginSetup('زمام · إدارة المنصة', a.email);
    await this.prisma.platformAdmin.update({ where: { id: a.id }, data: { totpPending: s.pending } });
    return { secret: s.secret, uri: s.uri };
  }

  /** التفعيل بأول رمز: رموز الاسترداد مرة واحدة، ورمز دخول جديد (تنتهي الجلسات الأخرى) */
  @UseGuards(PlatformGuard)
  @Post('me/2fa/enable')
  @HttpCode(200)
  async twoFactorEnable(@CurrentPlatform() p: PlatformCtx, @Body() dto: TwoFactorCodeDto) {
    const a = await this.prisma.platformAdmin.findUniqueOrThrow({ where: { id: p.adminId } });
    const done = finishSetup(a, dto.code);
    if (!done) throw new BadRequestException('الرمز غير صحيح — تأكد من وقت الجوال وأدخل الرمز الظاهر الآن');
    const u = await this.prisma.platformAdmin.update({ where: { id: a.id }, data: { ...done.data, tokenVersion: { increment: 1 } } });
    forgetPlatformAdmin(a.id);
    return { token: platformToken(u), admin: this.meOf(u), recoveryCodes: done.recoveryCodes };
  }

  @UseGuards(PlatformGuard)
  @Get('me')
  async me(@CurrentPlatform() p: PlatformCtx) {
    return this.meOf(await this.prisma.platformAdmin.findUniqueOrThrow({ where: { id: p.adminId } }));
  }

  @UseGuards(PlatformGuard)
  @Put('me/password')
  async changePassword(@CurrentPlatform() p: PlatformCtx, @Body() dto: ChangeOwnPasswordDto) {
    const a = await this.prisma.platformAdmin.findUniqueOrThrow({ where: { id: p.adminId } });
    if (!verifyPassword(dto.current, a.passwordHash)) throw new BadRequestException('كلمة المرور الحالية غير صحيحة');
    if (dto.current === dto.next) throw new BadRequestException('اختر كلمة مرور جديدة غير الحالية');
    const u = await this.prisma.platformAdmin.update({ where: { id: a.id }, data: { passwordHash: hashPassword(dto.next), mustChangePassword: false, tokenVersion: { increment: 1 } } });
    forgetPlatformAdmin(a.id);
    return { token: platformToken(u), admin: this.meOf(u) };
  }

  // ───────────── الشركات وملخص استخدامها ─────────────

  @UseGuards(PlatformGuard)
  @Get('companies')
  async companies() {
    const since = daysAgo(30);
    const dayStart = new Date(new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10) + 'T00:00:00+03:00');
    const [companies, branches, devices, users, orders, ordersToday, lastOrders, rejected, errors, tickets] = await Promise.all([
      this.prisma.company.findMany({ orderBy: { createdAt: 'desc' }, include: { planRef: { select: { name: true } } } }),
      this.prisma.branch.groupBy({ by: ['companyId'], where: { isActive: true }, _count: true }),
      this.prisma.$queryRaw<{ companyId: string; total: number; active: number; online: number; silent: number; pending: number; oldestPending: Date | null; lastSync: Date | null }[]>`
        SELECT b."companyId", COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE d."apiTokenHash" IS NOT NULL)::int AS active,
          COUNT(*) FILTER (WHERE d."lastSeenAt" > now() - interval '15 minutes')::int AS online,
          COUNT(*) FILTER (WHERE d."apiTokenHash" IS NOT NULL AND (d."lastSeenAt" IS NULL OR d."lastSeenAt" < now() - interval '24 hours'))::int AS silent,
          COALESCE(SUM(d."pendingCount"), 0)::int AS pending,
          MIN(d."oldestPendingAt") AS "oldestPending",
          MAX(d."lastSyncAt") AS "lastSync"
        FROM "Device" d JOIN "Branch" b ON b.id = d."branchId" WHERE d.type = 'CASHIER' GROUP BY b."companyId"`,
      // مستخدمو لوحة التحكم (من لديه كلمة مرور) — هم من يُحسبون في حد الباقة
      this.prisma.user.groupBy({ by: ['companyId'], where: { isActive: true, passwordHash: { not: null } }, _count: true, _max: { lastLoginAt: true } }),
      this.prisma.order.groupBy({ by: ['companyId'], where: { status: 'PAID', createdAt: { gte: since } }, _count: true, _sum: { total: true } }),
      this.prisma.order.groupBy({ by: ['companyId'], where: { status: 'PAID', createdAt: { gte: dayStart } }, _count: true }),
      this.prisma.order.groupBy({ by: ['companyId'], _max: { createdAt: true } }),
      this.prisma.zatcaDocument.groupBy({ by: ['companyId'], where: { status: { in: ['REJECTED', 'FAILED'] }, createdAt: { gte: daysAgo(7) } }, _count: true }),
      this.prisma.errorLog.groupBy({ by: ['companyId'], where: { resolvedAt: null, lastAt: { gte: daysAgo(7) } }, _count: true }),
      this.prisma.supportTicket.groupBy({ by: ['companyId'], where: { status: { in: ['NEW', 'OPEN', 'WAITING'] } }, _count: true }),
    ]);
    // استثناءات الخصائص السارية (شارة «مخصّصة» وتنبيه قرب انتهاء الإضافة)
    const overrides = await this.prisma.companyFeature.findMany({
      where: { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      select: { companyId: true, feature: true, mode: true, expiresAt: true },
    });
    const owners = await this.prisma.user.findMany({
      where: { role: { permissions: { has: '*' } }, passwordHash: { not: null } },
      orderBy: { createdAt: 'asc' }, select: { companyId: true, name: true, email: true },
    });
    const by = <T extends { companyId: string | null }>(arr: T[], id: string) => arr.find((x) => x.companyId === id);
    return companies.map((c) => {
      const dev = by(devices, c.id) ?? { total: 0, active: 0, online: 0, silent: 0, pending: 0, oldestPending: null, lastSync: null };
      const u = by(users, c.id);
      const o = by(orders, c.id);
      const lastOrderAt = by(lastOrders, c.id)?._max.createdAt ?? null;
      const zatcaRejected7 = by(rejected, c.id)?._count ?? 0;
      const errors7 = by(errors, c.id)?._count ?? 0;
      // تنبيهات تستدعي المتابعة
      const flags: string[] = [];
      if (dev.silent > 0) flags.push(`${dev.silent} جهاز لم يتصل منذ أكثر من يوم`);
      if (dev.pending > 0 && dev.oldestPending && Date.now() - +dev.oldestPending > 3600_000) flags.push(`${dev.pending} طلب معلّق على الأجهزة`);
      if (zatcaRejected7 > 0) flags.push(`${zatcaRejected7} فاتورة مرفوضة أو متعثرة (7 أيام)`);
      if (errors7 > 0) flags.push(`${errors7} خطأ مرصود (7 أيام)`);
      if (c.status === 'ACTIVE' && dev.active > 0 && (!lastOrderAt || Date.now() - +lastOrderAt > 3 * 86400_000)) flags.push('لا مبيعات منذ 3 أيام');
      const ov = overrides.filter((x) => x.companyId === c.id);
      const ending = ov.filter((x) => x.mode === 'ADD' && x.expiresAt && +x.expiresAt - Date.now() < 7 * 86400_000);
      if (ending.length) flags.push(`${ending.length} خاصية إضافية تنتهي خلال 7 أيام`);
      if (c.subscriptionEndsAt && +c.subscriptionEndsAt - Date.now() < 14 * 86400_000) flags.push(+c.subscriptionEndsAt < Date.now() ? 'الاشتراك منتهٍ' : 'الاشتراك ينتهي قريبًا');
      return {
        id: c.id, name: c.name, nameEn: c.nameEn, vatNumber: c.vatNumber, crNumber: c.crNumber, logoUrl: c.logoUrl,
        status: c.status, isDemo: c.isDemo, plan: c.planRef?.name ?? c.plan, planCode: c.planCode,
        maxBranches: c.maxBranches, maxDevices: c.maxDevices, maxUsers: c.maxUsers,
        subscriptionEndsAt: c.subscriptionEndsAt, platformNotes: c.platformNotes, zatcaMode: c.zatcaMode, createdAt: c.createdAt,
        owner: owners.find((x) => x.companyId === c.id) ?? null,
        branches: by(branches, c.id)?._count ?? 0,
        devices: dev,
        users: u?._count ?? 0,
        lastLoginAt: u?._max.lastLoginAt ?? null,
        orders30: o?._count ?? 0,
        sales30: o?._sum.total ?? 0,
        ordersToday: by(ordersToday, c.id)?._count ?? 0,
        lastOrderAt,
        zatcaRejected7, errors7,
        openTickets: by(tickets, c.id)?._count ?? 0,
        overrides: ov.map((x) => ({ feature: x.feature, mode: x.mode, expiresAt: x.expiresAt })),
        flags,
      };
    });
  }

  /** تفاصيل شركة للمتابعة: الفروع والأجهزة وحالة مزامنتها، المستخدمون وآخر دخول، المبيعات اليومية، الأخطاء */
  @UseGuards(PlatformGuard)
  @Get('companies/:id')
  async detail(@Param('id', ParseUUIDPipe) id: string) {
    const c = await this.prisma.company.findUnique({ where: { id }, include: { planRef: true } });
    if (!c) throw new NotFoundException();
    const [branches, users, daily, errors, tickets] = await Promise.all([
      this.prisma.branch.findMany({
        where: { companyId: id }, orderBy: { createdAt: 'asc' },
        select: {
          id: true, name: true, isActive: true,
          devices: {
            where: { type: 'CASHIER' }, orderBy: { createdAt: 'asc' },
            select: { id: true, name: true, apiTokenHash: true, lastSeenAt: true, lastSyncAt: true, pendingCount: true, oldestPendingAt: true, zatcaStatus: true },
          },
        },
      }),
      this.prisma.user.findMany({
        where: { companyId: id, isSystem: false }, orderBy: [{ isActive: 'desc' }, { lastLoginAt: 'desc' }],
        select: { id: true, name: true, email: true, isActive: true, lastLoginAt: true, passwordHash: true, pinHash: true, pinSealed: true, role: { select: { name: true } } },
      }),
      this.prisma.$queryRaw<{ day: string; orders: number; sales: number }[]>`
        SELECT to_char(("createdAt" AT TIME ZONE 'Asia/Riyadh')::date, 'YYYY-MM-DD') AS day, COUNT(*)::int AS orders, COALESCE(SUM(total), 0)::int AS sales
        FROM "Order" WHERE "companyId" = ${id}::uuid AND status = 'PAID' AND "createdAt" > now() - interval '14 days'
        GROUP BY 1 ORDER BY 1`,
      this.prisma.errorLog.findMany({ where: { companyId: id }, orderBy: { lastAt: 'desc' }, take: 20 }),
      this.prisma.supportTicket.findMany({ where: { companyId: id }, orderBy: { updatedAt: 'desc' }, take: 10, select: { id: true, number: true, subject: true, status: true, updatedAt: true } }),
    ]);
    return {
      id: c.id, name: c.name, status: c.status, isDemo: c.isDemo, plan: c.planRef?.name ?? c.plan, createdAt: c.createdAt,
      branches: branches.map((b) => ({ ...b, devices: b.devices.map(({ apiTokenHash, ...d }) => ({ ...d, linked: !!apiTokenHash })) })),
      users: users.map(({ passwordHash, pinHash, pinSealed, role, ...u }) => ({ ...u, role: role.name, dashboard: !!passwordHash, cashier: !!pinHash || !!pinSealed })),
      daily, errors, tickets,
    };
  }

  /** شركة جديدة: المنشأة + الفرع الرئيسي + أدوار جاهزة + مدير بكلمة مرور */
  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER', 'MANAGER')
  @Post('companies')
  async create(@Body() dto: CreateCompanyDto) {
    const email = dto.adminEmail.trim().toLowerCase();
    if (await this.prisma.user.findFirst({ where: { email } })) throw new BadRequestException('هذا البريد مستخدم في منشأة أخرى');
    const plan = dto.planCode ? await this.prisma.plan.findUnique({ where: { code: dto.planCode } }) : null;
    if (dto.planCode && !plan) throw new BadRequestException('الباقة غير موجودة');
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.company.create({ data: {
        name: dto.name.trim(), nameEn: dto.nameEn?.trim() || null, vatNumber: dto.vatNumber || null, crNumber: dto.crNumber || null,
        zatcaMode: 'OFF', planCode: plan?.code ?? null, plan: plan?.name ?? null,
        maxBranches: dto.maxBranches ?? plan?.maxBranches ?? null, maxDevices: dto.maxDevices ?? plan?.maxDevices ?? null, maxUsers: dto.maxUsers ?? plan?.maxUsers ?? null,
        subscriptionEndsAt: dto.subscriptionEndsAt ? new Date(dto.subscriptionEndsAt) : null, platformNotes: dto.platformNotes || null,
      } });
      await tx.branch.create({ data: { companyId: c.id, name: dto.branchName?.trim() || 'الفرع الرئيسي' } });
      const owner = await tx.role.create({ data: { companyId: c.id, name: 'مدير النظام', permissions: ['*'] } });
      await tx.role.create({ data: { companyId: c.id, name: 'كاشير', permissions: ['orders.create', 'orders.pay', 'shift.open', 'shift.close'] } });
      // كلمة وضعها فريق المنصة: يغيّرها مدير المنشأة عند أول دخول
      await tx.user.create({ data: { companyId: c.id, roleId: owner.id, name: dto.adminName.trim(), email, passwordHash: hashPassword(dto.adminPassword), mustChangePassword: true } });
      return { id: c.id, name: c.name };
    });
  }

  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER', 'MANAGER')
  @Put('companies/:id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCompanyDto) {
    if (!(await this.prisma.company.findUnique({ where: { id } }))) throw new NotFoundException();
    let planData = {};
    if (dto.planCode !== undefined) {
      const plan = dto.planCode ? await this.prisma.plan.findUnique({ where: { code: dto.planCode } }) : null;
      if (dto.planCode && !plan) throw new BadRequestException('الباقة غير موجودة');
      planData = { planCode: plan?.code ?? null, plan: plan?.name ?? null };
    }
    const c = await this.prisma.company.update({ where: { id }, data: {
      ...planData,
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.status !== undefined ? { status: dto.status } : {}),
      ...(dto.maxBranches !== undefined ? { maxBranches: dto.maxBranches } : {}),
      ...(dto.maxDevices !== undefined ? { maxDevices: dto.maxDevices } : {}),
      ...(dto.maxUsers !== undefined ? { maxUsers: dto.maxUsers } : {}),
      ...(dto.subscriptionEndsAt !== undefined ? { subscriptionEndsAt: dto.subscriptionEndsAt ? new Date(dto.subscriptionEndsAt) : null } : {}),
      ...(dto.platformNotes !== undefined ? { platformNotes: dto.platformNotes || null } : {}),
      ...(dto.isDemo !== undefined ? { isDemo: dto.isDemo } : {}),
    } });
    forgetCompany(id);
    return { id: c.id, status: c.status };
  }

  /** دعم فني: كلمة مرور جديدة لمدير الشركة (أول مستخدم بصلاحية كاملة) */
  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER', 'MANAGER')
  @Post('companies/:id/reset-owner-password')
  @HttpCode(200)
  async resetOwner(@CurrentPlatform() p: PlatformCtx, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ResetPasswordDto) {
    const owner = await this.prisma.user.findFirst({
      where: { companyId: id, role: { permissions: { has: '*' } }, email: { not: null } }, orderBy: { createdAt: 'asc' },
    });
    if (!owner) throw new NotFoundException('لا يوجد مدير بالبريد لهذه المنشأة');
    await this.prisma.user.update({ where: { id: owner.id }, data: { passwordHash: hashPassword(dto.password), mustChangePassword: true, isActive: true, tokenVersion: { increment: 1 } } });
    // يظهر للمنشأة في سجل التدقيق
    await this.audit.record({
      companyId: id, userId: null, userName: `${p.name} (فريق المنصة)`, action: 'platform.reset_password',
      label: 'فريق المنصة عيّن كلمة مرور جديدة لمدير المنشأة', entity: 'user', entityId: owner.id, entityName: owner.name,
    });
    return { email: owner.email, name: owner.name };
  }

  // ───────────── فريق المنصة ─────────────

  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER')
  @Get('team')
  async team() {
    const list = await this.prisma.platformAdmin.findMany({ orderBy: [{ isActive: 'desc' }, { createdAt: 'asc' }] });
    return list.map(({ passwordHash, tokenVersion, totpSecret, totpPending, totpRecovery, totpLastStep, totpEnabledAt, ...a }) => ({
      ...a, roleLabel: ROLE_LABELS[a.role as PlatformRole], twoFactor: !!totpEnabledAt,
    }));
  }

  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER')
  @Post('team')
  async addMember(@Body() dto: MemberDto) {
    const email = dto.email.trim().toLowerCase();
    if (await this.prisma.platformAdmin.findUnique({ where: { email } })) throw new BadRequestException('هذا البريد مسجّل في الفريق');
    if (!dto.password) throw new BadRequestException('كلمة المرور مطلوبة للعضو الجديد');
    const a = await this.prisma.platformAdmin.create({
      data: { name: dto.name.trim(), email, phone: dto.phone?.trim() || null, role: dto.role, passwordHash: hashPassword(dto.password), mustChangePassword: true },
    });
    return { id: a.id };
  }

  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER')
  @Put('team/:id')
  async updateMember(@CurrentPlatform() p: PlatformCtx, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MemberDto) {
    const a = await this.prisma.platformAdmin.findUnique({ where: { id } });
    if (!a) throw new NotFoundException();
    const email = dto.email.trim().toLowerCase();
    if (email !== a.email && (await this.prisma.platformAdmin.findUnique({ where: { email } }))) throw new BadRequestException('هذا البريد مسجّل في الفريق');
    // لا تُغلق المنصة على نفسها: يبقى مالك نشط واحد على الأقل
    const losesOwner = a.role === 'OWNER' && a.isActive && (dto.role !== 'OWNER' || dto.isActive === false);
    if (losesOwner && (await this.prisma.platformAdmin.count({ where: { role: 'OWNER', isActive: true } })) <= 1) {
      throw new BadRequestException('يجب أن يبقى مالك نشط واحد على الأقل');
    }
    if (id === p.adminId && dto.isActive === false) throw new ForbiddenException('لا يمكنك إيقاف حسابك');
    const resetTfa = !!dto.resetTwoFactor && !!a.totpEnabledAt;
    const revoke = !!dto.password || resetTfa || dto.isActive === false || dto.role !== a.role;
    await this.prisma.platformAdmin.update({
      where: { id },
      data: {
        name: dto.name.trim(), email, phone: dto.phone?.trim() || null, role: dto.role, isActive: dto.isActive ?? a.isActive,
        ...(dto.password ? { passwordHash: hashPassword(dto.password), mustChangePassword: id !== p.adminId } : {}),
        ...(resetTfa ? TFA_OFF : {}),
        ...(revoke && id !== p.adminId ? { tokenVersion: { increment: 1 } } : {}),
      },
    });
    forgetPlatformAdmin(id);
    return { id };
  }
}
