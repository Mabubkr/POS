import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Post, UnauthorizedException, UseGuards } from '@nestjs/common';
import { IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { CurrentDevice, DeviceAuthGuard, DeviceContext } from '../auth/device-auth.guard';
import { hashPin } from '../auth/crypto';
import { can } from '../auth/permissions';
import { companyState } from '../auth/access';
import { AuditService } from '../audit/audit.service';
import { ZatcaService } from './zatca.service';

class DeviceOnboardDto {
  @IsUUID() userId: string;
  @IsString() @MaxLength(12) pin: string;
  @Matches(/^\d{6}$/, { message: 'رمز OTP من 6 أرقام' }) otp: string;
}

/**
 * ربط الجهاز بالهيئة من شاشة الكاشير نفسها (بدل لوحة التحكم).
 * الجهاز موثَّق برمزه، والمستخدم الذي يُدخل الرمز يُتحقَّق من رمزه السري وصلاحيته «zatca.manage»،
 * وتُسجَّل العملية باسمه في سجل التدقيق. محاولات الرمز السري الخاطئة محدودة.
 */
@Controller('sync/zatca')
@UseGuards(DeviceAuthGuard)
export class ZatcaDeviceController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly zatca: ZatcaService,
    private readonly audit: AuditService,
  ) {}

  /** 5 محاولات خاطئة لكل جهاز ثم إيقاف 10 دقائق */
  private fails = new Map<string, { n: number; until: number }>();

  @Get('status')
  async status(@CurrentDevice() d: DeviceContext) {
    const [dev, company, state] = await Promise.all([
      this.prisma.device.findUniqueOrThrow({ where: { id: d.deviceId }, select: { zatcaStatus: true, zatcaOnboardedAt: true, zatcaCsidExpires: true, zatcaLog: true } }),
      this.prisma.company.findUniqueOrThrow({ where: { id: d.companyId }, select: { zatcaMode: true, zatcaEnv: true } }),
      companyState(this.prisma, d.companyId),
    ]);
    const enabled = state.features.includes('zatca') && company.zatcaMode === 'DIRECT';
    return {
      /** هل يظهر خيار الربط بالرمز في هذا الجهاز */
      enabled,
      mode: company.zatcaMode,
      env: company.zatcaEnv,
      status: dev.zatcaStatus, // NONE | COMPLIANCE | ACTIVE | FAILED
      onboardedAt: dev.zatcaOnboardedAt,
      expiresAt: dev.zatcaCsidExpires,
      lastError: dev.zatcaStatus === 'FAILED'
        ? ((dev.zatcaLog as { step: string; ok: boolean; detail?: string }[] | null) ?? []).filter((s) => !s.ok).map((s) => s.detail ?? s.step).pop() ?? null
        : null,
    };
  }

  @Post('onboard')
  @HttpCode(200)
  async onboard(@CurrentDevice() d: DeviceContext, @Body() dto: DeviceOnboardDto) {
    const st = this.fails.get(d.deviceId);
    if (st && st.n >= 5 && st.until > Date.now()) {
      throw new ForbiddenException('محاولات كثيرة — حاول بعد قليل');
    }
    const [company, state] = await Promise.all([
      this.prisma.company.findUniqueOrThrow({ where: { id: d.companyId }, select: { zatcaMode: true } }),
      companyState(this.prisma, d.companyId),
    ]);
    if (!state.features.includes('zatca')) throw new ForbiddenException('الفوترة الإلكترونية غير مفعّلة لهذه المنشأة');
    if (company.zatcaMode !== 'DIRECT') throw new BadRequestException('الربط المباشر بالهيئة غير مفعّل في إعدادات المنشأة');

    // المستخدم: من هذا الفرع، فعّال، ورمزه صحيح، وله صلاحية الربط
    const user = await this.prisma.user.findFirst({
      where: { id: dto.userId, companyId: d.companyId, isActive: true, branches: { some: { branchId: d.branchId } } },
      select: { id: true, name: true, pinHash: true, role: { select: { permissions: true } } },
    });
    const okPin = !!user?.pinHash && user.pinHash === hashPin(dto.pin);
    if (!user || !okPin) {
      const n = (st && st.until > Date.now() ? st.n : 0) + 1;
      this.fails.set(d.deviceId, { n, until: Date.now() + 10 * 60_000 });
      throw new UnauthorizedException('رمز غير صحيح');
    }
    if (!can(user.role?.permissions ?? [], ['zatca.manage'])) {
      throw new ForbiddenException(`${user.name} لا يملك صلاحية ربط الجهاز بالهيئة`);
    }
    this.fails.delete(d.deviceId);

    const result = await this.zatca.onboard(d.companyId, d.deviceId, dto.otp);
    const failed = result.log.filter((s) => !s.ok).map((s) => s.detail ?? s.step).pop() ?? null;
    await this.audit.record({
      companyId: d.companyId,
      userId: user.id,
      userName: `${user.name} (من جهاز الكاشير)`,
      action: 'zatca.onboard',
      label: 'ربط جهاز بهيئة الزكاة',
      entity: 'device',
      entityId: d.deviceId,
      meta: { source: 'cashier', result: result.status },
    });
    return { status: result.status, error: failed };
  }
}
