import { tenderTotals } from '../org/tenders';
import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, UseGuards,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { IsBoolean, IsOptional, IsString, IsUUID, Matches } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';

/**
 * سلامة الأرقام بين الفروع ونهاية الشهر:
 * - كل جهاز يُبلغ عند كل مزامنة كم طلبًا بقي عليه لم يُرسل، ومنذ متى.
 * - التقارير تُحسب بوقت البيع على الجهاز (لا بوقت وصوله)، فلا ينتقل بيع من شهر لآخر.
 * - "إقفال الشهر" لا يتم إلا بعد التأكد أن كل أجهزة الفرع أرسلت مبيعاتها حتى نهاية الشهر،
 *   ويُجمّد أرقام الشهر. أي طلب يصل بعدها بتاريخ داخل الشهر يُعلَّم "تسوية متأخرة" ويظهر منفصلًا
 *   بدل أن يغيّر الأرقام المقفلة بصمت (هذه هي مشكلة 1000 ← 1200).
 */

class CloseDto {
  @IsUUID() branchId: string;
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'الشهر بصيغة YYYY-MM' }) month: string;
  @IsOptional() @IsBoolean() force?: boolean;
  @IsOptional() @IsString() notes?: string;
}

/** حدود الشهر بتوقيت الرياض */
export function monthRange(month: string) {
  const [y, m] = month.split('-').map(Number);
  const start = new Date(`${month}-01T00:00:00+03:00`);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return { start, end: new Date(`${next}-01T00:00:00+03:00`) };
}

/**
 * أيام العمل داخل فترة: حدود الشهر بتوقيت الرياض → نطاق تواريخ يوم العمل (منتصف ليل UTC).
 * الشهر يُحسب بأيام العمل، فمبيعات ما بعد منتصف ليل آخر يوم تتبع الشهر نفسه.
 */
export function businessRange(start: Date, end: Date) {
  return { gte: new Date(start.getTime() + 3 * 3600_000), lt: new Date(end.getTime() + 3 * 3600_000) };
}

/** ملخص مبيعات فرع لفترة (يُحفظ كلقطة عند الإقفال) */
export async function salesSnapshot(prisma: PrismaService, branchId: string, start: Date, end: Date) {
  const where: Prisma.OrderWhereInput = { branchId, businessDate: businessRange(start, end) };
  const [paid, voided, byMethod, refunds, refundByMethod] = await Promise.all([
    prisma.order.aggregate({ where: { ...where, status: 'PAID' }, _count: true, _sum: { total: true, subtotal: true, vatAmount: true, discount: true } }),
    prisma.order.aggregate({ where: { ...where, status: 'VOIDED' }, _count: true, _sum: { total: true } }),
    prisma.payment.groupBy({ by: ['method'], where: { order: { ...where, status: 'PAID' } }, _sum: { amount: true } }),
    prisma.order.aggregate({ where: { ...where, status: 'REFUNDED' }, _count: true, _sum: { total: true, subtotal: true, vatAmount: true, discount: true } }),
    prisma.payment.groupBy({ by: ['method'], where: { order: { ...where, status: 'REFUNDED' } }, _sum: { amount: true } }),
  ]);
  // الأرقام صافية بعد المرتجعات (الإشعارات الدائنة) في نفس الفترة
  const r = (k: 'total' | 'subtotal' | 'vatAmount' | 'discount') => refunds._sum[k] ?? 0;
  return {
    orders: paid._count,
    total: (paid._sum.total ?? 0) - r('total'),
    subtotal: (paid._sum.subtotal ?? 0) - r('subtotal'),
    vat: (paid._sum.vatAmount ?? 0) - r('vatAmount'),
    discount: (paid._sum.discount ?? 0) - r('discount'),
    voidedOrders: voided._count,
    voidedTotal: voided._sum.total ?? 0,
    refundOrders: refunds._count,
    refundTotal: r('total'),
    byMethod: Object.fromEntries(byMethod.map((m) => [m.method, (m._sum.amount ?? 0) - (refundByMethod.find((x) => x.method === m.method)?._sum.amount ?? 0)])),
    // صافي كل طريقة دفع بكودها: أساس قيد الحسابات الوسيطة (مدى، فيزا…) عند الترحيل
    byTender: Object.fromEntries((await tenderTotals(prisma, { ...where, status: 'PAID' }, { ...where, status: 'REFUNDED' })).map((t) => [t.code, t.total])),
  };
}

/**
 * فرع اشترته شركة الامتياز: شهور ما قبل تاريخ الشراء تخص المالك السابق، فلا تراها ولا تقفلها ولا تعيد فتحها.
 * الشهر الذي حدث فيه الشراء يقفله المركز (فيه أيام للمالكين).
 */
function ownsMonth(a: AdminContext, branchId: string, periodStart: Date) {
  const from = a.since?.[branchId];
  return !from || periodStart.toISOString().slice(0, 10) >= from;
}

