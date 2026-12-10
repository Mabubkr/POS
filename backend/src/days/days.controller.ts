import { intersect } from '../auth/scope';
import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { IsInt, IsString, Max, Min, MinLength } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { resolveBranches } from '../org/branch-filter';
import { businessDateOf, dateOnly, ymd } from '../org/business-day';
import { BusinessDayService } from './business-day.service';
import { cashReasonLabel } from '../org/cash';

class RecountDto {
  /** النقد المعدود الصحيح بالهللة */
  @IsInt() @Min(0) @Max(100_000_000) counted: number;
  @IsString() @MinLength(3, { message: 'اكتب سبب التصحيح' }) reason: string;
}

/** تقرير نهاية اليوم: يوم العمل لكل فرع، حالته، وأرقامه المعتمدة */
@Controller('admin/business-days')
@UseGuards(AdminAuthGuard)
@RequirePermission('reports.view', 'periods.close')
export class DaysController {
  constructor(private readonly prisma: PrismaService, private readonly days: BusinessDayService) {}

  @Get()
  async list(
    @CurrentAdmin() a: AdminContext,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('branchId') branchId?: string,
    @Query('regionId') regionId?: string,
    @Query('ownership') ownership?: string,
    @Query('franchiseeId') franchiseeId?: string,
  ) {
    const re = /^\d{4}-\d{2}-\d{2}$/;
    const c = await this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { dayCutoffMinutes: true } });
    const today = ymd(businessDateOf(new Date(), c.dayCutoffMinutes));
    const f = from ?? today, t = to ?? today;
    if (!re.test(f) || !re.test(t)) throw new BadRequestException('صيغة التاريخ YYYY-MM-DD');
    if (f > t) throw new BadRequestException('تاريخ البداية بعد النهاية');
    if ((dateOnly(t).getTime() - dateOnly(f).getTime()) / 86400_000 > 92) throw new BadRequestException('الفترة حتى 92 يومًا');
    // نقفل ما انتهى قبل العرض حتى لا يظهر يوم مكتمل كمفتوح — أيام هذه المنشأة فقط وبحد أقصى،
    // والباقي تكمله المهمة الدورية (لا تنتظر الشاشة إقفال آلاف الأيام)
    await this.days.closeEligible(new Date(), a.companyId, 1000);
    const ids = intersect(await resolveBranches(this.prisma, a.companyId, { branchId, regionId, ownership, franchiseeId }), a.branchIds);
    return { today, ...(await this.days.list(a.companyId, dateOnly(f), dateOnly(t), ids, a.since)) };
  }

  /** حركات النقد في يوم عمل (إيداعات، مصروفات نثرية، فكة) بمن سجّلها ووافق عليها */
  @Get(':id/cash-movements')
  async cashMovements(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    const day = await this.prisma.businessDay.findFirst({ where: { id, companyId: a.companyId } });
    if (!day) throw new NotFoundException('اليوم غير موجود');
    const list = await this.prisma.cashMovement.findMany({ where: { branchId: day.branchId, businessDate: day.date }, orderBy: { createdAt: 'asc' } });
    const ids = [...new Set(list.flatMap((m) => [m.userId, m.approvedById]).filter((x): x is string => !!x))];
    const users = await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
    const name = (uid: string | null) => users.find((u) => u.id === uid)?.name ?? null;
    return list.map((m) => ({
      id: m.id, type: m.type, reason: m.reason, reasonLabel: cashReasonLabel(m.reason), amount: m.amount, note: m.note, reference: m.reference,
      createdAt: m.createdAt, user: name(m.userId), approvedBy: m.approvedById && m.approvedById !== m.userId ? name(m.approvedById) : null,
    }));
  }

  /** ورديات اليوم: من فتحها وأغلقها، والنقد المتوقع والمعدود والفرق، وأي تصحيح بعد الإغلاق */
  @Get(':id/shifts')
  async shifts(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    const day = await this.prisma.businessDay.findFirst({ where: { id, companyId: a.companyId, ...(a.branchIds ? { branchId: { in: a.branchIds } } : {}) } });
    if (!day) throw new NotFoundException('اليوم غير موجود');
    const list = await this.prisma.shift.findMany({ where: { branchId: day.branchId, businessDate: day.date }, orderBy: { openedAt: 'asc' } });
    const ids = [...new Set(list.flatMap((s) => [s.userId, s.countCorrectedById]).filter((x): x is string => !!x))];
    const users = await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
    const name = (uid: string | null) => users.find((u) => u.id === uid)?.name ?? null;
    // أصناف حُذفت من الطلبات قبل الدفع في كل وردية (عدد الوحدات وقيمتها)
    const rem = list.length
      ? await this.prisma.$queryRaw<{ sid: string; units: number; value: number }[]>`
          SELECT "shiftId"::text AS sid, SUM(quantity)::int AS units, COALESCE(SUM("unitPrice" * quantity), 0)::int AS value
          FROM "CartRemoval" WHERE "shiftId" = ANY(${list.map((s) => s.id)}::uuid[]) GROUP BY 1`
      : [];
    return list.map((s) => ({
      id: s.id, user: name(s.userId), removals: rem.find((r) => r.sid === s.id) ? { units: rem.find((r) => r.sid === s.id)!.units, value: rem.find((r) => r.sid === s.id)!.value } : { units: 0, value: 0 }, openedAt: s.openedAt, closedAt: s.closedAt, openingCash: s.openingCash,
      expectedCash: s.expectedCash, closingCash: s.closingCash,
      difference: s.closingCash != null && s.expectedCash != null ? s.closingCash - s.expectedCash : null,
      correction: s.countCorrectedAt
        ? { original: s.countedOriginal, at: s.countCorrectedAt, by: name(s.countCorrectedById), reason: s.countCorrectionReason }
        : null,
    }));
  }

  /** الأصناف التي حذفها الكاشير من طلبات لم تُدفع في هذه الوردية (للمراجعة) */
  @Get('shifts/:shiftId/removals')
  async shiftRemovals(@CurrentAdmin() a: AdminContext, @Param('shiftId', ParseUUIDPipe) shiftId: string) {
    const s = await this.prisma.shift.findFirst({
      where: { id: shiftId, branch: { companyId: a.companyId }, ...(a.branchIds ? { branchId: { in: a.branchIds } } : {}) },
      select: { id: true },
    });
    if (!s) throw new NotFoundException('الوردية غير موجودة');
    const rows = await this.prisma.cartRemoval.findMany({ where: { shiftId }, orderBy: { removedAt: 'asc' }, take: 1000 });
    return rows.map((r) => ({ id: r.id, name: r.name, unitPrice: r.unitPrice, quantity: r.quantity, cartTotal: r.cartTotal, removedAt: r.removedAt }));
  }

  /**
   * تصحيح النقد المعدود لوردية مغلقة (نقد لم يُعدّ، خطأ إدخال). لا تُفتح الوردية على الجهاز:
   * يبقى الرقم الأصلي محفوظًا مع من صحّح ولماذا، ويُحدَّث اليوم المقفل وتجميعاته. ممنوع في فترة مقفلة.
   */
  @Post('shifts/:shiftId/recount')
  @RequirePermission('shifts.recount')
  async recount(@CurrentAdmin() a: AdminContext, @Param('shiftId', ParseUUIDPipe) shiftId: string, @Body() dto: RecountDto) {
    const s = await this.prisma.shift.findFirst({
      where: { id: shiftId, branch: { companyId: a.companyId }, ...(a.branchIds ? { branchId: { in: a.branchIds } } : {}) },
    });
    if (!s) throw new NotFoundException('الوردية غير موجودة');
    if (!s.closedAt) throw new BadRequestException('الوردية مفتوحة بعد — يُدخل النقد المعدود عند إغلاقها في الكاشير');
    // الشهر يُقفل بأيام العمل (كالطلبات): وردية فُتحت بعد منتصف ليل آخر يوم تتبع الشهر المنتهي لا الجديد
    const at = new Date(s.businessDate.getTime() + 9 * 3600_000);
    const locked = await this.prisma.periodClose.findFirst({
      where: { branchId: s.branchId, periodStart: { lte: at }, periodEnd: { gt: at } },
      select: { month: true },
    });
    if (locked) throw new BadRequestException(`شهر ${locked.month} مقفل لهذا الفرع — أعد فتحه أولًا لتصحيح الوردية`);
    if (s.closingCash === dto.counted) throw new BadRequestException('المبلغ نفسه المسجّل حاليًا');
    const updated = await this.prisma.shift.update({
      where: { id: s.id },
      data: {
        closingCash: dto.counted,
        // الرقم الأصلي من الكاشير يبقى كما هو عبر كل التصحيحات
        countedOriginal: s.countCorrectedAt ? s.countedOriginal : s.closingCash,
        countCorrectedAt: new Date(),
        countCorrectedById: a.userId,
        countCorrectionReason: dto.reason.trim(),
      },
    });
    // اليوم المقفل: لقطته وتجميعاته تأخذ الرقم الجديد
    const company = await this.prisma.branch.findUniqueOrThrow({ where: { id: s.branchId }, select: { companyId: true } });
    await this.days.afterOrderChange(company.companyId, s.branchId, s.businessDate, 0);
    return {
      id: updated.id, closingCash: updated.closingCash, expectedCash: updated.expectedCash,
      difference: updated.expectedCash != null ? dto.counted - updated.expectedCash : null,
      previous: s.closingCash,
    };
  }

  /** إقفال اليوم الآن دون انتظار نهاية وقته (إن أُغلقت كل وردياته ووصلت كل طلبات أجهزته) */
  @Post(':id/close')
  @RequirePermission('periods.close')
  async close(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    const day = await this.prisma.businessDay.findFirst({ where: { id, companyId: a.companyId } });
    if (!day) throw new NotFoundException('اليوم غير موجود');
    if (day.status === 'CLOSED') return day;
    const why = await this.days.blocker(day.branchId, day.date, 0, new Date(), true);
    if (why) throw new BadRequestException(`لا يمكن إقفال اليوم: ${why}`);
    return this.days.requestClose(a.companyId, day.branchId, day.date, new Date());
  }
}
