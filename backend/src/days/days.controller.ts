import { BadRequestException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { resolveBranches } from '../org/branch-filter';
import { businessDateOf, dateOnly, ymd } from '../org/business-day';
import { BusinessDayService } from './business-day.service';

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
    if ((dateOnly(t).getTime() - dateOnly(f).getTime()) / 86400_000 > 92) throw new BadRequestException('الفترة حتى 92 يومًا');
    // نقفل ما انتهى قبل العرض حتى لا يظهر يوم مكتمل كمفتوح
    await this.days.closeEligible();
    const ids = await resolveBranches(this.prisma, a.companyId, { branchId, regionId, ownership, franchiseeId });
    return { today, ...(await this.days.list(a.companyId, dateOnly(f), dateOnly(t), ids)) };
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