@Controller('admin')
@UseGuards(AdminAuthGuard)
@RequirePermission('periods.close')
export class PeriodsController {
  constructor(private readonly prisma: PrismaService) {}

  /** حالة مزامنة كل الأجهزة */
  @Get('sync-status')
  @RequirePermission('periods.close', 'reports.view', 'org.branches')
  async syncStatus(@CurrentAdmin() a: AdminContext, @Query('branchId') branchId?: string) {
    const devices = await this.prisma.device.findMany({
      where: { branch: { companyId: a.companyId }, apiTokenHash: { not: null }, type: 'CASHIER', ...(branchId ? { branchId } : {}), ...(a.branchIds ? { branchId: { in: a.branchIds } } : {}) },
      select: { id: true, name: true, lastSeenAt: true, lastSyncAt: true, pendingCount: true, oldestPendingAt: true, branch: { select: { id: true, name: true } } },
      orderBy: [{ branch: { name: 'asc' } }, { name: 'asc' }],
    });
    const now = Date.now();
    return devices.map((d) => {
      const silentMin = d.lastSyncAt ? Math.round((now - d.lastSyncAt.getTime()) / 60000) : null;
      const state = d.pendingCount > 0 ? 'PENDING' : silentMin == null || silentMin > 60 ? 'SILENT' : 'OK';
      return { ...d, silentMinutes: silentMin, state };
    });
  }

