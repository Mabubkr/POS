import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/**
 * نطاق بيانات المستخدم في لوحة التحكم:
 *  ALL        كل الفروع (الإدارة المركزية)
 *  REGION     فروع منطقة وما تحتها من مناطق (مدير منطقة)
 *  FRANCHISEE فروع شركة امتياز (مستخدمو شركة الامتياز)
 *  BRANCHES   الفروع المحددة للمستخدم فقط (مدير فرع)
 */
export type DataScope = 'ALL' | 'REGION' | 'FRANCHISEE' | 'BRANCHES';
export const DATA_SCOPES: DataScope[] = ['ALL', 'REGION', 'FRANCHISEE', 'BRANCHES'];

export interface ScopeInfo {
  scope: DataScope;
  /** null = كل الفروع */
  branchIds: string[] | null;
  franchiseeId: string | null;
  label: string;
  /** فروع اشترتها شركة الامتياز بنقل: لا تُعرض مبيعاتها قبل تاريخ الشراء (تخص المالك السابق) */
  since?: Record<string, string> | null;
}

const cache = new Map<string, { at: number; v: ScopeInfo }>();
const TTL = 30_000;
export const forgetScope = (userId?: string) => (userId ? cache.delete(userId) : cache.clear());

export async function scopeOf(prisma: PrismaService, userId: string): Promise<ScopeInfo> {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < TTL) return hit.v;
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { companyId: true, dataScope: true, scopeRegionId: true, scopeFranchiseeId: true, branches: { select: { branchId: true } } },
  });
  let v: ScopeInfo = { scope: 'ALL', branchIds: null, franchiseeId: null, label: 'كل الفروع' };
  if (u && u.dataScope === 'REGION' && u.scopeRegionId) {
    const all = await prisma.region.findMany({ where: { companyId: u.companyId }, select: { id: true, parentId: true, name: true } });
    const ids = [u.scopeRegionId];
    for (let i = 0; i < ids.length; i++) for (const r of all) if (r.parentId === ids[i] && !ids.includes(r.id)) ids.push(r.id);
    const b = await prisma.branch.findMany({ where: { companyId: u.companyId, regionId: { in: ids } }, select: { id: true } });
    v = { scope: 'REGION', branchIds: b.map((x) => x.id), franchiseeId: null, label: `منطقة ${all.find((r) => r.id === u.scopeRegionId)?.name ?? ''}` };
  } else if (u && u.dataScope === 'FRANCHISEE' && u.scopeFranchiseeId) {
    const f = await prisma.franchisee.findUnique({ where: { id: u.scopeFranchiseeId }, select: { name: true } });
    const b = await prisma.branch.findMany({ where: { companyId: u.companyId, franchiseeId: u.scopeFranchiseeId }, select: { id: true } });
    const acq = await prisma.$queryRaw<{ branchId: string; from: string }[]>`
      SELECT "branchId", to_char("fromDate", 'YYYY-MM-DD') AS "from" FROM "BranchOwnership"
      WHERE "franchiseeId" = ${u.scopeFranchiseeId}::uuid AND "toDate" IS NULL AND "fromDate" > DATE '2000-01-01'`;
    v = {
      scope: 'FRANCHISEE', branchIds: b.map((x) => x.id), franchiseeId: u.scopeFranchiseeId, label: `امتياز: ${f?.name ?? ''}`,
      since: acq.length ? Object.fromEntries(acq.map((r) => [r.branchId, r.from])) : null,
    };
  } else if (u && u.dataScope === 'BRANCHES') {
    v = { scope: 'BRANCHES', branchIds: u.branches.map((x) => x.branchId), franchiseeId: null, label: `${u.branches.length} فرع محدد` };
  }
  cache.set(userId, { at: Date.now(), v });
  return v;
}

/** صلاحيات تخص الإدارة المركزية: المستخدم المحصور في فروع لا يعدّل بها (التعديل يؤثر على كل الفروع) */
const CENTRAL_WRITE = new Set([
  'menu.products', 'menu.categories', 'menu.modifiers', 'menu.channels', 'recipes.manage', 'promotions.manage',
  'inventory.items', 'inventory.suppliers', 'inventory.payments', 'org.users', 'org.settings', 'customers.manage', 'zatca.manage', 'import.data', 'franchise.fees',
]);
/** ...ولا يطّلع عليها (بيانات على مستوى المنشأة كلها) */
const CENTRAL_READ = new Set(['org.users', 'customers.manage', 'audit.view', 'import.data', 'inventory.suppliers', 'inventory.payments']);

export function centralOnly(method: string, required: string[] | undefined) {
  if (!required?.length) return false;
  const set = method === 'GET' ? CENTRAL_READ : CENTRAL_WRITE;
  return required.every((p) => set.has(p));
}

