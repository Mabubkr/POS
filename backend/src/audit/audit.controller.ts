import { BadRequestException, Controller, Get, Query, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';

/** تاريخ المدخل: غير صالح = 400 (كان يصل إلى Prisma فيرجع 500) */
const parse = (s: string, what: string) => {
  const d = new Date(s);
  if (Number.isNaN(+d)) throw new BadRequestException(`تاريخ غير صالح: ${what}`);
  return d;
};
/** رموز LIKE الخاصة في نص البحث تُعامل حرفيًا */
const likeSafe = (q: string) => q.replace(/[\\%_]/g, '\\/** عرض سجل التدقيق مع الفلاتر */');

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
    if (userId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) throw new BadRequestException('معرّف المستخدم غير صالح');
    const gte = from ? parse(`${from}T00:00:00+03:00`, 'from') : undefined;
    // الحد الأعلى: الأصغر بين نهاية يوم «to» و«before» (الترقيم لا يوسّع الفترة)
    const uppers = [
      ...(to ? [new Date(parse(`${to}T00:00:00+03:00`, 'to').getTime() + 86400_000)] : []),
      ...(before ? [parse(before, 'before')] : []),
    ];
    const lt = uppers.length ? new Date(Math.min(...uppers.map((d) => +d))) : undefined;
    const search = q ? likeSafe(q) : '';
    const where: Prisma.AuditLogWhereInput = {
      companyId: a.companyId,
      ...(userId ? { userId } : {}),
      ...(entity ? { entity } : {}),
      ...(entityId ? { entityId } : {}),
      ...(action ? { action: { startsWith: action } } : {}),
      ...(q ? { OR: [{ entityName: { contains: search, mode: 'insensitive' } }, { label: { contains: search } }, { userName: { contains: search, mode: 'insensitive' } }] } : {}),
      createdAt: { ...(gte ? { gte } : {}), ...(lt ? { lt } : {}) },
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
