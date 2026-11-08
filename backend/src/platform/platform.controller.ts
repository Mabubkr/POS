import {
  BadRequestException,
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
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
  UnauthorizedException,
  UseGuards,
  createParamDecorator,
} from '@nestjs/common';
import {
  IsBoolean, IsDateString, IsEmail, IsIn, IsInt, IsOptional, IsString, Matches, Max, Min, MinLength, ValidateIf,
} from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { forgetCompanyStatus } from '../auth/admin-auth.guard';
import { hashPassword, signJwt, verifyJwt, verifyPassword } from '../auth/crypto';

/**
 * لوحة المنصة: مالك النظام يدير الشركات (العملاء) — إنشاء، إيقاف، حدود الباقة، كلمة مرور المدير.
 * دخولها منفصل تمامًا عن دخول الشركات، ولا تفتح بيانات أي شركة (المبيعات والمنيو…).
 */

interface PlatformCtx { adminId: string }

@Injectable()
export class PlatformGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest();
    const auth: string | undefined = req.headers['authorization'];
    const claims = auth?.startsWith('Bearer ') ? verifyJwt(auth.slice(7)) : null;
    if (!claims || claims.scope !== 'platform') throw new UnauthorizedException('Login required');
    const admin = await this.prisma.platformAdmin.findUnique({ where: { id: claims.sub } });
    if (!admin?.isActive) throw new UnauthorizedException('Login required');
    req.platform = { adminId: admin.id } satisfies PlatformCtx;
    return true;
  }
}
const CurrentPlatform = createParamDecorator((_: unknown, ctx: ExecutionContext): PlatformCtx => ctx.switchToHttp().getRequest().platform);

/**
 * أول مالك للمنصة عند التشغيل إن لم يوجد:
 *  1) PLATFORM_ADMIN_EMAIL + PLATFORM_ADMIN_PASSWORD من متغيرات البيئة، أو
 *  2) مدير المنشأة الأولى (INITIAL_ADMIN_EMAIL أو admin@pos.local محليًا) بنفس كلمة مروره.
 */
