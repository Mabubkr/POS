import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';

/** عرض سجل التدقيق مع الفلاتر */
@Controller('admin/audit')
@UseGuards(AdminAuthGuard)
export class AuditController {
  constructor(private readonly prisma: PrismaService) {}

  @RequirePermission('audit.view')
  @Get()
  async list(
    @CurrentAdmin() a: AdminContext,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('userId') userId?: string,
    @Query('entity') entity?: string,
    @Query('entityId') entityId?: string,
    @Query('action') action?: string,
    @Query('q') q?: string,
    @Query('before') before?: string, // ترقيم: أحداث أقدم من هذا الوقت
  ) {
    const where: Prisma.AuditLogWhereInput = {
      companyId: a.companyId,
      ...(userId ? { userId } : {}),
      ...(entity ? { entity } : {}),
      ...(entityId ? { entityId } : {}),
      ...(action ? { action: { startsWith: action } } : {}),
      ...(q ? { OR: [{ entityName: { contains: q, mode: 'insensitive' } }, { label: { contains: q } }, { userName: { contains: q, mode: 'insensitive' } }] } : {}),
      createdAt: {
        ...(from ? { gte: new Date(`${from}T00:00:00+03:00`) } : {}),
        ...(to ? { lt: new Date(new Date(`${to}T00:00:00+03:00`).getTime() + 86400_000) } : {}),
        ...(before ? { lt: new Date(before) } : {}),
      },
    };
    const take = 100;
    const rows = await this.prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, take: take + 1 });
    const users = await this.prisma.auditLog.groupBy({ by: ['userId', 'userName'], where: { companyId: a.companyId, userId: { not: null } } });
    return {
      rows: rows.slice(0, take),
      more: rows.length > take,
      users: users.map((u) => ({ id: u.userId!, name: u.userName ?? '—' })),
    };
  }
}
