import { Prisma } from '@prisma/client';

/** بيانات الفرع المختصرة للقوائم الكبيرة (بحث وتجميع حسب المنطقة أو شركة الامتياز) */
export const BRANCH_META = {
  id: true, name: true, code: true, ownership: true, regionId: true,
  region: { select: { name: true } }, franchisee: { select: { name: true } },
} satisfies Prisma.BranchSelect;
