import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { InsightsService, Scope } from './insights.service';

const days = (v: string | undefined, def: number, allowed: number[]) => (allowed.includes(Number(v)) ? Number(v) : def);

/** التحليلات الذكية (خاصية «insights» في الباقة) — في نطاق فروع المستخدم */
@Controller('admin/insights')
@UseGuards(AdminAuthGuard)
export class InsightsController {
  constructor(private readonly insights: InsightsService) {}

  private scope(a: AdminContext): Scope {
    return { companyId: a.companyId, branchIds: a.branchIds ?? null };
  }

  @RequirePermission('insights.view')
  @Get('anomalies')
  anomalies(@CurrentAdmin() a: AdminContext, @Query('days') d?: string) {
    return this.insights.anomalies(this.scope(a), days(d, 7, [7, 14, 30]));
  }

  @RequirePermission('insights.view')
  @Get('menu')
  menu(@CurrentAdmin() a: AdminContext, @Query('days') d?: string) {
    return this.insights.menu(this.scope(a), days(d, 30, [14, 30, 60, 90]));
  }

  @RequirePermission('insights.view')
  @Get('digest')
  digest(@CurrentAdmin() a: AdminContext) {
    return this.insights.digest(this.scope(a));
  }
}
