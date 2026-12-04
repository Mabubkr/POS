import { sinceWhere } from '../auth/scope';
import {
  ConflictException,
  BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, Res, UseGuards,
} from '@nestjs/common';
import { Prisma, ZatcaDocStatus } from '@prisma/client';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString, IsUrl, IsUUID, Matches, ValidateIf, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { seal } from './secret-box';
import type { Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { ZatcaService } from './zatca.service';
import { documentXml } from './document-xml';
import { certExpiry } from './cert-expiry';
import { egsStatus, onboardSupplyEgs } from './supply-egs';
import { BRANCH_META } from '../org/branch-meta';

class SettingsDto {
  @IsIn(['OFF', 'SIMULATION', 'DIRECT', 'PROVIDER']) mode: string;
  @IsOptional() @IsIn(['SANDBOX', 'SIMULATION', 'PRODUCTION']) env?: string;
  // فارغ = حذف الرابط؛ غير ذلك يجب أن يكون رابطًا صحيحًا
  @IsOptional() @ValidateIf((o) => !!o.providerUrl) @IsUrl({ require_tld: false }, { message: 'رابط المزوّد غير صحيح' }) providerUrl?: string;
  @IsOptional() @IsString() providerKey?: string; // فارغ = بدون تغيير
}

class OnboardDto {
  @Matches(/^\d{6}$/, { message: 'رمز OTP من 6 أرقام' }) otp: string;
}

class BulkItem {
  @IsUUID() deviceId: string;
  @Matches(/^\d{6}$/, { message: 'رمز OTP من 6 أرقام' }) otp: string;
}

/** الربط الجماعي: دفعة حتى 20 جهازًا (الواجهة ترسل الدفعات تباعًا وتعرض التقدم) */
class BulkOnboardDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => BulkItem) items: BulkItem[];
}

@Controller('admin/zatca')
@UseGuards(AdminAuthGuard)
@RequirePermission('zatca.view', 'zatca.manage')
export class ZatcaController {
  constructor(private readonly prisma: PrismaService, private readonly zatca: ZatcaService) {}

  @Get('summary')
  async summary(@CurrentAdmin() a: AdminContext) {
    const [company, byStatus, byType] = await Promise.all([
      this.prisma.company.findUnique({ where: { id: a.companyId }, select: { zatcaMode: true, zatcaEnv: true, vatNumber: true } }),
      this.prisma.zatcaDocument.groupBy({ by: ['status'], where: { companyId: a.companyId, ...(a.branchIds ? { branchId: { in: a.branchIds } } : {}) }, _count: true }),
      this.prisma.zatcaDocument.groupBy({ by: ['type'], where: { companyId: a.companyId, ...(a.branchIds ? { branchId: { in: a.branchIds } } : {}) }, _count: true }),
    ]);
    return {
      mode: company?.zatcaMode ?? 'OFF',
      env: company?.zatcaEnv ?? 'SANDBOX',
      vatNumber: company?.vatNumber,
      byStatus: Object.fromEntries(byStatus.map((s) => [s.status, s._count])),
      byType: Object.fromEntries(byType.map((t) => [t.type, t._count])),
    };
  }

