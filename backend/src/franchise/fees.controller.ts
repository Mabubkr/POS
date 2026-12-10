import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard, AdminContext, CurrentAdmin, RequirePermission } from '../auth/admin-auth.guard';
import { nextNumber } from '../inventory/ledger';
import { businessDateOf, ymd } from '../org/business-day';
import { franchiseeWindows } from '../org/ownership';

/** ضريبة القيمة المضافة على المستحقات (رسوم الامتياز والدعاية خدمة خاضعة للضريبة) */
const FEE_VAT_BP = 1500;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface BranchFee {
  branchId: string; code: string | null; name: string;
  invoices: number; sales: number; refunds: number; net: number;
  royalty: number; marketingBase: number; marketing: number; reached: boolean;
  /** فرع انتقل خلال الفترة: أيام ملكية هذه الشركة، وحد الدعاية المتناسب معها */
  owned?: { from: string; to: string }[]; threshold?: number | null;
}
export interface Statement {
  franchisee: { id: string; code: string; name: string; nameEn: string | null; vatNumber: string | null; crNumber: string | null };
  period: string; label: string; start: string; end: string; complete: boolean;
  royaltyBp: number; marketingBp: number; threshold: number | null;
  branches: BranchFee[];
  netSales: number; royalty: number; marketing: number; subtotal: number; vat: number; total: number;
}

/** الفترة الحسابية لشركة امتياز من شهر مختار: الشهر نفسه، أو ربعه للربعية */
function periodOf(month: string, feePeriod: string) {
  const [y, m] = month.split('-').map(Number);
  if (feePeriod === 'QUARTERLY') {
    const q = Math.floor((m - 1) / 3);
    const start = new Date(Date.UTC(y, q * 3, 1));
    const end = new Date(Date.UTC(y, q * 3 + 3, 0));
    return { key: `${y}-Q${q + 1}`, label: `الربع ${q + 1} من ${y}`, start, end };
  }
  const start = new Date(Date.UTC(y, m - 1, 1));
  const end = new Date(Date.UTC(y, m, 0));
  return { key: month, label: start.toLocaleDateString('ar-SA-u-ca-gregory-nu-latn', { month: 'long', year: 'numeric', timeZone: 'UTC' }), start, end };
}

const pct = (amount: number, bp: number) => Math.round((amount * bp) / 10000);

class IssueDto {
  @Matches(MONTH) month: string;
  @IsUUID() franchiseeId: string;
}
class VoidDto {
  @IsString() @MinLength(3) @MaxLength(200) reason: string;
}
class SapDto {
  @IsOptional() @IsString() @MaxLength(40) sapInvoiceNo?: string;
}

/**
 * مستحقات الامتياز (وثيقة الهيكل 7.6):
 *  - رسوم الامتياز = النسبة × صافي مبيعات الفرع قبل الضريبة للفترة
 *  - الدعاية والإعلان = النسبة × كامل صافي مبيعات الفرع إذا بلغت الحد خلال الفترة، وإلا لا شيء
 * الحد يُطبَّق على كل فرع على حدة، والنسب من إعدادات شركة الامتياز.
 */
@Controller('admin/franchise-fees')
@UseGuards(AdminAuthGuard)
export class FranchiseFeesController {
  constructor(private readonly prisma: PrismaService) {}