/** تقارير بفرع واحد: المحصور يختار من فروعه (أو يُعيَّن فرعه الوحيد) */
export function oneBranch(s: { branchIds?: string[] | null }, branchId?: string) {
  if (!s.branchIds || branchId) return branchId || undefined;
  if (s.branchIds.length === 1) return s.branchIds[0];
  throw new ForbiddenException('اختر فرعًا من فروع نطاقك');
}

/** هل الفرع داخل نطاق المستخدم؟ */
export function inScope(s: { branchIds?: string[] | null }, branchId: string | null | undefined) {
  return !s.branchIds || (!!branchId && s.branchIds.includes(branchId));
}

export function assertBranch(s: { branchIds?: string[] | null }, ...branchIds: (string | null | undefined)[]) {
  for (const b of branchIds) {
    if (b && !inScope(s, b)) throw new ForbiddenException('هذا الفرع خارج نطاق صلاحيتك');
  }
}

/** تقاطع فلتر التقرير مع نطاق المستخدم */
export function intersect(ids: string[] | null, allowed: string[] | null | undefined): string[] | null {
  if (!allowed) return ids;
  if (!ids) return allowed;
  return ids.filter((x) => allowed.includes(x));
}

/**
 * مسارات تحمل معرّف سجل يتبع فرعًا: يُتحقق أن فرعه داخل النطاق قبل العرض أو التعديل.
 * المفتاح نمط Express بعد /api/v1.
 */
export const BRANCH_OF: [RegExp, (db: PrismaService, id: string) => Promise<(string | null)[]>][] = [
  [/^\/admin\/branches\/:id/, async (_db, id) => [id]],
  [/^\/admin\/(zatca\/)?devices\/:id/, async (db, id) => [(await db.device.findUnique({ where: { id }, select: { branchId: true } }))?.branchId ?? null]],
  [/^\/admin\/tables\/:id/, async (db, id) => [(await db.diningTable.findUnique({ where: { id }, select: { branchId: true } }))?.branchId ?? null]],
  [/^\/admin\/business-days\/:id/, async (db, id) => [(await db.businessDay.findUnique({ where: { id }, select: { branchId: true } }))?.branchId ?? null]],
  [/^\/admin\/inventory\/purchase-invoices\/:id/, async (db, id) => [(await db.purchaseInvoice.findUnique({ where: { id }, select: { branchId: true } }))?.branchId ?? null]],
  [/^\/admin\/inventory\/purchase-returns\/:id/, async (db, id) => [(await db.purchaseReturn.findUnique({ where: { id }, select: { branchId: true } }))?.branchId ?? null]],
  [/^\/admin\/inventory\/(documents|production\/orders)\/:id/, async (db, id) => {
    const d = await db.stockDocument.findUnique({ where: { id }, select: { branchId: true, toBranchId: true } });
    return d ? [d.branchId, d.toBranchId] : [null];
  }],
  [/^\/admin\/menu-qr\/branches\/:id/, async (_db, id) => [id]],
  // أمر شراء للفروع: يراه كل فرع له فيه أسطر
  [/^\/admin\/supply\/purchase-orders\/:id/, async (db, id) => (await db.purchaseOrderLine.findMany({ where: { orderId: id }, select: { branchId: true } })).map((l) => l.branchId)],
  // طلب التوريد: يراه الفرع الطالب والمستودع المورّد
  [/^\/admin\/supply\/requests\/:id/, async (db, id) => {
    const r = await db.supplyRequest.findUnique({ where: { id }, select: { branchId: true, sourceId: true } });
    return r ? [r.branchId, r.sourceId] : [null];
  }],
];

/** شرط SQL: استبعاد مبيعات فروع مشتراة قبل تاريخ الشراء (لمستخدمي شركة الامتياز) */
export function sinceSql(since: Record<string, string> | null | undefined, branchCol: string, dateCol: string) {
  const e = Object.entries(since ?? {});
  if (!e.length) return Prisma.empty;
  return Prisma.sql` AND NOT (${Prisma.join(e.map(([b, d]) => Prisma.sql`(${Prisma.raw(branchCol)} = ${b}::uuid AND ${Prisma.raw(dateCol)} < ${d}::date)`), ' OR ')})`;
}

export function sinceCond(since: Record<string, string> | null | undefined, branchCol: string, dateCol: string) {
  const e = Object.entries(since ?? {});
  return e.length ? Prisma.sql`NOT (${Prisma.join(e.map(([b, d]) => Prisma.sql`(${Prisma.raw(branchCol)} = ${b}::uuid AND ${Prisma.raw(dateCol)} < ${d}::date)`), ' OR ')})` : null;
}

/** نفس الشرط لاستعلامات Prisma */
export function sinceWhere(since: Record<string, string> | null | undefined) {
  const e = Object.entries(since ?? {});
  return e.length ? { NOT: e.map(([b, d]) => ({ branchId: b, businessDate: { lt: new Date(`${d}T00:00:00Z`) } })) } : {};
}
