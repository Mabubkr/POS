import { PrismaService } from '../prisma/prisma.service';

/**
 * خصائص النظام التي تتحكم بها الباقات. الشاشات الأساسية (المنيو، الفروع، الموظفين، التقارير، الإقفال) متاحة دائمًا.
 * المفتاح يُستخدم في الخادم (منع الطلب) وفي اللوحة (إخفاء الشاشة).
 */
export const FEATURES = [
  { key: 'inventory', label: 'المخزون والوصفات والجرد' },
  { key: 'purchasing', label: 'المشتريات والموردون' },
  { key: 'production', label: 'التصنيع' },
  { key: 'channels', label: 'أسعار قنوات التوصيل' },
  { key: 'zatca', label: 'الفوترة الإلكترونية (الربط مع الهيئة)' },
  { key: 'import', label: 'استيراد البيانات من Excel' },
  { key: 'qrmenu', label: 'المنيو الإلكتروني (QR)' },
  { key: 'insights', label: 'التحليلات الذكية (الملخص اليومي، المزامنة، الحالات غير المعتادة، الامتياز، الهامش، المنيو، الفروع، القنوات)' },
  // بالطلب فقط: لا تدخل في «كل الخصائص» الافتراضية، حتى لا تظهر عند المطاعم ولا يتغيّر كاشيرها
  { key: 'retail', label: 'التجزئة: الباركود والبيع بالوزن وملصقات الموازين', optIn: true },
] as const;
export const ALL_FEATURES: string[] = FEATURES.map((f) => f.key);
/** ما تحصل عليه منشأة بلا باقة، والباقات الشاملة الافتراضية: كل الخصائص عدا التي بالطلب */
export const DEFAULT_FEATURES: string[] = FEATURES.filter((f) => !('optIn' in f && f.optIn)).map((f) => f.key);

/** الخاصية التي يحتاجها مسار الطلب (أو null إن كان من الأساسيات) */
export function featureForPath(path: string): string | null {
  const p = path.replace(/^\/api\/v1/, '').split('?')[0];
  if (/^\/admin\/inventory\/(suppliers|supplier-payments|purchase-invoices|purchase-returns)/.test(p)) return 'purchasing';
  if (/^\/admin\/inventory\/(production|reports\/production)/.test(p)) return 'production';
  if (/^\/admin\/inventory\/(recipes)/.test(p)) return 'inventory';
  if (p.startsWith('/admin/inventory') || p.startsWith('/admin/supply')) return 'inventory';
  if (p.startsWith('/admin/channels')) return 'channels';
  if (p.startsWith('/admin/zatca')) return 'zatca';
  if (p.startsWith('/admin/import')) return 'import';
  if (p.startsWith('/admin/menu-qr')) return 'qrmenu';
  if (p.startsWith('/admin/insights')) return 'insights';
  if (p.startsWith('/admin/retail')) return 'retail';
  return null;
}

export interface CompanyState {
  suspended: boolean;
  /** سبب المنع للرسالة: موقوفة أو انتهت التجربة */
  reason: string | null;
  features: string[];
  isDemo: boolean;
}

// في الذاكرة لمدة 30 ثانية (لا استعلام في كل طلب)
const companyCache = new Map<string, { v: CompanyState; at: number }>();
const userCache = new Map<string, { active: boolean; tv: number; perms: string[]; at: number }>();
const TTL = 30_000;

export async function companyState(prisma: PrismaService, companyId: string): Promise<CompanyState> {
  const hit = companyCache.get(companyId);
  if (hit && Date.now() - hit.at < TTL) return hit.v;
  const c = await prisma.company.findUnique({
    where: { id: companyId },
    select: {
      status: true, isDemo: true, subscriptionEndsAt: true, planRef: { select: { features: true } },
      features: { where: { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }, select: { feature: true, mode: true } },
    },
  });
  let v: CompanyState;
  if (!c) v = { suspended: true, reason: 'المنشأة غير موجودة', features: [], isDemo: false };
  else {
    const trialOver = c.isDemo && c.subscriptionEndsAt != null && c.subscriptionEndsAt < new Date();
    v = {
      suspended: c.status === 'SUSPENDED' || trialOver,
      reason: c.status === 'SUSPENDED' ? 'حساب المنشأة موقوف — تواصل مع مزوّد النظام' : trialOver ? 'انتهت الفترة التجريبية — تواصل معنا لتفعيل الاشتراك' : null,
      features: effectiveFeatures(c.planRef ? c.planRef.features : DEFAULT_FEATURES, c.features),
      isDemo: c.isDemo,
    };
  }
  companyCache.set(companyId, { v, at: Date.now() });
  return v;
}

/**
 * صلاحيات المستخدم الحالية من دوره (لا من رمز الدخول)، أو null إن أُوقف أو انتهت جلسته.
 * تعديل الدور أو نقل المستخدم لدور آخر يسري خلال 30 ثانية على الأكثر، وفورًا عند forgetUser.
 */
export async function userAccess(prisma: PrismaService, userId: string, tv: number | undefined): Promise<string[] | null> {
  let hit = userCache.get(userId);
  if (!hit || Date.now() - hit.at > TTL) {
    const u = await prisma.user.findUnique({
      where: { id: userId },
      select: { isActive: true, tokenVersion: true, role: { select: { permissions: true } } },
    });
    hit = { active: !!u?.isActive, tv: u?.tokenVersion ?? -1, perms: u?.role?.permissions ?? [], at: Date.now() };
    userCache.set(userId, hit);
  }
  return hit.active && (tv ?? 0) === hit.tv ? hit.perms : null;
}

export async function userActive(prisma: PrismaService, userId: string, tv: number | undefined) {
  return (await userAccess(prisma, userId, tv)) !== null;
}

export const forgetCompany = (companyId?: string) => (companyId ? companyCache.delete(companyId) : companyCache.clear());
export const forgetUser = (userId: string) => userCache.delete(userId);

/** خصائص الباقة + الإضافات السارية − الإيقافات السارية */
export function effectiveFeatures(plan: string[], overrides: { feature: string; mode: string }[]) {
  const set = new Set(plan);
  for (const o of overrides) {
    if (o.mode === 'ADD') set.add(o.feature);
    else if (o.mode === 'REMOVE') set.delete(o.feature);
  }
  return ALL_FEATURES.filter((f) => set.has(f));
}