  /** الكشوف المحسوبة لكل شركات الامتياز للشهر (أو ربعه)، مع حالة الإصدار */
  @RequirePermission('franchise.fees')
  @Get()
  async list(@CurrentAdmin() a: AdminContext, @Query('month') month?: string) {
    const co = await this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { name: true, nameEn: true, vatNumber: true, crNumber: true, logoUrl: true, dayCutoffMinutes: true } });
    const today = businessDateOf(new Date(), co.dayCutoffMinutes);
    const m = month ?? ymd(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1))).slice(0, 7);
    if (!MONTH.test(m)) throw new BadRequestException('صيغة الشهر YYYY-MM');
    // المستخدم المحصور: شركة الامتياز الخاصة به، أو الشركات التي لها فروع في نطاقه (بفروع نطاقه فقط)
    const list = await this.prisma.franchisee.findMany({
      where: {
        companyId: a.companyId,
        ...(a.franchiseeId ? { id: a.franchiseeId } : a.branchIds ? { ownerships: { some: { branchId: { in: a.branchIds } } } } : {}),
      },
      orderBy: { code: 'asc' },
    });
    const statements = await Promise.all(list.map((f) => this.compute(a.companyId, f.id, m, today, a.franchiseeId ? null : a.branchIds)));
    const issued = await this.prisma.franchiseStatement.findMany({
      where: { companyId: a.companyId, voidedAt: null, OR: statements.map((s) => ({ franchiseeId: s.franchisee.id, period: s.period })) },
    });
    return {
      month: m,
      company: { name: co.name, nameEn: co.nameEn, vatNumber: co.vatNumber, crNumber: co.crNumber, logoUrl: co.logoUrl },
      feeVatBp: FEE_VAT_BP,
      rows: statements.map((s) => {
        const iss = issued.find((x) => x.franchiseeId === s.franchisee.id && x.period === s.period);
        const isActive = list.find((f) => f.id === s.franchisee.id)?.isActive ?? true;
        return {
          ...s, isActive,
          issued: iss ? {
            id: iss.id, number: iss.number, issuedAt: iss.issuedAt, sapInvoiceNo: iss.sapInvoiceNo,
            snapshot: iss.snapshot as unknown as Statement,
            // مبيعات وصلت أو تغيّرت بعد الإصدار
            lateDiff: s.total - iss.total,
          } : null,
        };
      }),
    };
  }

  /** سجل الكشوف الصادرة (ومنها الملغاة) لشركة امتياز */
  @RequirePermission('franchise.fees')
  @Get('history/:franchiseeId')
  history(@CurrentAdmin() a: AdminContext, @Param('franchiseeId', ParseUUIDPipe) franchiseeId: string) {
    if (a.branchIds && a.franchiseeId !== franchiseeId) return [];
    return this.prisma.franchiseStatement.findMany({
      where: { companyId: a.companyId, franchiseeId },
      orderBy: { periodStart: 'desc' },
      select: { id: true, number: true, period: true, netSales: true, royalty: true, marketing: true, vat: true, total: true, sapInvoiceNo: true, issuedAt: true, voidedAt: true, voidReason: true },
    });
  }

  /** إصدار الكشف: يُثبَّت بأرقامه، ولا يصدر لفترة لم تنتهِ */
  @RequirePermission('franchise.fees')
  @Post('issue')
  async issue(@CurrentAdmin() a: AdminContext, @Body() dto: IssueDto) {
    const co = await this.prisma.company.findUniqueOrThrow({ where: { id: a.companyId }, select: { dayCutoffMinutes: true } });
    const s = await this.compute(a.companyId, dto.franchiseeId, dto.month, businessDateOf(new Date(), co.dayCutoffMinutes));
    if (!s.complete) throw new BadRequestException(`الفترة (${s.label}) لم تنتهِ بعد؛ يُصدر الكشف بعد آخر يوم فيها`);
    if (!s.branches.length) throw new BadRequestException('لا توجد فروع مرتبطة بشركة الامتياز');
    const open = await this.prisma.businessDay.count({
      where: { branchId: { in: s.branches.map((b) => b.branchId) }, date: { gte: new Date(s.start), lte: new Date(s.end) }, status: 'OPEN' },
    });
    return this.prisma.$transaction(async (tx) => {
      // قفل على (شركة الامتياز، الفترة) حتى لا يُصدر طلبان متزامنان كشفين نشطين للفترة نفسها
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`franchise-statement:${dto.franchiseeId}:${s.period}`}))`;
      const dup = await tx.franchiseStatement.findFirst({ where: { franchiseeId: dto.franchiseeId, period: s.period, voidedAt: null } });
      if (dup) throw new BadRequestException(`صدر كشف هذه الفترة من قبل (${dup.number}); ألغِه أولًا لإعادة الإصدار`);
      const number = await nextNumber(tx, a.companyId, 'FRANCHISE_STATEMENT', 'FS');
      const st = await tx.franchiseStatement.create({
        data: {
          companyId: a.companyId, franchiseeId: dto.franchiseeId, number, period: s.period,
          periodStart: new Date(s.start), periodEnd: new Date(s.end), snapshot: s as unknown as Prisma.InputJsonValue,
          netSales: s.netSales, royalty: s.royalty, marketing: s.marketing, vat: s.vat, total: s.total, issuedById: a.userId,
        },
      });
      return { ...st, warning: open ? `${open} يوم عمل في الفترة لم يُقفل بعد؛ أي مبيعات تصل لاحقًا تظهر كفرق على الكشف` : null };
    });
  }

  /** رقم فاتورة المستحقات في SAP بعد إصدارها هناك */
  @RequirePermission('franchise.fees')
  @Put(':id/sap')
  async sap(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SapDto) {
    const st = await this.prisma.franchiseStatement.findFirst({ where: { id, companyId: a.companyId, voidedAt: null } });
    if (!st) throw new NotFoundException();
    return this.prisma.franchiseStatement.update({ where: { id }, data: { sapInvoiceNo: dto.sapInvoiceNo?.trim() || null } });
  }

  /** إلغاء كشف (لإعادة إصداره بأرقام محدثة). يبقى في السجل بسبب الإلغاء. */
  @RequirePermission('franchise.fees')
  @Delete(':id')
  async void(@CurrentAdmin() a: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VoidDto) {
    const st = await this.prisma.franchiseStatement.findFirst({ where: { id, companyId: a.companyId, voidedAt: null } });
    if (!st) throw new NotFoundException();
    const reason = dto.reason.trim();
    if (reason.length < 3) throw new BadRequestException('سبب الإلغاء 3 أحرف على الأقل');
    if (st.sapInvoiceNo) throw new BadRequestException(`للكشف فاتورة في SAP (${st.sapInvoiceNo}); أصدر إشعارًا دائنًا هناك ثم امسح رقمها هنا قبل الإلغاء`);
    return this.prisma.franchiseStatement.update({ where: { id }, data: { voidedAt: new Date(), voidedById: a.userId, voidReason: reason } });
  }

  /** حساب كشف شركة امتياز لفترة الشهر المختار (أو ربعه) */
  async compute(companyId: string, franchiseeId: string, month: string, today: Date, allowed: string[] | null = null): Promise<Statement> {
    if (!MONTH.test(month)) throw new BadRequestException('صيغة الشهر YYYY-MM');
    const f = await this.prisma.franchisee.findFirst({ where: { id: franchiseeId, companyId } });
    if (!f) throw new NotFoundException('شركة الامتياز غير موجودة');
    const p = periodOf(month, f.feePeriod);
    // الفروع حسب سجل الملكية: فرع انتقل خلال الفترة تُحسب له أيام ملكية هذه الشركة فقط
    const start = ymd(p.start), end = ymd(p.end);
    const windows = (await franchiseeWindows(this.prisma, companyId, franchiseeId, start, end)).filter((w) => !allowed || allowed.includes(w.branchId));
    const ids = [...new Set(windows.map((w) => w.branchId))];
    const branches = ids.length ? await this.prisma.branch.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, name: true }, orderBy: { code: 'asc' } }) : [];
    const rows = windows.length ? await this.prisma.$queryRaw<{ branchId: string; invoices: bigint; sales: bigint | null; refunds: bigint | null }[]>`
      WITH w(bid, f, t) AS (VALUES ${Prisma.join(windows.map((w) => Prisma.sql`(${w.branchId}::uuid, ${w.from}::date, ${w.to}::date)`))})
      SELECT o."branchId",
        COUNT(*) FILTER (WHERE o.status = 'PAID') AS invoices,
        SUM(o.subtotal) FILTER (WHERE o.status = 'PAID') AS sales,
        SUM(o.subtotal) FILTER (WHERE o.status = 'REFUNDED') AS refunds
      FROM "Order" o JOIN w ON o."branchId" = w.bid AND o."businessDate" BETWEEN w.f AND w.t
      WHERE o.status IN ('PAID', 'REFUNDED')
      GROUP BY o."branchId"` : [];
    const DAY = 86400_000;
    const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY) + 1;
    const periodDays = days(start, end);
    const fees: BranchFee[] = branches.map((b) => {
      const r = rows.find((x) => x.branchId === b.id);
      const ws = windows.filter((w) => w.branchId === b.id);
      const owned = ws.reduce((n, w) => n + days(w.from, w.to), 0);
      const partial = owned < periodDays;
      // حد الدعاية يتناسب مع أيام الملكية للفرع المنقول خلال الفترة
      const threshold = f.marketingThreshold == null ? null : partial ? Math.round((f.marketingThreshold * owned) / periodDays) : f.marketingThreshold;
      const sales = Number(r?.sales ?? 0), refunds = Number(r?.refunds ?? 0), net = sales - refunds;
      const reached = threshold == null || net >= threshold;
      return {
        branchId: b.id, code: b.code, name: b.name, invoices: Number(r?.invoices ?? 0), sales, refunds, net,
        royalty: pct(Math.max(net, 0), f.royaltyBp),
        marketingBase: reached ? Math.max(net, 0) : 0,
        marketing: reached ? pct(Math.max(net, 0), f.marketingBp) : 0,
        reached,
        ...(partial ? { owned: ws.map((w) => ({ from: w.from, to: w.to })), threshold } : {}),
      };
    });
    const sum = (k: keyof BranchFee) => fees.reduce((s, x) => s + Number(x[k]), 0);
    const royalty = sum('royalty'), marketing = sum('marketing'), subtotal = royalty + marketing, vat = pct(subtotal, FEE_VAT_BP);
    return {
      franchisee: { id: f.id, code: f.code, name: f.name, nameEn: f.nameEn, vatNumber: f.vatNumber, crNumber: f.crNumber },
      period: p.key, label: p.label, start: ymd(p.start), end: ymd(p.end), complete: today > p.end,
      royaltyBp: f.royaltyBp, marketingBp: f.marketingBp, threshold: f.marketingThreshold,
      branches: fees, netSales: sum('net'), royalty, marketing, subtotal, vat, total: subtotal + vat,
    };
  }
}
