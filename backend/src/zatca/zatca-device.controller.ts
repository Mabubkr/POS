import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Post, UnauthorizedException, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsString, IsUUID, Matches, MaxLength, ValidateNested } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { CurrentDevice, DeviceAuthGuard, DeviceContext } from '../auth/device-auth.guard';
import { verifyPinAt } from '../auth/pin';
import { can } from '../auth/permissions';
import { companyState } from '../auth/access';
import { AuditService } from '../audit/audit.service';
import { ZatcaService } from './zatca.service';
import { countryOf } from '../org/countries';
import { certificatePayload, finishDeviceOnboarding, startDeviceOnboarding, submitDeviceCsr } from './device-onboarding';
import { certificateFromToken } from './signer';
import { INITIAL_PIH } from './ubl';
import { certExpiry } from './cert-expiry';

class DeviceAuthDto {
  @IsUUID() userId: string;
  @IsString() @MaxLength(12) pin: string;
}

class DeviceOnboardDto extends DeviceAuthDto {
  @Matches(/^\d{6}$/, { message: 'رمز OTP من 6 أرقام' }) otp: string;
}

class DeviceCsrDto extends DeviceOnboardDto {
  @IsString() @MaxLength(8000) csr: string;
}

class SampleDto {
  @IsIn(['INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE']) type: string;
  @IsUUID() uuid: string;
  @Matches(/^[A-Za-z0-9+/]{43}=$/) invoiceHash: string;
  @IsString() @MaxLength(200_000) xml: string;
}

class DeviceFinishDto extends DeviceAuthDto {
  @IsArray() @ArrayMaxSize(3) @ValidateNested({ each: true }) @Type(() => SampleDto) samples: SampleDto[];
}

/**
 * ربط الجهاز بالهيئة من شاشة الكاشير نفسها (بدل لوحة التحكم).
 * الجهاز موثَّق برمزه، والمستخدم الذي يُدخل الرمز يُتحقَّق من رمزه السري وصلاحيته «zatca.manage»،
 * وتُسجَّل العملية باسمه في سجل التدقيق. محاولات الرمز السري الخاطئة محدودة.
 */
