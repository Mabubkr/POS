import { BadRequestException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { forgetScope } from '../auth/scope';
import { businessDateOf, ymd } from './business-day';

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * سجل ملكية الفروع.
 * كل فرع له سجلات متتالية بلا فجوات: [fromDate .. toDate] شاملة، وآخرها مفتوح (toDate فارغ).
 * حقلا Branch.ownership / franchiseeId هما الملكية «الحالية» فقط، ويُحدَّثان عند حلول تاريخ النقل.
 */

export interface OwnerWindow { branchId: string; from: string; to: string }

/** المالك في يوم عمل محدد (YYYY-MM-DD) */
export async function ownerAt(db: Db, branchId: string, date: Date | string) {
  const d = typeof date === 'string' ? date : ymd(date);
  const [r] = await db.$queryRaw<{ ownership: string; franchiseeId: string | null }[]>`
    SELECT ownership, "franchiseeId" FROM "BranchOwnership"
    WHERE "branchId" = ${branchId}::uuid AND "fromDate" <= ${d}::date AND ("toDate" IS NULL OR "toDate" >= ${d}::date)
    ORDER BY "fromDate" DESC LIMIT 1`;
  return r ?? null;
}

/** فترات ملكية شركة امتياز لفروعها داخل فترة (لحساب المستحقات) */
export async function franchiseeWindows(db: Db, companyId: string, franchiseeId: string, start: string, end: string): Promise<OwnerWindow[]> {
  const rows = await db.$queryRaw<{ branchId: string; from: string; to: string }[]>`
    SELECT "branchId",
      to_char(GREATEST("fromDate", ${start}::date), 'YYYY-MM-DD') AS "from",
      to_char(LEAST(COALESCE("toDate", ${end}::date), ${end}::date), 'YYYY-MM-DD') AS "to"
    FROM "BranchOwnership"
    WHERE "companyId" = ${companyId}::uuid AND "franchiseeId" = ${franchiseeId}::uuid
      AND "fromDate" <= ${end}::date AND ("toDate" IS NULL OR "toDate" >= ${start}::date)
    UNION ALL
    -- فرع أُنشئ من مسار لم يسجّل له سجل ملكية: مالكه الحالي من البداية
    SELECT b.id, ${start}, ${end} FROM "Branch" b
    WHERE b."companyId" = ${companyId}::uuid AND b."franchiseeId" = ${franchiseeId}::uuid AND b.ownership = 'FRANCHISE'
      AND NOT EXISTS (SELECT 1 FROM "BranchOwnership" o WHERE o."branchId" = b.id)
    ORDER BY 1, 2`;
  return rows;
}

/**
 * لشركة امتياز: الفروع التي اشترتها بنقل، وتاريخ بدء ملكيتها الحالية لكل منها.
 * مستخدمو الشركة لا يرون مبيعات الفرع قبل هذا التاريخ (تخص المالك السابق).
 */
export async function acquiredSince(db: Db, franchiseeId: string): Promise<Record<string, string>> {
  const rows = await db.$queryRaw<{ branchId: string; from: string }[]>`
    SELECT "branchId", to_char("fromDate", 'YYYY-MM-DD') AS "from" FROM "BranchOwnership"
    WHERE "franchiseeId" = ${franchiseeId}::uuid AND "toDate" IS NULL AND "fromDate" > DATE '2000-01-01'`;
  return Object.fromEntries(rows.map((r) => [r.branchId, r.from]));
}

/** يُطبّق عمليات النقل التي حلّ تاريخها على حقول الفرع الحالية */
export async function applyDueTransfers(db: PrismaClient, companyId?: string) {
  const companies = await db.company.findMany({ where: companyId ? { id: companyId } : {}, select: { id: true, dayCutoffMinutes: true } });
  let changed = 0;
  for (const c of companies) {
    const today = ymd(businessDateOf(new Date(), c.dayCutoffMinutes));
    const n = await db.$executeRaw`
      UPDATE "Branch" b SET ownership = o.ownership, "franchiseeId" = o."franchiseeId", "updatedAt" = now()
      FROM "BranchOwnership" o
      WHERE b."companyId" = ${c.id}::uuid AND o."branchId" = b.id
        AND o."fromDate" <= ${today}::date AND (o."toDate" IS NULL OR o."toDate" >= ${today}::date)
        AND (b.ownership IS DISTINCT FROM o.ownership OR b."franchiseeId" IS DISTINCT FROM o."franchiseeId")`;
    changed += n;
  }
  if (changed) forgetScope();
  return changed;
}

export interface TransferInput {
  ownership: 'OWNED' | 'FRANCHISE';
  franchiseeId?: string | null;
  effectiveDate: string; // YYYY-MM-DD
  approvalRef?: string | null;
  notes?: string | null;
}

/**
 * نقل ملكية فرع من تاريخ يوم عمل (اليوم أو لاحقًا — لا بأثر رجعي: فواتير الأيام السابقة صدرت باسم المالك السابق).
 * يُغلق السجل الحالي في اليوم السابق ويفتح سجلًا جديدًا.
 */
export async function transferBranch(db: PrismaClient, companyId: string, branchId: string, input: TransferInput, userId: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveDate)) throw new BadRequestException('صيغة التاريخ YYYY-MM-DD');
  const co = await db.company.findUniqueOrThrow({ where: { id: companyId }, select: { dayCutoffMinutes: true } });
  const today = ymd(businessDateOf(new Date(), co.dayCutoffMinutes));
  if (input.effectiveDate < today) {
    throw new BadRequestException('لا يمكن النقل بأثر رجعي: فواتير الأيام السابقة صدرت باسم المالك السابق ورقمه الضريبي');
  }
  const own = input.ownership;
  const fr = own === 'FRANCHISE' ? input.franchiseeId || null : null;
  if (own === 'FRANCHISE' && !fr) throw new BadRequestException('اختر شركة الامتياز الجديدة');
  if (fr && !(await db.franchisee.count({ where: { id: fr, companyId, isActive: true } }))) throw new BadRequestException('شركة امتياز غير صحيحة');

  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Branch" WHERE id = ${branchId}::uuid FOR UPDATE`;
    if (!(await tx.branchOwnership.count({ where: { branchId } }))) {
      const b = await tx.branch.findUniqueOrThrow({ where: { id: branchId }, select: { ownership: true, franchiseeId: true } });
      await resetOwnership(tx, companyId, branchId, b.ownership, b.franchiseeId);
    }
    const recs = await tx.branchOwnership.findMany({ where: { branchId }, orderBy: { fromDate: 'asc' } });
    const last = recs[recs.length - 1];
    if (!last) throw new BadRequestException('لا يوجد سجل ملكية للفرع');
    const lastFrom = ymd(last.fromDate);
    if (lastFrom > today) throw new BadRequestException(`للفرع نقل مجدول من ${lastFrom} — ألغه أولًا`);
    if (last.ownership === own && (last.franchiseeId ?? null) === fr) throw new BadRequestException('الفرع مملوك أصلًا لنفس الجهة');
    if (input.effectiveDate <= lastFrom) throw new BadRequestException(`تاريخ النقل يجب أن يكون بعد ${lastFrom}`);
    // الحسابات الصادرة للمالك السابق لا تغطي ما بعد تاريخ النقل
    if (last.franchiseeId) {
      const st = await tx.franchiseStatement.findFirst({
        where: { franchiseeId: last.franchiseeId, voidedAt: null, periodEnd: { gte: new Date(`${input.effectiveDate}T00:00:00Z`) } },
        select: { number: true },
      });
      if (st) throw new BadRequestException(`صدر للمالك الحالي كشف مستحقات (${st.number}) يشمل ما بعد تاريخ النقل — ألغه أولًا`);
    }
    const prevDay = new Date(`${input.effectiveDate}T00:00:00Z`);
    prevDay.setUTCDate(prevDay.getUTCDate() - 1);
    await tx.branchOwnership.update({ where: { id: last.id }, data: { toDate: prevDay } });
    const rec = await tx.branchOwnership.create({
      data: {
        companyId, branchId, ownership: own, franchiseeId: fr,
        fromDate: new Date(`${input.effectiveDate}T00:00:00Z`),
        approvalRef: input.approvalRef?.trim() || null, notes: input.notes?.trim() || null, createdById: userId,
      },
    });
    if (input.effectiveDate <= today) {
      await tx.branch.update({ where: { id: branchId }, data: { ownership: own, franchiseeId: fr } });
    }
    return rec;
  }).then(async (rec) => {
    forgetScope();
    return rec;
  });
}

