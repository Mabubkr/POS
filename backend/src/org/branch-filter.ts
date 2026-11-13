import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** فلاتر التقارير على الهيكل التنظيمي */
export interface BranchFilter {
  branchId?: string;
  regionId?: string; // تشمل المناطق الفرعية تحتها
  ownership?: string; // OWNED | FRANCHISE
  franchiseeId?: string;
}

const UUID = /^[0-9a-f-]{36}$/i;

/**
 * يحوّل الفلاتر إلى قائمة فروع. null = كل الفروع (بلا فلتر).
 * قائمة فارغة = لا فرع يطابق، فتأتي التقارير بأصفار.
 */
export async function resolveBranches(prisma: PrismaService, companyId: string, f: BranchFilter): Promise<string[] | null> {
  for (const id of [f.branchId, f.regionId, f.franchiseeId]) {
    if (id && !UUID.test(id)) throw new BadRequestException('معرّف غير صحيح في الفلتر');
  }
  if (f.ownership && !['OWNED', 'FRANCHISE'].includes(f.ownership)) throw new BadRequestException('نوع الملكية غير صحيح');
  if (!f.branchId && !f.regionId && !f.ownership && !f.franchiseeId) return null;

  let regionIds: string[] | undefined;
  if (f.regionId) {
    const all = await prisma.region.findMany({ where: { companyId }, select: { id: true, parentId: true } });
    regionIds = [f.regionId];
    for (let i = 0; i < regionIds.length; i++) {
      for (const r of all) if (r.parentId === regionIds[i] && !regionIds.includes(r.id)) regionIds.push(r.id);
    }
  }
  const where: Prisma.BranchWhereInput = {
    companyId,
    ...(f.branchId ? { id: f.branchId } : {}),
    ...(regionIds ? { regionId: { in: regionIds } } : {}),
    ...(f.ownership ? { ownership: f.ownership } : {}),
    ...(f.franchiseeId ? { franchiseeId: f.franchiseeId } : {}),
  };
  const list = await prisma.branch.findMany({ where, select: { id: true } });
  return list.map((b) => b.id);
}

/** شرط SQL خام: AND <col> = ANY(ids) */
export function branchSql(ids: string[] | null, col = '"branchId"') {
  return ids ? Prisma.sql`AND ${Prisma.raw(col)} = ANY(${ids}::uuid[])` : Prisma.empty;
}
