import {
  BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query, UseGuards,
} from '@nestjs/common';
import { IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin } from '../auth/admin-auth.guard';
import { can } from '../auth/permissions';
import { CurrentPlatform, PlatformCtx, PlatformGuard, PlatformRoles } from '../platform/platform.guard';
import { assertTeamMember } from '../platform/team-member';

const CATEGORIES = ['QUESTION', 'PROBLEM', 'REQUEST', 'BILLING'];
const PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'];
const STATUSES = ['NEW', 'OPEN', 'WAITING', 'RESOLVED', 'CLOSED'];

class OpenDto {
  @IsString() @MinLength(4) @MaxLength(140) subject: string;
  @IsString() @MinLength(5) @MaxLength(4000) body: string;
  @IsIn(CATEGORIES) category: string;
  @IsIn(['LOW', 'NORMAL', 'HIGH']) priority: string; // «عاجل» يحدده فريق الدعم
  @IsOptional() @IsObject() context?: Record<string, unknown>;
}
class ReplyDto {
  @IsString() @MinLength(1) @MaxLength(4000) body: string;
}
class CloseDto {
  @IsOptional() @IsInt() @Min(1) @Max(5) rating?: number;
}
class PlatformReplyDto {
  @IsString() @MinLength(1) @MaxLength(4000) body: string;
  /** ملاحظة داخلية لا تراها الشركة */
  @IsOptional() @IsBoolean() internal?: boolean;
  /** الحالة بعد الرد (الافتراضي: بانتظار رد الشركة) */
  @IsOptional() @IsIn(STATUSES) status?: string;
}
class PlatformSetDto {
  @IsOptional() @IsIn(STATUSES) status?: string;
  @IsOptional() @IsIn(PRIORITIES) priority?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() assignedToId?: string | null;
}

const OPEN_STATES = ['NEW', 'OPEN', 'WAITING'];

/**
 * الدعم الفني. الشركة: يفتح أي مستخدم تذكرة ويرى تذاكره، ومن لديه «بيانات المنشأة» يرى كل تذاكر المنشأة.
 * فريق المنصة (مالك/مدير/دعم): يرى كل التذاكر ويرد ويضيف ملاحظات داخلية ويُسند ويغيّر الحالة.
 */
@Controller()
export class SupportController {
  constructor(private readonly prisma: PrismaService) {}

  private seesAll = (a: AdminContext) => can(a.permissions, ['org.settings']);
  private async ownTicket(a: AdminContext, id: string) {
    const t = await this.prisma.supportTicket.findFirst({ where: { id, companyId: a.companyId } });
    if (!t || (!this.seesAll(a) && t.createdById !== a.userId)) throw new NotFoundException();
    return t;
  }

  // ───────────── جهة الشركة ─────────────

  @UseGuards(AdminAuthGuard)
  @Get('support/tickets')
  async list(@CurrentAdmin() a: AdminContext) {
    const list = await this.prisma.supportTicket.findMany({
      where: { companyId: a.companyId, ...(this.seesAll(a) ? {} : { createdById: a.userId }) },
      orderBy: { updatedAt: 'desc' },
      include: { _count: { select: { messages: { where: { internal: false } } } } },
    });
    return list.map(({ assignedToId, ...t }) => ({ ...t, needsYou: t.lastActorKind === 'PLATFORM' && t.status === 'WAITING' }));
  }

  /** عدد التذاكر التي ردّ عليها الدعم وتنتظرك (للشارة في القائمة) */
  @UseGuards(AdminAuthGuard)
  @Get('support/badge')
  async badge(@CurrentAdmin() a: AdminContext) {
    const n = await this.prisma.supportTicket.count({
      where: { companyId: a.companyId, status: 'WAITING', lastActorKind: 'PLATFORM', ...(this.seesAll(a) ? {} : { createdById: a.userId }) },
    });
    return { waiting: n };
  }

