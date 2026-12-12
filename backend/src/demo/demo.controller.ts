import {
  BadRequestException, Body, Controller, Get, HttpCode, HttpException, Injectable, Logger, NotFoundException, OnModuleInit,
  Param, ParseUUIDPipe, Post, Put, Req, UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { IsBoolean, IsEmail, IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { hashPassword, signJwt } from '../auth/crypto';
import { AdminAuthGuard, AdminContext, CurrentAdmin } from '../auth/admin-auth.guard';
import { forgetCompany } from '../auth/access';
import { PlatformGuard, PlatformRoles } from '../platform/platform.guard';
import { assertTeamMember } from '../platform/team-member';
import { recordError } from '../platform/errors';
import { seedDemo } from './seed';
import { profileFor } from './profiles';

class DemoSignupDto {
  @IsString() @MinLength(2) @MaxLength(120) companyName: string;
  @IsString() @MinLength(3) @MaxLength(100) fullName: string;
  // جوال سعودي: 05xxxxxxxx أو 9665xxxxxxxx
  @Matches(/^(\+?966|0)?5\d{8}$/, { message: 'رقم الجوال غير صحيح (مثال: 0501234567)' }) phone: string;
  @IsEmail({}, { message: 'البريد الإلكتروني غير صحيح' }) email: string;
  @IsOptional() @IsString() @MaxLength(60) city?: string;
  @IsOptional() @IsIn(['COFFEE', 'RESTAURANT', 'SWEETS', 'RETAIL', 'OTHER']) businessType?: string;
  @IsOptional() @IsInt() @Min(1) @Max(1000) branches?: number;
  @IsOptional() @IsString() @MaxLength(600) notes?: string;
  @IsString() @MinLength(8, { message: 'كلمة المرور 8 أحرف على الأقل' }) @MaxLength(100) password: string;
  @IsOptional() @IsString() @MaxLength(80) ref?: string;
  /** حقل مخفي: يملؤه الروبوت فقط */
  @IsOptional() @IsString() website?: string;
  /** متى فُتحت الصفحة (للتأكد أن إنسانًا ملأ النموذج) */
  @IsOptional() @IsNumber() openedAt?: number;
  @IsBoolean() consent: boolean;
}

class DemoUpdateDto {
  @IsOptional() @IsIn(['NEW', 'CONTACTED', 'CONVERTED', 'LOST']) status?: string;
  @IsOptional() @IsString() @MaxLength(4000) salesNotes?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() ownerAdminId?: string | null;
  @IsOptional() @IsBoolean() contactedNow?: boolean;
}
class ExtendDto {
  @IsInt() @Min(1) @Max(90) days: number;
}

// حدود في الذاكرة: 4 تسجيلات لكل عنوان في الساعة
const tries = new Map<string, number[]>();
function tooMany(ip: string) {
  const now = Date.now();
  const list = (tries.get(ip) ?? []).filter((t) => t > now - 3600_000);
  list.push(now);
  tries.set(ip, list);
  if (tries.size > 5000) tries.clear();
  return list.length > 4;
}

/** يجهّز بيانات شركات الديمو واحدة تلو الأخرى (لا يُثقل الخادم) */
@Injectable()
export class DemoSeeder implements OnModuleInit {
  private readonly log = new Logger('Demo');
  private chain: Promise<void> = Promise.resolve();
  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    // تجهيز انقطع بإعادة تشغيل الخادم: لا نعيده تلقائيًا (قد يكرر البيانات)
    await this.prisma.demoRequest.updateMany({ where: { seedState: 'PENDING', companyId: { not: null } }, data: { seedState: 'FAILED', seedError: 'انقطع التجهيز بإعادة تشغيل الخادم' } }).catch(() => undefined);
  }

  enqueue(requestId: string, companyId: string, adminUserId: string, businessType?: string | null) {
    this.chain = this.chain.then(async () => {
      const t0 = Date.now();
      try {
        const r = await seedDemo(this.prisma, { companyId, adminUserId, profile: profileFor(businessType) });
        await this.prisma.demoRequest.update({ where: { id: requestId }, data: { seedState: 'READY', seedError: null } });
        this.log.log(`Demo ready: ${r.orders} orders in ${Math.round((Date.now() - t0) / 1000)}s`);
      } catch (e) {
        const msg = (e as Error).message ?? String(e);
        this.log.error(`Demo seed failed: ${msg}`, (e as Error).stack);
        await this.prisma.demoRequest.update({ where: { id: requestId }, data: { seedState: 'FAILED', seedError: msg.slice(0, 500) } }).catch(() => undefined);
        await recordError(this.prisma, { source: 'SERVER', message: `تجهيز الديمو: ${msg}`, detail: (e as Error).stack, path: 'demo seed', companyId });
      }
    });
  }
}

@Controller()
export class DemoController {
  constructor(private readonly prisma: PrismaService, private readonly seeder: DemoSeeder) {}

  private trialDays = async () => {
    const plan = await this.prisma.plan.findFirst({ where: { isTrial: true, archived: false }, orderBy: { sort: 'asc' } });
    return { plan, days: plan?.trialDays ?? (Number(process.env.DEMO_TRIAL_DAYS) || 14) };
  };

  // ───────────── الصفحة العامة ─────────────

  @Get('public/demo')
  async config() {
    return { enabled: process.env.DEMO_ENABLED !== '0', trialDays: (await this.trialDays()).days };
  }

  @Post('public/demo')
  @HttpCode(200)
  async signup(@Req() req: Request, @Body() dto: DemoSignupDto) {
    if (process.env.DEMO_ENABLED === '0') throw new BadRequestException('التسجيل في النسخة التجريبية متوقف حاليًا');
    // الروبوتات تملأ الحقل المخفي أو ترسل خلال أقل من 3 ثوانٍ — نرد بخطأ عام
    const took = Date.now() - Number(dto.openedAt ?? 0);
    if (dto.website || !(took > 3000 && took < 2 * 86400_000)) throw new BadRequestException('تعذّر إرسال الطلب، أعد تحميل الصفحة وحاول مرة أخرى');
    if (!dto.consent) throw new BadRequestException('يلزم الموافقة على التواصل معك بخصوص النسخة التجريبية');
    if (tooMany(req.ip ?? '?')) throw new HttpException('محاولات كثيرة من نفس الشبكة — حاول بعد ساعة', 429);
    if ((await this.prisma.demoRequest.count({ where: { createdAt: { gte: new Date(Date.now() - 86400_000) } } })) >= 100) {
      throw new HttpException('وصلنا للحد اليومي للنسخ التجريبية — تواصل معنا مباشرة', 429);
    }
    const email = dto.email.trim().toLowerCase();
    if (await this.prisma.user.findFirst({ where: { email } })) {
      throw new BadRequestException('هذا البريد مسجّل مسبقًا — سجّل الدخول به، أو استخدم بريدًا آخر');
    }
    const phone = '0' + dto.phone.replace(/\D/g, '').replace(/^(966|0)/, '');
    const { plan, days } = await this.trialDays();

    const r = await this.prisma.$transaction(async (tx) => {
      // تسجيلان متزامنان بالبريد نفسه كانا ينشئان منشأتين بمستخدم واحد البريد (الدخول يصبح ملتبسًا)
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('demo.email:' || ${email}))`;
      if (await tx.user.findFirst({ where: { email } })) throw new BadRequestException('هذا البريد مسجّل مسبقًا — سجّل الدخول به، أو استخدم بريدًا آخر');
      const c = await tx.company.create({ data: {
        name: dto.companyName.trim(), zatcaMode: 'OFF', isDemo: true, planCode: plan?.code ?? null, plan: plan?.name ?? 'تجريبية',
        maxBranches: plan?.maxBranches ?? null, maxDevices: plan?.maxDevices ?? null, maxUsers: plan?.maxUsers ?? null,
        subscriptionEndsAt: new Date(Date.now() + days * 86400_000), platformNotes: 'شركة تجريبية من رابط الديمو',
      } });
      await tx.branch.create({ data: { companyId: c.id, name: 'الفرع الرئيسي' } });
      const owner = await tx.role.create({ data: { companyId: c.id, name: 'مدير النظام', permissions: ['*'] } });
      await tx.role.create({ data: { companyId: c.id, name: 'كاشير', permissions: ['orders.create', 'orders.pay', 'shift.open', 'shift.close'] } });
      const u = await tx.user.create({ data: { companyId: c.id, roleId: owner.id, name: dto.fullName.trim(), email, passwordHash: hashPassword(dto.password), lastLoginAt: new Date() } });
      const d = await tx.demoRequest.create({ data: {
        companyName: dto.companyName.trim(), fullName: dto.fullName.trim(), phone, email, city: dto.city?.trim() || null,
        businessType: dto.businessType ?? null, branches: dto.branches ?? null, notes: dto.notes?.trim() || null,
        source: dto.ref?.trim() || null, companyId: c.id, ip: req.ip ?? null,
      } });
      return { company: c, user: u, request: d };
    });
    this.seeder.enqueue(r.request.id, r.company.id, r.user.id, dto.businessType);
    return {
      token: signJwt({ sub: r.user.id, companyId: r.company.id, permissions: ['*'], tv: 0 }),
      trialEndsAt: r.company.subscriptionEndsAt,
    };
  }

  /** داخل الديمو: هل اكتمل تجهيز البيانات؟ ومتى تنتهي التجربة؟ */
  @UseGuards(AdminAuthGuard)
  @Get('demo/status')
  async status(@CurrentAdmin() a: AdminContext) {
    const c = await this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { isDemo: true, subscriptionEndsAt: true } });
    if (!c.isDemo) return { isDemo: false };
    const d = await this.prisma.demoRequest.findFirst({ where: { companyId: a.companyId }, orderBy: { createdAt: 'desc' } });
    return { isDemo: true, seedState: d?.seedState ?? 'READY', trialEndsAt: c.subscriptionEndsAt };
  }

  // ───────────── لوحة المنصة: متابعة الطلبات ─────────────

  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER', 'MANAGER', 'SALES')
  @Get('platform/demo')
  async list() {
    const list = await this.prisma.demoRequest.findMany({ orderBy: { createdAt: 'desc' }, take: 500 });
    const ids = list.map((d) => d.companyId).filter(Boolean) as string[];
    const [companies, logins, admins] = await Promise.all([
      this.prisma.company.findMany({ where: { id: { in: ids } }, select: { id: true, status: true, isDemo: true, subscriptionEndsAt: true } }),
      this.prisma.user.groupBy({ by: ['companyId'], where: { companyId: { in: ids } }, _max: { lastLoginAt: true } }),
      this.prisma.platformAdmin.findMany({ where: { isActive: true }, select: { id: true, name: true, role: true } }),
    ]);
    return {
      requests: list.map((d) => {
        const c = companies.find((x) => x.id === d.companyId);
        return {
          ...d,
          company: c ?? null,
          lastLoginAt: logins.find((x) => x.companyId === d.companyId)?._max.lastLoginAt ?? null,
          owner: admins.find((a) => a.id === d.ownerAdminId)?.name ?? null,
        };
      }),
      team: admins.filter((a) => ['OWNER', 'MANAGER', 'SALES'].includes(a.role)).map((a) => ({ id: a.id, name: a.name })),
      trialDays: (await this.trialDays()).days,
    };
  }

  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER', 'MANAGER', 'SALES')
  @Put('platform/demo/:id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DemoUpdateDto) {
    if (!(await this.prisma.demoRequest.findUnique({ where: { id } }))) throw new NotFoundException();
    await assertTeamMember(this.prisma, dto.ownerAdminId, ['OWNER', 'MANAGER', 'SALES']);
    await this.prisma.demoRequest.update({ where: { id }, data: {
      ...(dto.status ? { status: dto.status } : {}),
      ...(dto.salesNotes !== undefined ? { salesNotes: dto.salesNotes || null } : {}),
      ...(dto.ownerAdminId !== undefined ? { ownerAdminId: dto.ownerAdminId || null } : {}),
      ...(dto.contactedNow ? { lastContactAt: new Date(), ...(dto.status ? {} : { status: 'CONTACTED' }) } : {}),
    } });
    return { ok: true };
  }

  /** تمديد التجربة (ويعيد فتحها إن كانت انتهت) */
  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER', 'MANAGER', 'SALES')
  @Post('platform/demo/:id/extend')
  @HttpCode(200)
  async extend(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ExtendDto) {
    const d = await this.prisma.demoRequest.findUnique({ where: { id } });
    if (!d?.companyId) throw new NotFoundException();
    const c = await this.prisma.company.findUniqueOrThrow({ where: { id: d.companyId } });
    // طلب ديمو تحوّل لمنشأة مشتركة: التمديد من هنا كان يمنح اشتراكًا مجانيًا (حتى لدور المبيعات)
    if (!c.isDemo) throw new BadRequestException('المنشأة لم تعد تجريبية — اشتراكها يُعدَّل من صفحة الشركة');
    const from = Math.max(Date.now(), c.subscriptionEndsAt?.getTime() ?? 0);
    const until = new Date(from + dto.days * 86400_000);
    await this.prisma.company.update({ where: { id: c.id }, data: { subscriptionEndsAt: until } });
    forgetCompany(c.id);
    return { trialEndsAt: until };
  }
}
