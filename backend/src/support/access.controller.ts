import { BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import type { Request } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { can } from '../auth/permissions';
import { signJwt } from '../auth/crypto';
import { activeGrant, forgetGrant, supportUserId } from '../auth/support-access';
import { CurrentPlatform, PlatformCtx, PlatformGuard, PlatformRoles } from '../platform/platform.guard';

/** المدد المسموحة لإذن الدخول بالساعات */
const HOURS = [1, 4, 24, 72] as const;
/** أقصى مدة لجلسة دعم واحدة (يدخل العضو من جديد بعدها ما دام الإذن ساريًا) */
const SESSION_HOURS = 2;

class GrantDto {
  @IsIn(HOURS as unknown as number[]) hours!: number;
  @IsIn(['READ', 'EDIT']) mode!: 'READ' | 'EDIT';
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
  @IsOptional() @IsUUID() ticketId?: string;
}

const ipOf = (req: Request) => req.ip ?? null; // trust proxy في main.ts
const view = (g: { id: string; mode: string; reason: string | null; ticketId: string | null; grantedByName: string; expiresAt: Date; revokedAt: Date | null; revokedByName: string | null; lastUsedAt: Date | null; lastUsedBy: string | null; useCount: number; createdAt: Date }) => ({
  id: g.id, mode: g.mode, reason: g.reason, ticketId: g.ticketId, grantedByName: g.grantedByName, expiresAt: g.expiresAt,
  revokedAt: g.revokedAt, revokedByName: g.revokedByName, lastUsedAt: g.lastUsedAt, lastUsedBy: g.lastUsedBy, useCount: g.useCount, createdAt: g.createdAt,
  state: g.revokedAt ? 'REVOKED' : +g.expiresAt <= Date.now() ? 'EXPIRED' : 'ACTIVE',
});

/**
 * دخول الدعم الفني المؤقت:
 *  ١) مدير المنشأة يمنح الإذن (مدة محددة، قراءة فقط أو قراءة وتعديل) ويستطيع إلغاءه في أي لحظة.
 *  ٢) عضو الدعم في فريق المنصة يدخل بجلسة لا تتجاوز ساعتين ولا تتجاوز مدة الإذن، دون أي كلمة مرور.
 *  ٣) كل دخول وكل تعديل يُسجَّل في سجل تدقيق المنشأة باسم عضو الفريق.
 */
@Controller()
export class SupportAccessController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  // ───── جهة المنشأة ─────

  /** الإذن الحالي وسجل الأذونات السابقة */
  @UseGuards(AdminAuthGuard)
  @RequirePermission('org.users')
  @Get('admin/support-access')
  async list(@CurrentAdmin() a: AdminContext) {
    const list = await this.prisma.supportAccess.findMany({ where: { companyId: a.companyId }, orderBy: { createdAt: 'desc' }, take: 20 });
    const all = list.map(view);
    return { active: all.find((g) => g.state === 'ACTIVE') ?? null, history: all };
  }

  /** لشريط التنبيه في لوحة التحكم: هل يوجد إذن ساري؟ (لمن يملك إدارة الموظفين) */
  @UseGuards(AdminAuthGuard)
  @Get('admin/support-access/status')
  async status(@CurrentAdmin() a: AdminContext) {
    if (!can(a.permissions, ['org.users'])) return { active: null };
    const g = await activeGrant(this.prisma, a.companyId);
    return { active: g ? view(g) : null };
  }

  @UseGuards(AdminAuthGuard)
  @RequirePermission('org.users')
  @Post('admin/support-access')
  async grant(@CurrentAdmin() a: AdminContext, @Body() dto: GrantDto, @Req() req: Request) {
    if (dto.ticketId && !(await this.prisma.supportTicket.findFirst({ where: { id: dto.ticketId, companyId: a.companyId } }))) {
      throw new BadRequestException('التذكرة غير موجودة');
    }
    const me = await this.prisma.user.findUniqueOrThrow({ where: { id: a.userId }, select: { name: true } });
    // إذن واحد ساري فقط: الجديد يحل محل القديم. القفل يمنع طلبين متوازيين من ترك إذنين ساريين
    const { g, olds } = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${a.companyId}))`;
      const olds = await tx.supportAccess.findMany({ where: { companyId: a.companyId, revokedAt: null, expiresAt: { gt: new Date() } }, select: { id: true } });
      if (olds.length) {
        await tx.supportAccess.updateMany({
          where: { id: { in: olds.map((o) => o.id) } },
          data: { revokedAt: new Date(), revokedByName: `${me.name} (استُبدل بإذن جديد)` },
        });
      }
      const g = await tx.supportAccess.create({
        data: {
          companyId: a.companyId, mode: dto.mode, reason: dto.reason?.trim() || null, ticketId: dto.ticketId ?? null,
          grantedById: a.userId, grantedByName: me.name, expiresAt: new Date(Date.now() + dto.hours * 3600_000),
        },
      });
      return { g, olds };
    });
    for (const o of olds) forgetGrant(o.id);
    if (g.ticketId) {
      await this.prisma.supportMessage.create({
        data: {
          ticketId: g.ticketId, authorKind: 'USER', authorId: a.userId, authorName: me.name,
          body: `سمحتُ لفريق الدعم بالدخول إلى حساب المنشأة (${dto.mode === 'EDIT' ? 'قراءة وتعديل' : 'قراءة فقط'}) لمدة ${dto.hours} ساعة.`,
        },
      }).catch(() => undefined);
    }
    await this.audit.record({
      companyId: a.companyId, userId: a.userId, userName: me.name, action: 'support.grant',
      label: `منح فريق الدعم إذن دخول (${dto.mode === 'EDIT' ? 'قراءة وتعديل' : 'قراءة فقط'}) لمدة ${dto.hours} ساعة`,
      entity: 'support_access', entityId: g.id, meta: { hours: dto.hours, mode: dto.mode, reason: g.reason, ticketId: g.ticketId }, ip: ipOf(req),
    });
    return view(g);
  }

  /** إلغاء الإذن: الجلسات المفتوحة تتوقف خلال ثوانٍ */
  @UseGuards(AdminAuthGuard)
  @RequirePermission('org.users')
  @Post('admin/support-access/:id/revoke')
  @HttpCode(200)
  async revoke(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const g = await this.prisma.supportAccess.findFirst({ where: { id, companyId: a.companyId } });
    if (!g) throw new NotFoundException();
    if (g.revokedAt || +g.expiresAt <= Date.now()) return view(g);
    const me = await this.prisma.user.findUniqueOrThrow({ where: { id: a.userId }, select: { name: true } });
    const u = await this.prisma.supportAccess.update({ where: { id }, data: { revokedAt: new Date(), revokedByName: me.name } });
    forgetGrant(id);
    await this.audit.record({
      companyId: a.companyId, userId: a.userId, userName: me.name, action: 'support.revoke', label: 'إلغاء إذن دخول فريق الدعم',
      entity: 'support_access', entityId: id, ip: ipOf(req),
    });
    return view(u);
  }

  // ───── جهة فريق المنصة ─────

  /** حالة الإذن لمنشأة (يظهر في تفاصيل الشركة) */
  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER', 'MANAGER', 'SUPPORT')
  @Get('platform/companies/:id/support-access')
  async platformStatus(@Param('id', ParseUUIDPipe) id: string) {
    const g = await activeGrant(this.prisma, id);
    return { active: g ? view(g) : null };
  }

  /** بدء جلسة دعم: رمز دخول مؤقت للوحة المنشأة، بشرط وجود إذن ساري منها */
  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER', 'MANAGER', 'SUPPORT')
  @Post('platform/companies/:id/support-session')
  @HttpCode(200)
  async session(@CurrentPlatform() p: PlatformCtx, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const company = await this.prisma.company.findUnique({ where: { id }, select: { id: true, status: true } });
    if (!company) throw new NotFoundException();
    const g = await activeGrant(this.prisma, id);
    if (!g) throw new BadRequestException('لا يوجد إذن دخول ساري من المنشأة — اطلب من مديرها منح الإذن من صفحة «الدعم الفني» في لوحة التحكم');
    const userId = await supportUserId(this.prisma, id);
    const hours = Math.min(SESSION_HOURS, (+g.expiresAt - Date.now()) / 3600_000);
    const token = signJwt({ sub: userId, companyId: id, permissions: ['*'], scope: 'support', sg: g.id, sa: p.adminId, sn: p.name }, hours);
    await this.prisma.supportAccess.update({ where: { id: g.id }, data: { lastUsedAt: new Date(), lastUsedBy: p.name, useCount: { increment: 1 } } });
    await this.audit.record({
      companyId: id, userId: null, userName: `${p.name} (الدعم الفني)`, action: 'support.session',
      label: `دخول فريق الدعم الفني إلى الحساب (${g.mode === 'EDIT' ? 'قراءة وتعديل' : 'قراءة فقط'})`,
      entity: 'support_access', entityId: g.id, meta: { platformAdminId: p.adminId, mode: g.mode }, ip: ipOf(req),
    });
    return { token, mode: g.mode, expiresAt: new Date(Math.min(+g.expiresAt, Date.now() + SESSION_HOURS * 3600_000)) };
  }
}
