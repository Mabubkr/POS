import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { IsArray, IsDateString, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { dateOnly, dayBounds, DEFAULT_TZ, ymd } from '../org/business-day';

class SyncCheckDto {
  @IsDateString() untilDate: string;
  @IsOptional() @IsArray() @IsUUID('all', { each: true }) branchIds?: string[];
  @IsOptional() @IsString() @MaxLength(200) note?: string;
}

class CloseDto {
  @IsString() @MinLength(3, { message: 'اكتب سبب إنهاء الطلب' }) @MaxLength(200) reason: string;
}

type DeviceEvidence = { name: string; status: 'OK' | 'PENDING' | 'SILENT' | 'NEVER' | 'UNLINKED'; detail: string };
type BranchResult = { status: string; detail: string; devices: DeviceEvidence[] };

const fmt = (d: Date) => new Date(d.getTime() + 3 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');

/**
 * التحقق من وصول مبيعات الفروع حتى نهاية يوم عمل:
 * الفرع مكتمل إذا اتصلت كل أجهزة الكاشير التي كانت موجودة قبل نهاية يومه بعد نهايته، وليس عليها طلب معلّق من قبلها.
 * نتيجة كل فرع تُحفظ مع الطلب؛ إعادة الفحص لا تمس المكتمل (يبقى بوقت اكتماله) وتتابع الباقي فقط.
 */
@Controller('admin/sync-checks')
@UseGuards(AdminAuthGuard)
@RequirePermission('periods.close', 'reports.view')
export class SyncChecksController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@CurrentAdmin() a: AdminContext) {
    const rows = await this.prisma.syncCheck.findMany({
      where: { companyId: a.companyId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { branches: { select: { status: true, branchId: true } } },
    });
    // المستخدم المحصور في فروع يرى طلبات فروعه فقط، وعدّادها لفروعه
    return rows
      .map((r) => ({ ...r, branches: r.branches.filter((b) => !a.branchIds || a.branchIds.includes(b.branchId)) }))
      .filter((r) => r.branches.length)
      .map(({ branches, ...r }) => ({
        ...r, untilDate: ymd(r.untilDate), total: branches.length,
        complete: branches.filter((b) => b.status === 'COMPLETE').length,
      }));
  }

  @Get(':id')
  async get(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    const c = await this.prisma.syncCheck.findFirst({ where: { id, companyId: a.companyId }, include: { branches: true } });
    if (!c) throw new NotFoundException('الطلب غير موجود');
    const mine = c.branches.filter((b) => !a.branchIds || a.branchIds.includes(b.branchId));
    const names = await this.prisma.branch.findMany({ where: { id: { in: mine.map((b) => b.branchId) } }, select: { id: true, name: true, code: true } });
    const ORDER: Record<string, number> = { PENDING: 0, SILENT: 1, NO_DEVICE: 2, NOT_ENDED: 3, COMPLETE: 4 };
    return {
      id: c.id, untilDate: ymd(c.untilDate), note: c.note, status: c.status, createdAt: c.createdAt, lastRunAt: c.lastRunAt, doneAt: c.doneAt,
      branches: mine.map((b) => {
        const n = names.find((x) => x.id === b.branchId);
        return { ...b, branchName: n?.name ?? '', branchCode: n?.code ?? null };
      }).sort((x, y) => (ORDER[x.status] ?? 9) - (ORDER[y.status] ?? 9) || x.branchName.localeCompare(y.branchName)),
    };
  }

  /** طلب جديد حتى تاريخ: يفحص كل فروع النطاق (أو المختارة) فورًا */
  @Post()
  async create(@CurrentAdmin() a: AdminContext, @Body() dto: SyncCheckDto) {
    const until = dateOnly(dto.untilDate.slice(0, 10));
    const where: Prisma.BranchWhereInput = { companyId: a.companyId, isActive: true };
    let ids = dto.branchIds?.length ? dto.branchIds : null;
    if (a.branchIds) ids = ids ? ids.filter((x) => a.branchIds!.includes(x)) : a.branchIds;
    if (ids) where.id = { in: ids };
    const branches = await this.prisma.branch.findMany({ where, select: { id: true } });
    if (!branches.length) throw new BadRequestException('لا فروع في النطاق المختار');
    const check = await this.prisma.syncCheck.create({
      data: { companyId: a.companyId, untilDate: until, note: dto.note?.trim() || null, createdById: a.userId ?? null },
    });
    await this.run(a, check.id, branches.map((b) => b.id), true);
    return this.get(a, check.id);
  }

  /**
   * إنهاء طلب قديم لم يكتمل (لم يعد مطلوبًا، أو فرع مغلق لن يتصل): يبقى بنتائجه للرجوع إليها
   * ويخرج من «المفتوح». يُنهيه من أنشأه أو الإدارة المركزية، ولا يُعاد فحصه بعدها.
   */
  @Post(':id/close')
  @RequirePermission('periods.close')
  async close(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CloseDto) {
    const c = await this.prisma.syncCheck.findFirst({ where: { id, companyId: a.companyId } });
    if (!c) throw new NotFoundException('الطلب غير موجود');
    if (a.branchIds && c.createdById !== a.userId) throw new ForbiddenException('يُنهي الطلب من أنشأه أو الإدارة المركزية');
    const why = dto.reason.trim();
    const n = await this.prisma.syncCheck.updateMany({
      where: { id, status: 'OPEN' },
      data: { status: 'CLOSED', doneAt: new Date(), note: [c.note, `أُنهي: ${why}`].filter(Boolean).join(' — ').slice(0, 400) },
    });
    if (!n.count) throw new ConflictException('الطلب ليس مفتوحًا');
    return this.get(a, id);
  }

  /** إعادة الفحص: الفروع غير المكتملة فقط؛ يعيد أسماء ما اكتمل الآن */
  @Post(':id/recheck')
  async recheck(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    const c = await this.prisma.syncCheck.findFirst({ where: { id, companyId: a.companyId }, include: { branches: true } });
    if (!c) throw new NotFoundException('الطلب غير موجود');
    if (c.status === 'CLOSED') throw new ConflictException('الطلب مُنهى؛ أنشئ طلبًا جديدًا');
    const open = c.branches.filter((b) => b.status !== 'COMPLETE' && (!a.branchIds || a.branchIds.includes(b.branchId)));
    const before = new Set(open.map((b) => b.branchId));
    await this.run(a, id, [...before], false);
    const after = await this.get(a, id);
    return { ...after, newlyComplete: after.branches.filter((b) => before.has(b.branchId) && b.status === 'COMPLETE').map((b) => b.branchName) };
  }

  private async run(a: AdminContext, checkId: string, branchIds: string[], first: boolean) {
    const check = await this.prisma.syncCheck.findUniqueOrThrow({ where: { id: checkId } });
    const company = await this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { dayCutoffMinutes: true } });
    const branches = await this.prisma.branch.findMany({
      where: { id: { in: branchIds } }, select: { id: true, dayCutoffMinutes: true, timezone: true },
    });
    const devices = await this.prisma.device.findMany({
      where: { branchId: { in: branchIds }, type: 'CASHIER' },
      select: { branchId: true, name: true, lastSyncAt: true, pendingCount: true, oldestPendingAt: true, createdAt: true, apiTokenHash: true },
      orderBy: { name: 'asc' },
    });
    const sales = await this.prisma.order.groupBy({
      by: ['branchId'],
      where: { branchId: { in: branchIds }, businessDate: check.untilDate, status: 'PAID' },
      _count: true, _sum: { subtotal: true },
    });
    const now = new Date();
    for (const b of branches) {
      const { end } = dayBounds(check.untilDate, b.dayCutoffMinutes ?? company.dayCutoffMinutes, b.timezone || DEFAULT_TZ);
      const r = this.evaluate(end, now, devices.filter((d) => d.branchId === b.id));
      const s = sales.find((x) => x.branchId === b.id);
      const data = {
        status: r.status, detail: r.detail, devices: r.devices as unknown as Prisma.InputJsonValue,
        orders: s?._count ?? 0, net: s?._sum.subtotal ?? 0, checkedAt: now,
      };
      await this.prisma.syncCheckBranch.upsert({
        where: { checkId_branchId: { checkId, branchId: b.id } },
        create: { checkId, branchId: b.id, ...data, completedAt: r.status === 'COMPLETE' ? now : null },
        // المكتمل لا يُعاد فحصه، فالتحديث هنا لغير المكتمل فقط
        update: { ...data, completedAt: r.status === 'COMPLETE' ? now : null },
      });
    }
    const left = await this.prisma.syncCheckBranch.count({ where: { checkId, status: { not: 'COMPLETE' } } });
    await this.prisma.syncCheck.update({
      where: { id: checkId },
      data: { lastRunAt: now, ...(left === 0 ? { status: 'DONE', doneAt: now } : first ? {} : { status: 'OPEN' }) },
    });
  }

  /** حكم فرع واحد من أدلة أجهزته */
  private evaluate(
    end: Date, now: Date,
    devices: { name: string; lastSyncAt: Date | null; pendingCount: number; oldestPendingAt: Date | null; createdAt: Date; apiTokenHash: string | null }[],
  ): BranchResult {
    if (end > now) return { status: 'NOT_ENDED', detail: `يوم العمل ينتهي في الفرع ${fmt(end)}؛ أعد الفحص بعده`, devices: [] };
    const ev: DeviceEvidence[] = [];
    for (const d of devices.filter((x) => x.createdAt < end)) {
      if (d.pendingCount > 0 && (!d.oldestPendingAt || d.oldestPendingAt < end)) {
        ev.push({ name: d.name, status: 'PENDING', detail: `عليه ${d.pendingCount} طلب لم يُرسل، منها ما قبل نهاية اليوم` });
      } else if (!d.lastSyncAt) {
        ev.push({ name: d.name, status: 'NEVER', detail: 'لم يتصل بالخادم أبدًا' });
      } else if (d.lastSyncAt < end) {
        const unlinked = !d.apiTokenHash;
        ev.push({
          name: d.name, status: unlinked ? 'UNLINKED' : 'SILENT',
          detail: `آخر اتصال ${fmt(d.lastSyncAt)} قبل نهاية اليوم${unlinked ? ' — الجهاز مفصول، راجع مبيعاته يدويًا' : ''}`,
        });
      } else {
        ev.push({ name: d.name, status: 'OK', detail: `اتصل ${fmt(d.lastSyncAt)} ولا طلبات معلّقة` });
      }
    }
    if (!ev.length) return { status: 'NO_DEVICE', detail: 'لا جهاز كاشير في الفرع خلال الفترة', devices: [] };
    const pending = ev.filter((e) => e.status === 'PENDING');
    const silent = ev.filter((e) => e.status !== 'OK' && e.status !== 'PENDING');
    if (pending.length) return { status: 'PENDING', detail: pending.map((e) => `${e.name}: ${e.detail}`).join(' · '), devices: ev };
    if (silent.length) return { status: 'SILENT', detail: silent.map((e) => `${e.name}: ${e.detail}`).join(' · '), devices: ev };
    return { status: 'COMPLETE', detail: `كل الأجهزة (${ev.length}) اتصلت بعد نهاية اليوم`, devices: ev };
  }
}
