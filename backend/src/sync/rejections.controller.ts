import { Body, Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { SyncService } from './sync.service';

class DismissDto {
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

/**
 * ما رفضه الخادم من أجهزة الكاشير: يظهر للإدارة مع سببه، ويمكن إعادة معالجته بعد إصلاح السبب
 * (مثل صنف حُذف أو طريقة دفع أُوقفت) أو تجاهله بملاحظة. لا تضيع مبيعة بصمت.
 */
@Controller('admin/sync-rejections')
@UseGuards(AdminAuthGuard)
@RequirePermission('periods.close')
export class SyncRejectionsController {
  constructor(private readonly prisma: PrismaService, private readonly sync: SyncService) {}

  private async who(a: AdminContext) {
    return (await this.prisma.user.findUnique({ where: { id: a.userId }, select: { name: true } }))?.name ?? 'الإدارة';
  }

  private async own(a: AdminContext, id: string) {
    const r = await this.prisma.syncRejection.findFirst({ where: { id, companyId: a.companyId } });
    if (!r) throw new NotFoundException();
    if (a.branchIds && !a.branchIds.includes(r.branchId)) throw new ForbiddenException('هذا الفرع خارج صلاحيتك');
    return r;
  }

  @Get()
  async list(@CurrentAdmin() a: AdminContext, @Query('all') all?: string) {
    const rows = await this.prisma.syncRejection.findMany({
      where: {
        companyId: a.companyId,
        ...(a.branchIds ? { branchId: { in: a.branchIds } } : {}),
        ...(all === '1' ? {} : { resolvedAt: null }),
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true, branchId: true, deviceId: true, kind: true, refId: true, orderNumber: true, total: true, reason: true,
        attempts: true, createdAt: true, lastAt: true, resolvedAt: true, resolution: true, resolvedBy: true, note: true,
      },
    });
    const [branches, devices] = await Promise.all([
      this.prisma.branch.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.branchId))] } }, select: { id: true, name: true } }),
      this.prisma.device.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.deviceId))] } }, select: { id: true, name: true } }),
    ]);
    const bn = new Map(branches.map((b) => [b.id, b.name]));
    const dn = new Map(devices.map((d) => [d.id, d.name]));
    const open = await this.prisma.syncRejection.count({
      where: { companyId: a.companyId, resolvedAt: null, ...(a.branchIds ? { branchId: { in: a.branchIds } } : {}) },
    });
    return { open, items: rows.map((r) => ({ ...r, branchName: bn.get(r.branchId) ?? '—', deviceName: dn.get(r.deviceId) ?? '—' })) };
  }

  @Post(':id/retry')
  async retry(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.own(a, id);
    const r = await this.sync.retryRejection(a.companyId, id, await this.who(a));
    if (!r) throw new NotFoundException();
    return { ok: r.ok, reason: r.reason };
  }

  @Post(':id/dismiss')
  async dismiss(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DismissDto) {
    const r = await this.own(a, id);
    if (r.resolvedAt) return { ok: true };
    await this.prisma.syncRejection.update({
      where: { id },
      data: { resolvedAt: new Date(), resolution: 'DISMISSED', resolvedBy: await this.who(a), note: dto.note?.trim() || null },
    });
    return { ok: true };
  }
}