@Injectable()
export class PlatformBootstrap implements OnModuleInit {
  private readonly log = new Logger('Platform');
  constructor(private readonly prisma: PrismaService) {}
  async onModuleInit() {
    if (await this.prisma.platformAdmin.count()) return;
    const email = process.env.PLATFORM_ADMIN_EMAIL?.trim().toLowerCase();
    const password = process.env.PLATFORM_ADMIN_PASSWORD;
    if (email && password && password.length >= 10) {
      await this.prisma.platformAdmin.create({ data: { name: 'مالك المنصة', email, passwordHash: hashPassword(password) } });
      this.log.warn(`Platform owner created: ${email}`);
      return;
    }
    const fromEmail = (process.env.INITIAL_ADMIN_EMAIL ?? (process.env.NODE_ENV === 'production' ? '' : 'admin@pos.local')).trim().toLowerCase();
    if (!fromEmail) return;
    // مدير المنشأة قد يُنشأ في نفس التشغيل (AdminBootstrap) — ننتظر لحظة
    for (let i = 0; i < 10; i++) {
      const u = await this.prisma.user.findFirst({ where: { email: fromEmail, passwordHash: { not: null } }, orderBy: { createdAt: 'asc' } });
      if (u) {
        await this.prisma.platformAdmin.create({ data: { name: u.name, email: fromEmail, passwordHash: u.passwordHash! } });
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
  @IsOptional() @IsString() plan?: string;
  @IsOptional() @IsInt() @Min(1) @Max(10000) maxBranches?: number;
  @IsOptional() @IsInt() @Min(1) @Max(100000) maxDevices?: number;
  @IsOptional() @IsDateString() subscriptionEndsAt?: string;
  @IsOptional() @IsString() platformNotes?: string;
}

class UpdateCompanyDto {
  @IsOptional() @IsString() @MinLength(2) name?: string;
  @IsOptional() @IsIn(['ACTIVE', 'SUSPENDED']) status?: 'ACTIVE' | 'SUSPENDED';
  @IsOptional() @IsString() plan?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(1) maxBranches?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(1) maxDevices?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsDateString() subscriptionEndsAt?: string | null;
  @IsOptional() @IsString() platformNotes?: string | null;
}

class ResetPasswordDto {
  @IsString() @MinLength(10, { message: 'كلمة المرور 10 أحرف على الأقل' }) password: string;
  @IsOptional() @IsBoolean() keepEmail?: boolean;
}

class ChangeOwnPasswordDto {
  @IsString() current: string;
  @IsString() @MinLength(10, { message: 'كلمة المرور 10 أحرف على الأقل' }) next: string;
}

@Controller('platform')
export class PlatformController {
  constructor(private readonly prisma: PrismaService) {}

  @Post('auth/login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto) {
    const a = await this.prisma.platformAdmin.findUnique({ where: { email: dto.email.toLowerCase() } });
    if (!a?.isActive || !verifyPassword(dto.password, a.passwordHash)) throw new UnauthorizedException('البريد أو كلمة المرور غير صحيحة');
    await this.prisma.platformAdmin.update({ where: { id: a.id }, data: { lastLoginAt: new Date() } });
    return { token: signJwt({ sub: a.id, companyId: '', permissions: [], scope: 'platform' }, 8), admin: { name: a.name, email: a.email } };
  }

  @UseGuards(PlatformGuard)
  @Get('me')
  async me(@CurrentPlatform() p: PlatformCtx) {
    const a = await this.prisma.platformAdmin.findUniqueOrThrow({ where: { id: p.adminId } });
    return { name: a.name, email: a.email };
  }

  @UseGuards(PlatformGuard)
  @Put('me/password')
  async changePassword(@CurrentPlatform() p: PlatformCtx, @Body() dto: ChangeOwnPasswordDto) {
    const a = await this.prisma.platformAdmin.findUniqueOrThrow({ where: { id: p.adminId } });
    if (!verifyPassword(dto.current, a.passwordHash)) throw new BadRequestException('كلمة المرور الحالية غير صحيحة');
    await this.prisma.platformAdmin.update({ where: { id: a.id }, data: { passwordHash: hashPassword(dto.next) } });
    return { ok: true };
  }

  /** الشركات مع مؤشرات الاستخدام */
  @UseGuards(PlatformGuard)
  @Get('companies')
  async companies() {
    const since = new Date(Date.now() - 30 * 86400_000);
    const [companies, branches, devices, users, orders, lastOrders] = await Promise.all([
      this.prisma.company.findMany({ orderBy: { createdAt: 'desc' } }),
      this.prisma.branch.groupBy({ by: ['companyId'], where: { isActive: true }, _count: true }),
      this.prisma.$queryRaw<{ companyId: string; total: number; active: number; online: number }[]>`
        SELECT b."companyId", COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE d."apiTokenHash" IS NOT NULL)::int AS active,
          COUNT(*) FILTER (WHERE d."lastSeenAt" > now() - interval '15 minutes')::int AS online
        FROM "Device" d JOIN "Branch" b ON b.id = d."branchId" WHERE d.type = 'CASHIER' GROUP BY b."companyId"`,
      this.prisma.user.groupBy({ by: ['companyId'], where: { isActive: true }, _count: true }),
      this.prisma.order.groupBy({ by: ['companyId'], where: { status: 'PAID', createdAt: { gte: since } }, _count: true, _sum: { total: true } }),
      this.prisma.order.groupBy({ by: ['companyId'], _max: { createdAt: true } }),
    ]);
    const owners = await this.prisma.user.findMany({
      where: { role: { permissions: { has: '*' } }, passwordHash: { not: null } },
      orderBy: { createdAt: 'asc' }, select: { companyId: true, name: true, email: true },
    });
    return companies.map((c) => ({
      id: c.id, name: c.name, nameEn: c.nameEn, vatNumber: c.vatNumber, crNumber: c.crNumber, logoUrl: c.logoUrl,
      status: c.status, plan: c.plan, maxBranches: c.maxBranches, maxDevices: c.maxDevices,
      subscriptionEndsAt: c.subscriptionEndsAt, platformNotes: c.platformNotes, zatcaMode: c.zatcaMode, createdAt: c.createdAt,
      owner: owners.find((o) => o.companyId === c.id) ?? null,
      branches: branches.find((x) => x.companyId === c.id)?._count ?? 0,
      devices: devices.find((x) => x.companyId === c.id) ?? { total: 0, active: 0, online: 0 },
      users: users.find((x) => x.companyId === c.id)?._count ?? 0,
      orders30: orders.find((x) => x.companyId === c.id)?._count ?? 0,
      sales30: orders.find((x) => x.companyId === c.id)?._sum.total ?? 0,
      lastOrderAt: lastOrders.find((x) => x.companyId === c.id)?._max.createdAt ?? null,
    }));
  }

  /** شركة جديدة: المنشأة + الفرع الرئيسي + أدوار جاهزة + مدير بكلمة مرور */
  @UseGuards(PlatformGuard)
  @Post('companies')
  async create(@Body() dto: CreateCompanyDto) {
    const email = dto.adminEmail.trim().toLowerCase();
    if (await this.prisma.user.findFirst({ where: { email } })) throw new BadRequestException('هذا البريد مستخدم في منشأة أخرى');
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.company.create({ data: {
        name: dto.name.trim(), nameEn: dto.nameEn?.trim() || null, vatNumber: dto.vatNumber || null, crNumber: dto.crNumber || null,
        zatcaMode: 'OFF', plan: dto.plan?.trim() || null, maxBranches: dto.maxBranches ?? null, maxDevices: dto.maxDevices ?? null,
        subscriptionEndsAt: dto.subscriptionEndsAt ? new Date(dto.subscriptionEndsAt) : null, platformNotes: dto.platformNotes || null,
      } });
      await tx.branch.create({ data: { companyId: c.id, name: dto.branchName?.trim() || 'الفرع الرئيسي' } });
      const owner = await tx.role.create({ data: { companyId: c.id, name: 'مدير النظام', permissions: ['*'] } });
      await tx.role.create({ data: { companyId: c.id, name: 'كاشير', permissions: ['orders.create', 'orders.pay', 'shift.open', 'shift.close'] } });
      await tx.user.create({ data: { companyId: c.id, roleId: owner.id, name: dto.adminName.trim(), email, passwordHash: hashPassword(dto.adminPassword) } });
      return { id: c.id, name: c.name };
    });
  }

  @UseGuards(PlatformGuard)
  @Put('companies/:id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCompanyDto) {
    if (!(await this.prisma.company.findUnique({ where: { id } }))) throw new NotFoundException();
    const c = await this.prisma.company.update({ where: { id }, data: {
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.status !== undefined ? { status: dto.status } : {}),
      ...(dto.plan !== undefined ? { plan: dto.plan?.trim() || null } : {}),
      ...(dto.maxBranches !== undefined ? { maxBranches: dto.maxBranches } : {}),
      ...(dto.maxDevices !== undefined ? { maxDevices: dto.maxDevices } : {}),
      ...(dto.subscriptionEndsAt !== undefined ? { subscriptionEndsAt: dto.subscriptionEndsAt ? new Date(dto.subscriptionEndsAt) : null } : {}),
      ...(dto.platformNotes !== undefined ? { platformNotes: dto.platformNotes || null } : {}),
    } });
    forgetCompanyStatus(id);
    return { id: c.id, status: c.status };
  }

  /** دعم فني: كلمة مرور جديدة لمدير الشركة (أول مستخدم بصلاحية كاملة) */
  @UseGuards(PlatformGuard)
  @Post('companies/:id/reset-owner-password')
  @HttpCode(200)
  async resetOwner(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ResetPasswordDto) {
    const owner = await this.prisma.user.findFirst({
      where: { companyId: id, role: { permissions: { has: '*' } }, email: { not: null } }, orderBy: { createdAt: 'asc' },
    });
    if (!owner) throw new NotFoundException('لا يوجد مدير بالبريد لهذه المنشأة');
    await this.prisma.user.update({ where: { id: owner.id }, data: { passwordHash: hashPassword(dto.password), isActive: true } });
    return { email: owner.email, name: owner.name };
  }
}