/** إلغاء نقل مجدول لم يحلّ تاريخه بعد */
export async function cancelTransfer(db: PrismaClient, companyId: string, branchId: string, id: string) {
  const co = await db.company.findUniqueOrThrow({ where: { id: companyId }, select: { dayCutoffMinutes: true } });
  const today = ymd(businessDateOf(new Date(), co.dayCutoffMinutes));
  return db.$transaction(async (tx) => {
    const rec = await tx.branchOwnership.findFirst({ where: { id, branchId, companyId } });
    if (!rec) throw new BadRequestException('سجل النقل غير موجود');
    if (ymd(rec.fromDate) <= today) throw new BadRequestException('حلّ تاريخ هذا النقل وصدرت به فواتير — سجّل نقلًا جديدًا بدل الإلغاء');
    if (rec.toDate) throw new BadRequestException('يُلغى آخر نقل مجدول فقط');
    await tx.branchOwnership.delete({ where: { id } });
    const prev = await tx.branchOwnership.findFirst({ where: { branchId }, orderBy: { fromDate: 'desc' } });
    if (prev) await tx.branchOwnership.update({ where: { id: prev.id }, data: { toDate: null } });
    return { id, cancelled: true };
  });
}

/** فرع جديد، أو تعديل ملكية فرع لم يبع بعد (مرحلة التأسيس): سجل واحد من البداية */
export async function resetOwnership(db: Db, companyId: string, branchId: string, ownership: string, franchiseeId: string | null) {
  await db.branchOwnership.deleteMany({ where: { branchId } });
  await db.branchOwnership.create({ data: { companyId, branchId, ownership, franchiseeId, fromDate: new Date('2000-01-01T00:00:00Z') } });
}