  /** جاهزية إقفال شهر لفرع: الأجهزة التي قد تحمل مبيعات غير مرسلة من ذلك الشهر */
  @Get('periods/check')
  async check(@CurrentAdmin() a: AdminContext, @Query('branchId', ParseUUIDPipe) branchId: string, @Query('month') month: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month ?? '')) throw new BadRequestException('الشهر بصيغة YYYY-MM');
    const branch = await this.prisma.branch.findFirst({ where: { id: branchId, companyId: a.companyId } });
    if (!branch) throw new NotFoundException('الفرع غير موجود');
    const { start, end } = monthRange(month);
    if (!ownsMonth(a, branchId, start)) throw new ForbiddenException('هذا الشهر قبل انتقال الفرع لشركتكم');
    if (end.getTime() > Date.now()) {
      return { ready: false, reason: 'الشهر لم ينتهِ بعد', blockers: [], warnings: [], snapshot: await salesSnapshot(this.prisma, branchId, start, end) };
    }
    // كل أجهزة الكاشير للفرع (بما فيها المفصولة) — الحكم بالدليل لا بغياب الأجهزة
    const devices = await this.prisma.device.findMany({
      where: { branchId, type: 'CASHIER' },
      select: { id: true, name: true, lastSyncAt: true, pendingCount: true, oldestPendingAt: true, createdAt: true, apiTokenHash: true },
      orderBy: { name: 'asc' },
    });
    const fmt = (d: Date) => new Date(d.getTime() + 3 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
    const blockers: { device: string; reason: string }[] = [];
    const warnings: { device: string; reason: string }[] = [];
    const evidence: { device: string; status: 'OK' | 'PENDING' | 'SILENT' | 'NEVER' | 'NOT_IN_PERIOD' | 'UNLINKED'; detail: string }[] = [];
    for (const d of devices) {
      const linked = !!d.apiTokenHash;
      if (d.createdAt >= end) {
        // لم يكن موجودًا خلال الشهر فلا يمكن أن يحمل مبيعاته — يُعرض للشفافية فقط
        evidence.push({ device: d.name, status: 'NOT_IN_PERIOD', detail: `سُجّل ${fmt(d.createdAt)} بعد نهاية الشهر${d.lastSyncAt ? '' : ' · لم يتصل بالخادم بعد'}` });
        continue;
      }
      if (d.pendingCount > 0 && (!d.oldestPendingAt || d.oldestPendingAt < end)) {
        const r = `لديه ${d.pendingCount} طلب لم يُرسل بعد، منها ما يعود لهذا الشهر`;
        blockers.push({ device: d.name, reason: r });
        evidence.push({ device: d.name, status: 'PENDING', detail: r });
      } else if (!d.lastSyncAt) {
        const r = 'لم يتصل بالخادم أبدًا — لا يمكن التأكد من عدم وجود مبيعات عليه';
        warnings.push({ device: d.name, reason: r });
        evidence.push({ device: d.name, status: 'NEVER', detail: r });
      } else if (d.lastSyncAt < end) {
        const r = `آخر اتصال ${fmt(d.lastSyncAt)} — قبل نهاية الشهر، قد تكون عليه مبيعات لم تصل`;
        warnings.push({ device: d.name, reason: r });
        evidence.push({ device: d.name, status: linked ? 'SILENT' : 'UNLINKED', detail: linked ? r : `${r} (الجهاز مفصول)` });
      } else {
        evidence.push({ device: d.name, status: 'OK', detail: `اتصل ${fmt(d.lastSyncAt)} بعد نهاية الشهر ولا طلبات معلّقة` });
      }
    }
    const inPeriod = evidence.filter((e) => e.status !== 'NOT_IN_PERIOD').length;
    if (!inPeriod) {
      warnings.push({
        device: 'الفرع',
        reason: 'لم يكن لهذا الفرع أي جهاز كاشير مسجّل خلال هذا الشهر — لا يوجد ما يُثبت اكتمال المبيعات (قد تكون المبيعات في نظام آخر أو لم يبدأ التشغيل بعد)',
      });
    }
    const existing = await this.prisma.periodClose.findUnique({ where: { branchId_month: { branchId, month } } });
    return {
      ready: blockers.length === 0 && warnings.length === 0 && !existing,
      alreadyClosed: !!existing,
      blockers,
      warnings,
      devices: evidence,
      checkedDevices: inPeriod,
      snapshot: await salesSnapshot(this.prisma, branchId, start, end),
    };
  }

  @Post('periods/close')
  async close(@CurrentAdmin() a: AdminContext, @Body() dto: CloseDto) {
    const status = await this.check(a, dto.branchId, dto.month);
    if (status.alreadyClosed) throw new ConflictException('الشهر مقفل مسبقًا لهذا الفرع');
    if ('reason' in status && status.reason) throw new BadRequestException(status.reason);
    if ((status.blockers.length || status.warnings.length) && !dto.force) {
      throw new ConflictException({ message: 'توجد أجهزة لم تكتمل مزامنتها', blockers: status.blockers, warnings: status.warnings });
    }
    const { start, end } = monthRange(dto.month);
    return this.prisma.periodClose.create({
      data: {
        companyId: a.companyId, branchId: dto.branchId, month: dto.month, periodStart: start, periodEnd: end,
        closedById: a.userId, forced: !!dto.force && (status.blockers.length + status.warnings.length) > 0,
        snapshot: status.snapshot as unknown as Prisma.InputJsonValue, notes: dto.notes,
      },
    });
  }

  @Get('periods')
  @RequirePermission('periods.close', 'reports.view')
  async list(@CurrentAdmin() a: AdminContext) {
    const closes = await this.prisma.periodClose.findMany({ where: { companyId: a.companyId, ...(a.branchIds ? { branchId: { in: a.branchIds } } : {}) }, orderBy: [{ month: 'desc' }] });
    const late = await this.prisma.order.groupBy({
      by: ['branchId'],
      where: { companyId: a.companyId, lateSync: true, ...(a.branchIds ? { branchId: { in: a.branchIds } } : {}) },
      _count: true,
    });
    const branches = await this.prisma.branch.findMany({ where: { companyId: a.companyId }, select: { id: true, name: true } });
    return Promise.all(closes.filter((c) => ownsMonth(a, c.branchId, c.periodStart)).map(async (c) => {
      const lateAgg = await this.prisma.order.aggregate({
        where: { branchId: c.branchId, lateSync: true, businessDate: businessRange(c.periodStart, c.periodEnd) },
        _count: true,
        _sum: { total: true },
      });
      return {
        ...c,
        branch: branches.find((b) => b.id === c.branchId)?.name ?? '',
        lateOrders: lateAgg._count,
        lateTotal: lateAgg._sum.total ?? 0,
        _branchLate: late.find((l) => l.branchId === c.branchId)?._count ?? 0,
      };
    }));
  }

  /** الطلبات المتأخرة لفترة مقفلة (تسويات بعد الإقفال) */
  @Get('periods/:id/late')
  @RequirePermission('periods.close', 'reports.view')
  async lateOrders(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    const c = await this.prisma.periodClose.findFirst({ where: { id, companyId: a.companyId, ...(a.branchIds ? { branchId: { in: a.branchIds } } : {}) } });
    if (!c || !ownsMonth(a, c.branchId, c.periodStart)) throw new NotFoundException();
    const orders = await this.prisma.order.findMany({
      where: { branchId: c.branchId, lateSync: true, businessDate: businessRange(c.periodStart, c.periodEnd) },
      orderBy: { createdAt: 'asc' },
      select: { id: true, orderNumber: true, status: true, total: true, vatAmount: true, createdAt: true, syncedAt: true, device: { select: { name: true } } },
    });
    return { close: c, orders };
  }

  /** إعادة فتح شهر مقفل (يحتاج نفس الصلاحية؛ تبقى علامة "متأخرة" على الطلبات للتتبع) */
  @Delete('periods/:id')
  async reopen(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    const c = await this.prisma.periodClose.findFirst({ where: { id, companyId: a.companyId, ...(a.branchIds ? { branchId: { in: a.branchIds } } : {}) } });
    if (!c || !ownsMonth(a, c.branchId, c.periodStart)) throw new NotFoundException();
    await this.prisma.periodClose.delete({ where: { id } });
    return { reopened: true };
  }
}
