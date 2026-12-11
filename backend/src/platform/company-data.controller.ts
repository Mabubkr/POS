import {
  BadRequestException, Body, Controller, Get, HttpCode, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit,
  Param, ParseUUIDPipe, Post, Res, UseGuards,
} from '@nestjs/common';
import { IsString, MaxLength } from 'class-validator';
import type { Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { exclusive } from '../prisma/job-lease';
import { AuditService } from '../audit/audit.service';
import { forgetCompany } from '../auth/access';
import { CurrentPlatform, PlatformCtx, PlatformGuard, PlatformRoles } from './platform.guard';
import { purgeCompany, writeCompanyExport } from './company-data';

class PurgeDto {
  /** اسم المنشأة كما هو، تأكيدًا للحذف */
  @IsString() @MaxLength(200) confirmName!: string;
}

/** حذف شركة تجريبية وتسجيله على طلب الديمو */
async function purgeDemo(prisma: PrismaService, companyId: string, by: string) {
  const r = await purgeCompany(prisma, companyId);
  forgetCompany(companyId);
  const stamp = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
  const reqs = await prisma.demoRequest.findMany({ where: { companyId } });
  for (const d of reqs) {
    await prisma.demoRequest.update({
      where: { id: d.id },
      data: { companyId: null, salesNotes: `${d.salesNotes ? `${d.salesNotes}\n` : ''}[${stamp}] حُذفت بيانات النسخة التجريبية (${by}).` },
    });
  }
  return r;
}

@Controller('platform')
export class CompanyDataController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  /**
   * تصدير كل بيانات المنشأة في ملف ZIP (CSV لكل جدول + الصور + ملف «اقرأني»).
   * يُسجَّل في سجل تدقيق المنشأة.
   */
  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER', 'MANAGER')
  @Get('companies/:id/export')
  async export(@CurrentPlatform() p: PlatformCtx, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const c = await this.prisma.company.findUnique({ where: { id }, select: { id: true, name: true, nameEn: true } });
    if (!c) throw new NotFoundException();
    const stamp = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 16).replace(/[-:T]/g, '');
    const slug = (c.nameEn ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || id.slice(0, 8);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="company-${slug}-${stamp}.zip"; filename*=UTF-8''${encodeURIComponent(`بيانات ${c.name} ${stamp}.zip`)}`);
    res.setHeader('Cache-Control', 'no-store');
    try {
      const r = await writeCompanyExport(this.prisma, id, res, { companyName: c.name, by: p.name });
      // السجل قبل إنهاء الاستجابة: العميل (والاختبار) يقرأ «آخر تصدير» فور اكتمال التنزيل
      await this.audit.record({
        companyId: id, userId: null, userName: `${p.name} (فريق المنصة)`, action: 'platform.export',
        label: 'تصدير كل بيانات المنشأة (فريق المنصة)', entity: 'company', entityId: id, entityName: c.name,
        meta: { rows: r.rows, images: r.images, tables: r.tables },
      });
      res.end();
    } catch (e) {
      // الترويسة أُرسلت: لا يمكن إرجاع رسالة خطأ، نقطع الاتصال فيظهر التنزيل فاشلًا
      new Logger('Export').error(`export ${id} failed: ${(e as Error).message}`);
      res.destroy(e as Error);
    }
  }

  /** آخر تصدير للمنشأة (يظهر قبل الحذف أو الأرشفة) */
  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER', 'MANAGER')
  @Get('companies/:id/export-info')
  async exportInfo(@Param('id', ParseUUIDPipe) id: string) {
    const last = await this.prisma.auditLog.findFirst({ where: { companyId: id, action: 'platform.export' }, orderBy: { createdAt: 'desc' } });
    return { last: last ? { at: last.createdAt, by: last.userName, meta: last.meta } : null };
  }

  /**
   * حذف شركة تجريبية نهائيًا. مسموح فقط للشركات المعلَّمة «تجريبية»، وبكتابة اسمها تأكيدًا.
   * الشركات المشتركة لا تُحذف من هنا أبدًا.
   */
  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER', 'MANAGER')
  @Post('companies/:id/purge-demo')
  @HttpCode(200)
  async purge(@CurrentPlatform() p: PlatformCtx, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PurgeDto) {
    const c = await this.prisma.company.findUnique({ where: { id }, select: { id: true, name: true, isDemo: true } });
    if (!c) throw new NotFoundException();
    if (!c.isDemo) throw new BadRequestException('الحذف متاح للشركات التجريبية فقط — هذه منشأة مشتركة');
    if (dto.confirmName.trim() !== c.name.trim()) throw new BadRequestException('اسم المنشأة غير مطابق — اكتبه كما هو للتأكيد');
    // الحذف يطول على قاعدة بعيدة (فحص المفاتيح الأجنبية)، فيجري في الخلفية بدل طلب معلّق ينقطع على الوسيط
    if (PURGES.get(id)?.state === 'running') return { started: false, state: 'running' as const, name: c.name };
    const log = new Logger('Demo');
    PURGES.set(id, { state: 'running', at: Date.now() });
    purgeDemo(this.prisma, id, p.name)
      .then((r) => {
        PURGES.set(id, { state: 'done', at: Date.now() });
        log.log(`demo company ${c.name} (${id}) purged by ${p.name}: ${r.rows} rows`);
      })
      .catch((e: Error) => {
        PURGES.set(id, { state: 'failed', at: Date.now(), error: e.message });
        log.error(`purge ${id} failed: ${e.message}`);
      });
    return { started: true, state: 'running' as const, name: c.name };
  }

  /** حالة الحذف الجاري: تنتهي بـ done حين تختفي المنشأة، أو failed مع السبب */
  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER', 'MANAGER')
  @Get('companies/:id/purge-status')
  async purgeStatus(@Param('id', ParseUUIDPipe) id: string) {
    const s = PURGES.get(id);
    if (s?.state === 'running') return { state: 'running' as const, seconds: Math.round((Date.now() - s.at) / 1000) };
    const exists = await this.prisma.company.count({ where: { id } });
    if (!exists) return { state: 'done' as const };
    if (s?.state === 'failed') return { state: 'failed' as const, error: s.error };
    return { state: 'none' as const };
  }
}

/** حالة عمليات الحذف في ذاكرة الخادم (يكفي: عند إعادة التشغيل تُلغى المعاملة كاملة ويعيد المستخدم المحاولة) */
const PURGES = new Map<string, { state: 'running' | 'done' | 'failed'; at: number; error?: string }>();

/**
 * تنظيف تلقائي: الشركات التجريبية التي انتهت فترتها منذ أكثر من DEMO_PURGE_DAYS يومًا (افتراضيًا 30)
 * تُحذف بياناتها. 0 = إيقاف الحذف التلقائي. يعمل كل 6 ساعات.
 */
@Injectable()
export class DemoPurgeJob implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private readonly log = new Logger('DemoPurge');
  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    const days = Number(process.env.DEMO_PURGE_DAYS ?? 30);
    if (!(days > 0)) return;
    const run = () => exclusive(this.prisma, 'demo.purge', 30 * 60_000, () => this.run(days)).catch((e) => this.log.warn(`demo purge failed: ${(e as Error).message}`));
    setTimeout(run, 60_000).unref();
    this.timer = setInterval(run, 6 * 3600_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async run(days: number) {
    const before = new Date(Date.now() - days * 86400_000);
    const due = await this.prisma.company.findMany({
      where: { isDemo: true, subscriptionEndsAt: { lt: before } },
      select: { id: true, name: true },
      take: 20,
    });
    for (const c of due) {
      // احتياط: طلب ديمو تحوّل لعميل، أو منشأة ما زالت تبيع، لا تُحذف تلقائيًا (تنبيه في السجل بدلًا من ذلك)
      const converted = await this.prisma.demoRequest.count({ where: { companyId: c.id, status: 'CONVERTED' } });
      const recent = await this.prisma.order.count({ where: { companyId: c.id, createdAt: { gt: before } } });
      if (converted || recent) {
        this.log.warn(`skip auto-purge of ${c.name} (${c.id}): ${converted ? 'converted demo request' : 'recent orders'} — mark it as a subscribed company`);
        continue;
      }
      const r = await purgeDemo(this.prisma, c.id, `تلقائيًا بعد ${days} يومًا من انتهاء التجربة`);
      this.log.log(`auto-purged demo ${c.name} (${c.id}): ${r.rows} rows`);
    }
  }
}
