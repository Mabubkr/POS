import { Prisma } from '@prisma/client';
import { intersect } from '../auth/scope';
import { BadRequestException, Controller, ForbiddenException, Get, NotFoundException, Param, Query, UseGuards } from '@nestjs/common';
import { can } from '../auth/permissions';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { resolveBranches } from '../org/branch-filter';
import { businessDateOf, dateOnly, ymd } from '../org/business-day';
import { CATALOG, REPORTS } from './catalog';
import { F, openDatesOf } from './engine';

const UUID = /^[0-9a-f-]{36}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** مركز التقارير: كتالوج التقارير الـ45 وتشغيل أي منها بفلاتره */
@Controller('admin/report-center')
@UseGuards(AdminAuthGuard)
export class ReportCenterController {
  constructor(private readonly prisma: PrismaService) {}

  @RequirePermission('reports.view')
  @Get()
  catalog(@CurrentAdmin() a: AdminContext) {
    // تقارير بصلاحية إضافية لا تظهر لمن لا يملكها
    return CATALOG.filter((d) => !d.perm || can(a.permissions, d.perm));
  }

  /** قوائم الفلاتر (الكاشير، الأجهزة، الفئات، طرق الدفع) دون الحاجة لصلاحيات إدارتها */
  @RequirePermission('reports.view')
  @Get('options')
  async options(@CurrentAdmin() a: AdminContext) {
    const [users, devices, categories, tenders, suppliers] = await Promise.all([
      this.prisma.user.findMany({ where: { companyId: a.companyId, isSystem: false }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      this.prisma.device.findMany({ where: { branch: { companyId: a.companyId }, ...(a.branchIds ? { branchId: { in: a.branchIds } } : {}) }, select: { id: true, name: true, branch: { select: { name: true } } }, orderBy: { name: 'asc' } }),
      this.prisma.category.findMany({ where: { companyId: a.companyId }, select: { id: true, name: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      this.prisma.tender.findMany({ where: { companyId: a.companyId }, select: { id: true, code: true, name: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      this.prisma.supplier.findMany({ where: { companyId: a.companyId }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    ]);
    return { users, devices: devices.map((d) => ({ id: d.id, name: `${d.branch.name} — ${d.name}` })), categories, tenders, suppliers };
  }

  @RequirePermission('reports.view')
  @Get(':id')
  async run(@CurrentAdmin() a: AdminContext, @Param('id') id: string, @Query() q: Record<string, string | undefined>) {
    const def = REPORTS.find((r) => r.id === id);
    if (!def) throw new NotFoundException('التقرير غير موجود');
    if (def.perm && !can(a.permissions, def.perm)) throw new ForbiddenException('لا تملك صلاحية هذا التقرير');
    for (const k of ['branchId', 'regionId', 'franchiseeId', 'userId', 'deviceId', 'categoryId', 'tenderId', 'supplierId']) {
      if (q[k] && !UUID.test(q[k]!)) throw new BadRequestException('معرّف غير صحيح في الفلتر');
    }
    const co = await this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { dayCutoffMinutes: true } });
    const today = ymd(businessDateOf(new Date(), co.dayCutoffMinutes));
    const from = q.from ?? today, to = q.to ?? today;
    if (!DAY.test(from) || !DAY.test(to)) throw new BadRequestException('صيغة التاريخ YYYY-MM-DD');
    if (from > to) throw new BadRequestException('تاريخ البداية بعد النهاية');
    const branchIds = intersect(await resolveBranches(this.prisma, a.companyId, { branchId: q.branchId, regionId: q.regionId, ownership: q.ownership, franchiseeId: q.franchiseeId }), a.branchIds);
    const hour = (v?: string) => (v && /^\d{1,2}$/.test(v) && Number(v) < 24 ? Number(v) : undefined);
    const text = (v?: string) => v?.trim().slice(0, 60) || undefined;
    const f: F = {
      companyId: a.companyId, from: dateOnly(from), to: dateOnly(to), branchIds, since: a.since, viewerFranchiseeId: a.franchiseeId ?? null,
      userId: q.userId, deviceId: q.deviceId, categoryId: q.categoryId, tenderId: q.tenderId,
      type: ['DRIVE_THRU', 'TAKEAWAY', 'DINE_IN', 'DELIVERY'].includes(q.type ?? '') ? q.type : undefined,
      product: text(q.product), invoice: text(q.invoice), customer: text(q.customer),
      hourFrom: hour(q.hourFrom), hourTo: hour(q.hourTo),
      includeRefunds: q.includeRefunds !== '0',
      refundsOnly: q.refundsOnly === '1',
      discountOnly: q.discountOnly === '1',
    };
    const started = Date.now();
    // حد زمني للتقرير داخل قاعدة البيانات: تقرير ثقيل (أسطر بالساعة لشهر على كل الفروع) لا يبقى يستهلك الخادم
    // بعد أن يغادر المستخدم الصفحة. الاستعلامات داخل معاملة قراءة بحد 90 ثانية.
    let result;
    try {
      result = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '90s'`);
        // ذاكرة أكبر للتجميع والترتيب بدل الكتابة على القرص (للتقرير فقط)
        await tx.$executeRawUnsafe(`SET LOCAL work_mem = '32MB'`);
        f.openDates = await openDatesOf(tx, f);
        return def.run({ prisma: tx as unknown as PrismaService, f, q, cutoff: co.dayCutoffMinutes });
      }, { timeout: 100_000, maxWait: 10_000 });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && /57014|statement timeout|canceling statement/i.test(`${e.code} ${e.message}`)) {
        throw new BadRequestException('التقرير ثقيل لهذه الفترة: اختر فترة أقصر أو فروعًا أقل، أو تجميعًا أعم (مثل اليوم بدل الساعة)');
      }
      if (e instanceof Error && /57014|statement timeout|canceling statement/i.test(e.message)) {
        throw new BadRequestException('التقرير ثقيل لهذه الفترة: اختر فترة أقصر أو فروعًا أقل، أو تجميعًا أعم (مثل اليوم بدل الساعة)');
      }
      throw e;
    }
    return { report: { id: def.id, title: def.title, group: def.group }, from, to, ms: Date.now() - started, ...result };
  }
}