  @Get('settings')
  async settings(@CurrentAdmin() a: AdminContext) {
    const c = await this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId } });
    return { mode: c.zatcaMode, env: c.zatcaEnv, providerUrl: c.zatcaProviderUrl, hasProviderKey: !!c.zatcaProviderKey };
  }

  @Put('settings')
  @RequirePermission('zatca.manage')
  async saveSettings(@CurrentAdmin() a: AdminContext, @Body() dto: SettingsDto) {
    await this.prisma.company.update({
      where: { id: a.companyId },
      data: {
        zatcaMode: dto.mode,
        ...(dto.env ? { zatcaEnv: dto.env } : {}),
        ...(dto.providerUrl !== undefined ? { zatcaProviderUrl: dto.providerUrl || null } : {}),
        ...(dto.providerKey ? { zatcaProviderKey: seal(dto.providerKey) } : {}),
      },
    });
    // المستندات التي كانت تنتظر الإعداد تُعاد محاولتها
    await this.prisma.zatcaDocument.updateMany({
      where: { companyId: a.companyId, status: 'PENDING' },
      data: { nextAttemptAt: new Date() },
    });
    return this.settings(a);
  }

  /** أجهزة الكاشير وحالة ربطها بمنصة فاتورة */
  @Get('devices')
  async devices(@CurrentAdmin() a: AdminContext) {
    const list = await this.prisma.device.findMany({
      where: { branch: { companyId: a.companyId }, type: 'CASHIER', apiTokenHash: { not: null }, ...(a.branchIds ? { branchId: { in: a.branchIds } } : {}) },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true, name: true, zatcaStatus: true, zatcaEnv: true, zatcaCsidExpires: true, zatcaOnboardedAt: true,
        zatcaLog: true, invoiceCounter: true, zatcaKeyOnDevice: true, lastSyncAt: true, branch: { select: BRANCH_META },
        _count: { select: { zatcaDocuments: { where: { status: 'PENDING' } } } },
      },
    });
    // المرفوض والمتعذّر لكل جهاز في استعلام واحد (لا استعلام لكل جهاز)
    const bad = list.length ? await this.prisma.zatcaDocument.groupBy({
      by: ['deviceId'], where: { companyId: a.companyId, status: { in: ['REJECTED', 'FAILED'] }, deviceId: { in: list.map((d) => d.id) } }, _count: true,
    }) : [];
    const badOf = new Map(bad.map((b) => [b.deviceId, b._count]));
    // م8: تنبيه انتهاء الشهادة قبل 30 يومًا
    return list.map(({ _count, ...d }) => ({ ...d, pendingDocuments: _count.zatcaDocuments, failedDocuments: badOf.get(d.id) ?? 0, certExpiry: certExpiry(d) }));
  }

  /** ربط جهاز: OTP من بوابة فاتورة (في بوابة المطورين يُقبل 123345) */
  @Post('devices/:id/onboard')
  @RequirePermission('zatca.manage')
  onboard(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: OnboardDto) {
    return this.zatca.onboard(a.companyId, id, dto.otp);
  }

  /**
   * ربط أجهزة كثيرة دفعة واحدة: رموز OTP تُولَّد من بوابة فاتورة دفعة (لكل رقم ضريبي: المنشأة أو كل شركة امتياز)
   * وتُوزَّع على الأجهزة. ثلاثة في وقت واحد، ونتيجة كل جهاز مستقلة (فشل جهاز لا يوقف الباقي).
   */
  @Post('devices/onboard-bulk')
  @RequirePermission('zatca.manage')
  async onboardBulk(@CurrentAdmin() a: AdminContext, @Body() dto: BulkOnboardDto) {
    if (new Set(dto.items.map((i) => i.deviceId)).size !== dto.items.length) throw new BadRequestException('جهاز مكرر في الدفعة');
    if (new Set(dto.items.map((i) => i.otp)).size !== dto.items.length) throw new BadRequestException('رمز OTP مكرر: لكل جهاز رمز مختلف');
    const devices = await this.prisma.device.findMany({
      where: { id: { in: dto.items.map((i) => i.deviceId) }, type: 'CASHIER', branch: { companyId: a.companyId, ...(a.branchIds ? { id: { in: a.branchIds } } : {}) } },
      select: { id: true },
    });
    const mine = new Set(devices.map((d) => d.id));
    const results: { deviceId: string; ok: boolean; status?: string; error?: string }[] = [];
    let next = 0;
    const worker = async () => {
      while (next < dto.items.length) {
        const it = dto.items[next++];
        if (!mine.has(it.deviceId)) { results.push({ deviceId: it.deviceId, ok: false, error: 'الجهاز غير موجود أو خارج نطاقك' }); continue; }
        try {
          const r = await this.zatca.onboard(a.companyId, it.deviceId, it.otp);
          results.push({ deviceId: it.deviceId, ok: r.status === 'ACTIVE', status: r.status, ...(r.status === 'ACTIVE' ? {} : { error: 'لم يكتمل الربط؛ راجع سجل الجهاز' }) });
        } catch (e) {
          results.push({ deviceId: it.deviceId, ok: false, error: (e as Error).message });
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    const order = new Map(dto.items.map((i, k) => [i.deviceId, k]));
    return results.sort((x, y) => order.get(x.deviceId)! - order.get(y.deviceId)!);
  }

  /** وحدة فوترة التوريد (فواتير الامتياز القياسية المصدّقة): الحالة بلا أسرار */
  @Get('supply-unit')
  supplyUnit(@CurrentAdmin() a: AdminContext) {
    return egsStatus(this.prisma, a.companyId);
  }

  @Post('supply-unit/onboard')
  @RequirePermission('zatca.manage')
  onboardSupplyUnit(@CurrentAdmin() a: AdminContext, @Body() dto: OnboardDto) {
    return onboardSupplyEgs(this.prisma, a.companyId, dto.otp);
  }

  /** مستندات التوريد المصدّقة لطلب (فاتورة + إشعاراتها) ضمن نطاق المستخدم */
  @Get('supply-documents')
  async supplyDocuments(@CurrentAdmin() a: AdminContext, @Query('requestId', ParseUUIDPipe) requestId: string) {
    const req = await this.prisma.supplyRequest.findFirst({ where: { id: requestId, companyId: a.companyId }, select: { branchId: true, sourceId: true } });
    if (!req || (a.branchIds && !a.branchIds.includes(req.branchId) && !a.branchIds.includes(req.sourceId))) throw new NotFoundException();
    return this.prisma.supplyZatcaDoc.findMany({
      where: { requestId, companyId: a.companyId }, orderBy: { createdAt: 'asc' },
      select: { id: true, type: true, number: true, icv: true, status: true, qrCode: true, createdAt: true, creditNoteId: true },
    });
  }

  @Get('supply-documents/:id/xml')
  async supplyDocumentXml(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const doc = await this.prisma.supplyZatcaDoc.findFirst({ where: { id, companyId: a.companyId } });
    if (!doc) throw new NotFoundException();
    const req = await this.prisma.supplyRequest.findUniqueOrThrow({ where: { id: doc.requestId }, select: { branchId: true, sourceId: true } });
    if (a.branchIds && !a.branchIds.includes(req.branchId) && !a.branchIds.includes(req.sourceId)) throw new NotFoundException();
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${doc.number}.xml"`);
    res.send(doc.xml);
  }

  @Get('documents')
  async documents(
    @CurrentAdmin() a: AdminContext,
    @Query('status') status?: string,
    @Query('branchId') branchId?: string,
    @Query('page') page = '1',
  ) {
    if (status && !(status in ZatcaDocStatus)) throw new BadRequestException('حالة غير صحيحة');
    const where: Prisma.ZatcaDocumentWhereInput = {
      companyId: a.companyId,
      ...(status ? { status: status as ZatcaDocStatus } : {}),
      ...(branchId ? { branchId } : {}),
      ...(a.branchIds && !branchId ? { branchId: { in: a.branchIds } } : {}),
      // فرع مشترى: فواتير المالك السابق (برقمه الضريبي) لا تظهر للمالك الجديد
      ...(a.since ? { order: sinceWhere(a.since) } : {}),
    };
    const take = 50;
    const skip = (Math.max(1, parseInt(page) || 1) - 1) * take;
    const [total, rows] = await Promise.all([
      this.prisma.zatcaDocument.count({ where }),
      this.prisma.zatcaDocument.findMany({
        where,
        orderBy: { issuedAt: 'desc' },
        skip,
        take,
        select: {
          id: true, type: true, number: true, icv: true, total: true, vatAmount: true, status: true,
          attempts: true, lastError: true, response: true, issuedAt: true, submittedAt: true,
          branch: { select: { name: true } },
          device: { select: { name: true } },
          order: { select: { orderNumber: true } },
        },
      }),
    ]);
    return { total, page: skip / take + 1, pageSize: take, rows };
  }

  /** تنزيل ملف XML للمستند */
  @Get('documents/:id/xml')
  async xml(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const doc = await this.prisma.zatcaDocument.findFirst({
      where: { id, companyId: a.companyId, ...(a.branchIds ? { branchId: { in: a.branchIds } } : {}), ...(a.since ? { order: sinceWhere(a.since) } : {}) },
    });
    if (!doc) throw new NotFoundException();
    let xml: string;
    try {
      xml = await documentXml(this.prisma, doc); // ح5: ما وقّعه الجهاز يُعاد بناؤه
    } catch (e) {
      throw new ConflictException((e as Error).message);
    }
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${doc.number}.xml"`);
    res.send(xml);
  }

  @Post('documents/:id/retry')
  @RequirePermission('zatca.manage')
  async retry(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    const r = await this.zatca.retry(a.companyId, id);
    if (!r) throw new NotFoundException();
    return r;
  }

  /** تشغيل دورة الإصدار والإرسال الآن (بدل انتظار 20 ثانية) */
  @Post('run')
  @RequirePermission('zatca.manage')
  async run() {
    await this.zatca.tick();
    return { ok: true };
  }
}