function safeCert(token: string) {
  try {
    return certificatePayload(certificateFromToken(token));
  } catch {
    return null;
  }
}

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
      this.prisma.device.findUniqueOrThrow({ where: { id: d.deviceId }, select: { zatcaStatus: true, zatcaOnboardedAt: true, zatcaCsidExpires: true, zatcaLog: true, zatcaKeyOnDevice: true, zatcaDeviceKey: true, zatcaToken: true, invoiceCounter: true, lastInvoiceHash: true } }),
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
      /** م8: تنبيه قرب انتهاء الشهادة (null إن كانت بعيدة) */
      certExpiry: certExpiry(dev),
      /** المفتاح الخاص على الجهاز، ومفتاحه العام (ليتأكد الكاشير أن المفتاح لديه) */
      keyOnDevice: dev.zatcaKeyOnDevice,
      deviceKey: dev.zatcaDeviceKey,
      /**
       * الشهادة وسلسلة العدّاد: إن ضاع رد خطوة الربط الأخيرة بعد أن حفظها الخادم، يكمل الجهاز الربط منها
       * (مفتاحه المؤقت يطابق deviceKey) بدل أن يبيع بلا فواتير وهو يظن نفسه غير مربوط.
       */
      ...(dev.zatcaKeyOnDevice && dev.zatcaStatus === 'ACTIVE' && dev.zatcaToken ? {
        certificate: safeCert(dev.zatcaToken),
        chain: { icv: dev.invoiceCounter, pih: dev.lastInvoiceHash ?? INITIAL_PIH },
      } : {}),
      lastError: dev.zatcaStatus === 'FAILED'
        ? ((dev.zatcaLog as { step: string; ok: boolean; detail?: string }[] | null) ?? []).filter((s) => !s.ok).map((s) => s.detail ?? s.step).pop() ?? null
        : null,
    };
  }

  /** المستخدم الذي يُجري الربط: من هذا الفرع، فعّال، رمزه صحيح، وله صلاحية الربط — والمنشأة مفعّل لها الربط المباشر */
  private async authorize(d: DeviceContext, dto: DeviceAuthDto) {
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
    const branch = await this.prisma.branch.findUniqueOrThrow({ where: { id: d.branchId }, select: { countryCode: true } });
    if (!countryOf(branch.countryCode).zatca) throw new BadRequestException('الربط بهيئة الزكاة للفروع في السعودية فقط');

    const user = await this.prisma.user.findFirst({
      where: { id: dto.userId, companyId: d.companyId, isActive: true, branches: { some: { branchId: d.branchId } } },
      select: { id: true, name: true, role: { select: { permissions: true } } },
    });
    const okPin = !!user && (await verifyPinAt(this.prisma, user.id, d.branchId, dto.pin));
    if (!user || !okPin) {
      const n = (st && st.until > Date.now() ? st.n : 0) + 1;
      this.fails.set(d.deviceId, { n, until: Date.now() + 10 * 60_000 });
      throw new UnauthorizedException('رمز غير صحيح');
    }
    if (!can(user.role?.permissions ?? [], ['zatca.manage'])) {
      throw new ForbiddenException(`${user.name} لا يملك صلاحية ربط الجهاز بالهيئة`);
    }
    this.fails.delete(d.deviceId);
    return user;
  }

  private record(d: DeviceContext, user: { id: string; name: string }, meta: Record<string, unknown>) {
    return this.audit.record({
      companyId: d.companyId,
      userId: user.id,
      userName: `${user.name} (من جهاز الكاشير)`,
      action: 'zatca.onboard',
      label: 'ربط جهاز بهيئة الزكاة',
      entity: 'device',
      entityId: d.deviceId,
      meta: { source: 'cashier', ...meta },
    });
  }

  /** الربط القديم: المفتاح يُولَّد عند الخادم (لنسخ الكاشير السابقة) */
  @Post('onboard')
  @HttpCode(200)
  async onboard(@CurrentDevice() d: DeviceContext, @Body() dto: DeviceOnboardDto) {
    const user = await this.authorize(d, dto);
    const result = await this.zatca.onboard(d.companyId, d.deviceId, dto.otp);
    const failed = result.log.filter((s) => !s.ok).map((s) => s.detail ?? s.step).pop() ?? null;
    await this.record(d, user, { result: result.status });
    return { status: result.status, error: failed };
  }

  // ───── الربط بمفتاح على الجهاز (المعتمد) ─────

  @Post('onboard/start')
  @HttpCode(200)
  async onboardStart(@CurrentDevice() d: DeviceContext, @Body() dto: DeviceAuthDto) {
    await this.authorize(d, dto);
    return startDeviceOnboarding(this.prisma, d.companyId, d.deviceId);
  }

  @Post('onboard/csr')
  @HttpCode(200)
  async onboardCsr(@CurrentDevice() d: DeviceContext, @Body() dto: DeviceCsrDto) {
    const user = await this.authorize(d, dto);
    const r = await submitDeviceCsr(this.prisma, d.companyId, d.deviceId, dto.otp, dto.csr);
    if (r.status === 'FAILED') await this.record(d, user, { result: 'FAILED', step: 'compliance', keyOnDevice: true });
    return r;
  }

  @Post('onboard/finish')
  @HttpCode(200)
  async onboardFinish(@CurrentDevice() d: DeviceContext, @Body() dto: DeviceFinishDto) {
    const user = await this.authorize(d, dto);
    const r = await finishDeviceOnboarding(this.prisma, d.companyId, d.deviceId, dto.samples);
    await this.record(d, user, { result: r.status, keyOnDevice: true });
    return r;
  }
}
