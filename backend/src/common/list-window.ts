import { BadRequestException, ForbiddenException } from '@nestjs/common';

/**
 * نافذة القوائم الطويلة (مستندات مئات الفروع): فترة بالتاريخ، وفرع، وصفحات.
 * بلا معاملات تبقى القائمة كما كانت (آخر 300) حتى لا تتغير الشاشات القديمة.
 */
export interface WinQuery { from?: string; to?: string; branchId?: string; offset?: string; limit?: string }

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const valid = (d: string) => ISO.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);

export function pageOf(q: WinQuery, fallback = 300) {
  const skip = Math.max(0, Math.floor(Number(q.offset) || 0));
  const take = q.limit ? Math.min(500, Math.max(1, Math.floor(Number(q.limit) || 100))) : fallback;
  return { skip, take };
}

/** الفترة على حقل تاريخ: من بداية «من» حتى نهاية «إلى» */
export function dateRange(q: WinQuery) {
  if (q.from && !valid(q.from)) throw new BadRequestException('صيغة تاريخ «من» غير صحيحة');
  if (q.to && !valid(q.to)) throw new BadRequestException('صيغة تاريخ «إلى» غير صحيحة');
  if (!q.from && !q.to) return undefined;
  return {
    ...(q.from ? { gte: new Date(`${q.from}T00:00:00.000Z`) } : {}),
    ...(q.to ? { lte: new Date(`${q.to}T23:59:59.999Z`) } : {}),
  };
}

type Since = Record<string, string> | null | undefined;

/**
 * فرع اشترته شركة امتياز من مالك سابق: مستنداته قبل تاريخ الشراء لا تظهر لها (أسعار موردي المالك السابق ومخزونه).
 * شرط على branchId وحقل date في المستند.
 */
export function sinceOn(since: Since): { NOT?: { branchId: string; date: { lt: Date } }[] } {
  const e = Object.entries(since ?? {});
  return e.length ? { NOT: e.map(([b, d]) => ({ branchId: b, date: { lt: new Date(`${d}T00:00:00Z`) } })) } : {};
}

/** مثل sinceOn، ويشمل التحويلات الواردة للفرع (toBranchId) */
export function sinceOnDocs(since: Since): { NOT?: ({ branchId: string } | { toBranchId: string })[] } {
  const e = Object.entries(since ?? {});
  if (!e.length) return {};
  return {
    NOT: e.flatMap(([b, d]) => {
      const lt = new Date(`${d}T00:00:00Z`);
      return [{ branchId: b, date: { lt } }, { toBranchId: b, date: { lt } }];
    }),
  };
}

/** مستند واحد: داخل فترة ملكية المستخدم للفرع؟ */
export function assertSince(since: Since, branchId: string | null | undefined, at: Date | null | undefined) {
  const d = branchId ? since?.[branchId] : undefined;
  if (d && at && at < new Date(`${d}T00:00:00Z`)) throw new ForbiddenException('هذا المستند قبل انتقال الفرع لشركتك');
}

/** فرع الفلتر داخل نطاق المستخدم؛ يرجع قائمة الفروع المسموحة (null = الكل) */
export function branchesOf(scope: string[] | null | undefined, branchId?: string): string[] | null {
  if (!branchId) return scope ?? null;
  if (scope && !scope.includes(branchId)) throw new ForbiddenException('هذا الفرع خارج نطاق صلاحيتك');
  return [branchId];
}