  @UseGuards(AdminAuthGuard)
  @Post('support/tickets')
  async open(@CurrentAdmin() a: AdminContext, @Body() dto: OpenDto) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: a.userId }, select: { name: true } });
    // العدّ والإنشاء تحت قفل المنشأة: طلبات متزامنة كانت تتجاوز الحد (15 طلبًا معًا فتحت 13 تذكرة)
    const t = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('support.open:' || ${a.companyId}))`;
      const recent = await tx.supportTicket.count({ where: { companyId: a.companyId, createdAt: { gte: new Date(Date.now() - 3600_000) } } });
      if (recent >= 10) throw new BadRequestException('فتحت تذاكر كثيرة خلال ساعة — أضف ما تريد كرد في تذكرة مفتوحة');
      return tx.supportTicket.create({ data: {
      companyId: a.companyId, createdById: a.userId, createdByName: user.name,
      subject: dto.subject.trim(), category: dto.category, priority: dto.priority,
      context: (dto.context ?? undefined) as Prisma.InputJsonValue | undefined,
      messages: { create: { authorKind: 'USER', authorId: a.userId, authorName: user.name, body: dto.body.trim() } },
      } });
    });
    return { id: t.id, number: t.number };
  }

  @UseGuards(AdminAuthGuard)
  @Get('support/tickets/:id')
  async get(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    const t = await this.ownTicket(a, id);
    const messages = await this.prisma.supportMessage.findMany({ where: { ticketId: id, internal: false }, orderBy: { createdAt: 'asc' } });
    const { assignedToId, ...rest } = t;
    return { ...rest, messages };
  }

  @UseGuards(AdminAuthGuard)
  @Post('support/tickets/:id/reply')
  @HttpCode(200)
  async reply(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReplyDto) {
    const t = await this.ownTicket(a, id);
    if (t.status === 'CLOSED') throw new BadRequestException('التذكرة مغلقة — افتح تذكرة جديدة');
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: a.userId }, select: { name: true } });
    await this.prisma.$transaction([
      this.prisma.supportMessage.create({ data: { ticketId: id, authorKind: 'USER', authorId: a.userId, authorName: user.name, body: dto.body.trim() } }),
      // رد الشركة يعيد التذكرة لقائمة فريق الدعم
      this.prisma.supportTicket.update({ where: { id }, data: { status: t.status === 'NEW' ? 'NEW' : 'OPEN', lastActorKind: 'USER' } }),
    ]);
    return { ok: true };
  }

  @UseGuards(AdminAuthGuard)
  @Post('support/tickets/:id/close')
  @HttpCode(200)
  async close(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CloseDto) {
    await this.ownTicket(a, id);
    await this.prisma.supportTicket.update({ where: { id }, data: { status: 'CLOSED', closedAt: new Date(), rating: dto.rating ?? null } });
    return { ok: true };
  }

  // ───────────── جهة فريق المنصة ─────────────

  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER', 'MANAGER', 'SUPPORT')
  @Get('platform/support')
  async pList(@Query('status') status?: string, @Query('mine') mine?: string, @CurrentPlatform() p?: PlatformCtx) {
    const where: Prisma.SupportTicketWhereInput = {
      ...(status === 'active' || !status ? { status: { in: OPEN_STATES } } : status === 'all' ? {} : { status }),
      ...(mine === '1' ? { assignedToId: p!.adminId } : {}),
    };
    const list = await this.prisma.supportTicket.findMany({
      where, orderBy: [{ updatedAt: 'desc' }], take: 300,
      include: { _count: { select: { messages: true } } },
    });
    const [companies, admins] = await Promise.all([
      this.prisma.company.findMany({ where: { id: { in: [...new Set(list.map((t) => t.companyId))] } }, select: { id: true, name: true, planRef: { select: { name: true } } } }),
      this.prisma.platformAdmin.findMany({ where: { isActive: true, role: { in: ['OWNER', 'MANAGER', 'SUPPORT'] } }, select: { id: true, name: true } }),
    ]);
    return {
      tickets: list.map((t) => ({
        ...t,
        company: companies.find((c) => c.id === t.companyId)?.name ?? '—',
        plan: companies.find((c) => c.id === t.companyId)?.planRef?.name ?? null,
        assignee: admins.find((x) => x.id === t.assignedToId)?.name ?? null,
        needsUs: t.status === 'NEW' || (t.status === 'OPEN' && t.lastActorKind === 'USER'),
      })),
      team: admins,
    };
  }

  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER', 'MANAGER', 'SUPPORT')
  @Get('platform/support/badge')
  async pBadge() {
    const n = await this.prisma.supportTicket.count({ where: { OR: [{ status: 'NEW' }, { status: 'OPEN', lastActorKind: 'USER' }] } });
    return { needsUs: n };
  }

  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER', 'MANAGER', 'SUPPORT')
  @Get('platform/support/:id')
  async pGet(@Param('id', ParseUUIDPipe) id: string) {
    const t = await this.prisma.supportTicket.findUnique({ where: { id }, include: { messages: { orderBy: { createdAt: 'asc' } } } });
    if (!t) throw new NotFoundException();
    const c = await this.prisma.company.findUnique({ where: { id: t.companyId }, select: { id: true, name: true, status: true, isDemo: true, planRef: { select: { name: true } } } });
    return { ...t, company: c };
  }

  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER', 'MANAGER', 'SUPPORT')
  @Post('platform/support/:id/reply')
  @HttpCode(200)
  async pReply(@CurrentPlatform() p: PlatformCtx, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PlatformReplyDto) {
    const t = await this.prisma.supportTicket.findUnique({ where: { id } });
    if (!t) throw new NotFoundException();
    if (t.status === 'CLOSED' && !dto.internal) throw new ForbiddenException('التذكرة أغلقها العميل');
    const internal = dto.internal === true;
    await this.prisma.$transaction([
      this.prisma.supportMessage.create({ data: { ticketId: id, authorKind: 'PLATFORM', authorId: p.adminId, authorName: p.name, body: dto.body.trim(), internal } }),
      this.prisma.supportTicket.update({ where: { id }, data: internal
        ? { ...(t.status === 'NEW' ? { status: 'OPEN' } : {}), ...(t.assignedToId ? {} : { assignedToId: p.adminId }) }
        : {
          status: dto.status ?? 'WAITING', lastActorKind: 'PLATFORM', ...(t.assignedToId ? {} : { assignedToId: p.adminId }),
          ...(dto.status === 'RESOLVED' || dto.status === 'CLOSED' ? { closedAt: new Date() } : {}),
        } }),
    ]);
    return { ok: true };
  }

  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER', 'MANAGER', 'SUPPORT')
  @Post('platform/support/:id/set')
  @HttpCode(200)
  async pSet(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PlatformSetDto) {
    if (!(await this.prisma.supportTicket.findUnique({ where: { id } }))) throw new NotFoundException();
    await assertTeamMember(this.prisma, dto.assignedToId, ['OWNER', 'MANAGER', 'SUPPORT']);
    await this.prisma.supportTicket.update({ where: { id }, data: {
      ...(dto.status ? { status: dto.status, ...(dto.status === 'CLOSED' || dto.status === 'RESOLVED' ? { closedAt: new Date() } : {}) } : {}),
      ...(dto.priority ? { priority: dto.priority } : {}),
      ...(dto.assignedToId !== undefined ? { assignedToId: dto.assignedToId || null } : {}),
    } });
    return { ok: true };
  }
}
