// عميل واجهة الخادم للوحة التحكم
// على الخادم السحابي: اللوحة تمرّر /api و/uploads إلى الخادم (نفس الرابط، بدون CORS)
export const API_ORIGIN = process.env.NEXT_PUBLIC_SAME_ORIGIN === '1' ? '' : (process.env.NEXT_PUBLIC_API_ORIGIN ?? 'http://localhost:3000');
export const API = `${API_ORIGIN}/api/v1`;

const TOKEN_KEY = 'pos_admin_token';
const USER_KEY = 'pos_admin_user';

export interface Session {
  user: {
    id: string; name: string; email: string; role: string; permissions: string[];
    locale?: 'ar' | 'en'; lastLoginAt?: string | null;
    /** كلمة مرور مؤقتة: يُطلب تغييرها قبل أي شاشة */
    mustChangePassword?: boolean;
    /** التحقق الثنائي: مفعّل؟ وإلزامي بسياسة المنشأة؟ وكم رمز استرداد بقي */
    twoFactor?: { enabled: boolean; required: boolean; recoveryLeft: number };
    /** نطاق البيانات: ALL = كل الفروع */
    scope?: { type: 'ALL' | 'REGION' | 'FRANCHISEE' | 'BRANCHES'; label: string; branchCount: number | null; franchiseeId: string | null };
  };
  company: {
    id: string; name: string; logoUrl?: string | null;
    /** الخصائص المتاحة في باقة المنشأة */
    features?: string[]; isDemo?: boolean; plan?: string | null; subscriptionEndsAt?: string | null;
    /** بداية يوم العمل بالدقائق بعد منتصف الليل */
    dayCutoffMinutes?: number;
  };
  /** جلسة دخول الدعم الفني (فريق المنصة) بإذن المنشأة */
  support?: { grantId: string; adminId: string; adminName: string; mode: 'READ' | 'EDIT'; expiresAt: string };
}

/** يوم العمل الحالي (YYYY-MM-DD) بتوقيت الرياض بعد إزاحة بداية اليوم (4:00 ص افتراضيًا) */
export function businessToday(cutoffMinutes = 240) {
  return new Date(Date.now() + 3 * 3600_000 - cutoffMinutes * 60_000).toISOString().slice(0, 10);
}

/** هل الخاصية ضمن باقة المنشأة؟ (الجلسات القديمة بلا قائمة = كل شيء متاح) */
export function hasFeature(session: Session | null, feature?: string) {
  if (!feature) return true;
  const f = session?.company.features;
  return !f || f.includes(feature);
}

/** يُبلغ لوحة المنصة بخطأ ظهر في المتصفح (لا يرمي أبدًا) */
export function reportClientError(e: { message: string; stack?: string; source?: string; app?: 'dashboard' | 'platform'; token?: string | null }) {
  try {
    const body = JSON.stringify({ message: e.message, stack: e.stack, source: e.source, page: location.pathname, app: e.app ?? 'dashboard', version: process.env.NEXT_PUBLIC_BUILD ?? null });
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const t = e.token === undefined ? getToken() : e.token;
    if (t) headers.Authorization = `Bearer ${t}`;
    fetch(`${API}/client-errors`, { method: 'POST', headers, body, keepalive: true }).catch(() => undefined);
  } catch {
    /* تجاهل */
  }
}

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getSession(): Session | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

export function saveSession(token: string, session: Session) {
  try {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(session));
  } catch {
    /* التخزين غير متاح */
  }
}

/** وجهة الخروج الجاري: طلبات الصفحة المتزامنة تفشل بـ 401 معًا، وأولها يحدد الوجهة */
let leaving: string | null = null;

export function logout() {
  // الطلب الثاني يجد الجلسة ممسوحة فكان يوجّه جلسة الدعم إلى صفحة دخول الشركة بدل «انتهت جلسة الدعم»
  if (leaving) return;
  // جلسة الدعم الفني تنتهي إلى صفحتها (انتهاء الإذن أو إلغاؤه)، لا إلى صفحة دخول الشركة
  const support = !!getSession()?.support;
  leaving = support ? '/support-session?ended=1' : '/login';
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  } catch {
    /* ignore */
  }
  window.location.href = leaving;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/**
 * طلبات القراءة المتطابقة الجارية في نفس اللحظة (مثل الفروع والمناطق تطلبها أكثر من مكوّن في الصفحة)
 * تُرسل مرة واحدة ويتشاركها الجميع؛ كل مستدعٍ يفكّ النص بنفسه فلا يتشارك الكائن.
 */
const inflight = new Map<string, Promise<{ ok: boolean; status: number; text: string }>>();

function rawFetch(path: string, init: RequestInit, headers: Headers, token: string | null) {
  const run = async () => {
    const res = await fetch(`${API}${path}`, { ...init, headers });
    return { ok: res.ok, status: res.status, text: await res.text() };
  };
  const isGet = !init.method || init.method.toUpperCase() === 'GET';
  if (!isGet || init.signal) return run();
  const key = `${token ?? ''} ${path}`;
  const hit = inflight.get(key);
  if (hit) return hit;
  const p = run().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** ينزّل ملفًا من الخادم بجلسة المستخدم (CSV وغيره): الاسم من Content-Disposition، والخطأ برسالته العربية */
export async function downloadFile(path: string) {
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  } catch {
    throw new ApiError(0, 'تعذّر الاتصال بالخادم');
  }
  if (res.status === 401) {
    logout();
    throw new ApiError(401, 'انتهت الجلسة');
  }
  if (!res.ok) {
    let msg = `خطأ ${res.status}`;
    try {
      const m = JSON.parse(await res.text()).message;
      if (m) msg = Array.isArray(m) ? m.join('، ') : String(m);
    } catch { /* نص عادي */ }
    throw new ApiError(res.status, msg);
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'download';
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return { name, bytes: blob.size };
}

export async function api<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !(init.body instanceof FormData)) headers.set('Content-Type', 'application/json');

  let res: { ok: boolean; status: number; text: string };
  try {
    res = await rawFetch(path, init, headers, token);
  } catch {
    throw new ApiError(0, 'تعذّر الاتصال بالخادم — تأكد أن run-backend.bat يعمل');
  }
  if (res.status === 401 && !path.startsWith('/auth/login')) {
    logout();
    throw new ApiError(401, 'انتهت الجلسة');
  }
  const text = res.text;
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const msg = Array.isArray(data?.message) ? data.message.map(arValidation).join('، ') : data?.message ? arValidation(String(data.message)) : `خطأ ${res.status}`;
    throw new ApiError(res.status, msg);
  }
  return data as T;
}

const FIELD_AR: Record<string, string> = {
  name: 'الاسم', nameEn: 'الاسم بالإنجليزية', email: 'البريد الإلكتروني', password: 'كلمة المرور', phone: 'الجوال', code: 'الكود',
  title: 'العنوان', message: 'الرسالة', price: 'السعر', amount: 'المبلغ', date: 'التاريخ', city: 'المدينة', address: 'العنوان',
};

/** يترجم رسائل التحقق الإنجليزية الواردة من الخادم (class-validator) إلى العربية */
export function arValidation(m: string): string {
  let r = /^(\w+) must be longer than or equal to (\d+) characters?$/.exec(m);
  if (r) return `${FIELD_AR[r[1]] ?? r[1]}: لا يقل عن ${r[2]} ${Number(r[2]) <= 10 && Number(r[2]) >= 3 ? 'أحرف' : 'حرف'}`;
  r = /^(\w+) must be shorter than or equal to (\d+) characters?$/.exec(m);
  if (r) return `${FIELD_AR[r[1]] ?? r[1]}: لا يزيد على ${r[2]} ${Number(r[2]) <= 10 && Number(r[2]) >= 3 ? 'أحرف' : 'حرفًا'}`;
  r = /^(\w+) should not be empty$/.exec(m);
  if (r) return `${FIELD_AR[r[1]] ?? r[1]}: مطلوب`;
  r = /^(\w+) must be an email$/.exec(m);
  if (r) return `${FIELD_AR[r[1]] ?? r[1]}: بريد إلكتروني غير صحيح`;
  r = /^(\w+) must be a string$/.exec(m);
  if (r) return `${FIELD_AR[r[1]] ?? r[1]}: نص غير صحيح`;
  r = /^(\w+) must be a number.*$/.exec(m);
  if (r) return `${FIELD_AR[r[1]] ?? r[1]}: يجب أن يكون رقمًا`;
  r = /^(\w+) must not be less than (-?\d+)$/.exec(m);
  if (r) return `${FIELD_AR[r[1]] ?? r[1]}: لا يقل عن ${r[2]}`;
  r = /^(\w+) must not be greater than (-?\d+)$/.exec(m);
  if (r) return `${FIELD_AR[r[1]] ?? r[1]}: لا يزيد على ${r[2]}`;
  if (m === 'Login required') return 'يلزم تسجيل الدخول';
  if (m === 'Unauthorized') return 'غير مصرّح';
  return m;
}

export const post = <T>(path: string, body: unknown) => api<T>(path, { method: 'POST', body: JSON.stringify(body) });
export const put = <T>(path: string, body: unknown) => api<T>(path, { method: 'PUT', body: JSON.stringify(body) });
export const del = <T>(path: string) => api<T>(path, { method: 'DELETE' });

// ───── المبالغ: الخادم يتعامل بالهللة ─────
// المسافة لا تنكسر (لا ينزل «ر.س» لسطر وحده)، والسالب معزول حتى لا يظهر «5.00-» داخل النص العربي
export const sar = (halalas: number) => {
  const n = (halalas / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${halalas < 0 ? `\u2066${n}\u2069` : n}\u00a0ر.س`;
};
export const toHalalas = (riyals: string) => Math.round((parseFloat(riyals) || 0) * 100);
export const toRiyals = (halalas: number) => (halalas / 100).toFixed(2);

export const imageSrc = (url?: string | null) => (url ? `${API_ORIGIN}${url}` : null);

// ───── أنواع البيانات ─────
export interface Category {
  id: string;
  name: string;
  nameEn: string | null;
  sortOrder: number;
  color: string | null;
  isActive: boolean;
  code?: string | null;
  _count?: { products: number };
}

export interface Product {
  id: string;
  categoryId: string;
  name: string;
  nameEn: string | null;
  description: string | null;
  sku: string | null;
  price: number;
  taxRateBp: number;
  kitchenStation: string | null;
  calories?: number | null;
  sortOrder: number;
  isActive: boolean;
  imageUrl: string | null;
  modifierGroupIds: string[];
  branchPrices: { branchId: string; price: number; isAvailable: boolean }[];
  /** FG مُحضّر بوصفة، RD جاهز يُخصم صنف مخزونه 1:1 */
  kind: 'FG' | 'RD';
  shortName: string | null;
  sapCode: string | null;
  stockItemId: string | null;
  /** مقاس تحت منتج أب (لاتيه ← صغير/وسط/كبير) */
  parentId: string | null;
  sizeName: string | null;
  sizeCode: string | null;
  /** التجزئة: null = بالحبة. KG | L | M = بالقياس، والسعر لكل وحدة كاملة */
  measureUnit?: 'KG' | 'L' | 'M' | null;
  /** كود الصنف في ملصق الميزان شاملًا البادئة */
  scaleCode?: string | null;
  barcodes?: { code: string; packQty: number }[];
}

export interface Modifier {
  id?: string;
  name: string;
  nameEn?: string | null;
  price: number;
  isActive?: boolean;
}

export interface ModifierGroup {
  id: string;
  name: string;
  nameEn: string | null;
  minSelect: number;
  maxSelect: number;
  modifiers: Modifier[];
  _count?: { products: number };
}

export interface Device {
  id: string;
  name: string;
  type: 'CASHIER' | 'KDS';
  lastSeenAt: string | null;
  appVersion?: string | null;
  active: boolean;
  /** طلب فك ارتباط ساري (30 دقيقة) */
  unlinkRequested?: boolean;
  /** فُك ارتباطه بالرمز */
  unlinkedAt?: string | null;
}

export interface Branch {
  id: string;
  name: string;
  nameEn: string | null;
  address: string | null;
  city: string | null;
  district: string | null;
  street: string | null;
  buildingNumber: string | null;
  postalCode: string | null;
  isActive: boolean;
  code: string | null;
  regionId: string | null;
  ownership: 'OWNED' | 'FRANCHISE';
  franchiseeId: string | null;
  costCenter: string | null;
  warehouseCode: string | null;
  cashAccount: string | null;
  paymentProvider: string | null;
  /** بداية يوم العمل لهذا الفرع بالدقائق (null = إعداد المنشأة) */
  dayCutoffMinutes?: number | null;
  /** دولة الفرع (SA افتراضيًا) وعملته ومنطقته الزمنية */
  countryCode?: string;
  currency?: string;
  timezone?: string;
  /** نسبة الضريبة بنقاط الأساس (null = 15% في السعودية) */
  taxRateBp?: number | null;
  /** للفرع طلبات: لا تتغير دولته ولا منطقته */
  hasOrders?: boolean;
  /** التوريد: نوع الموقع والمستودع الذي يورّد له وطريقة وصول الطلب */
  locationType?: 'STORE' | 'WAREHOUSE' | 'FACTORY';
  supplySourceId?: string | null;
  deliveryMode?: 'DELIVERY' | 'PICKUP';
  status: 'ACTIVE' | 'SUSPENDED' | 'CLOSED';
  region?: { id: string; code: string; name: string } | null;
  franchisee?: { id: string; code: string; name: string } | null;
  devices: Device[];
  tables: { id: string; name: string; area: string | null; seats: number }[];
}

export interface Region {
  id: string; code: string; name: string; nameEn: string | null; parentId: string | null;
  level: RegionLevel; sortOrder: number; isActive: boolean; branchCount: number;
}
export type RegionLevel = 'REGION' | 'CITY' | 'DISTRICT';
export const REGION_LEVEL: Record<RegionLevel, string> = { REGION: 'منطقة', CITY: 'مدينة', DISTRICT: 'حي' };

export interface Franchisee {
  id: string; code: string; name: string; nameEn: string | null; vatNumber: string | null; crNumber: string | null;
  street: string | null; buildingNumber: string | null; district: string | null; city: string | null; postalCode: string | null;
  contactName: string | null; phone: string | null; email: string | null;
  royaltyBp: number; marketingBp: number; marketingThreshold: number | null; feePeriod: 'MONTHLY' | 'QUARTERLY';
  notes: string | null; isActive: boolean;
  branches: { id: string; name: string; code: string | null; status: string }[];
}

export const BRANCH_STATUS: Record<string, string> = { ACTIVE: 'نشط', SUSPENDED: 'موقوف مؤقتًا', CLOSED: 'مغلق' };
export const OWNERSHIP: Record<string, string> = { OWNED: 'مملوك', FRANCHISE: 'امتياز' };

/** المناطق مرتبة كشجرة (الأم ثم فروعها) مع العمق للمسافة البادئة */
export function regionTree(list: Region[]): (Region & { depth: number })[] {
  const out: (Region & { depth: number })[] = [];
  const ids = new Set(list.map((r) => r.id));
  const walk = (parent: string | null, depth: number) => {
    for (const r of list.filter((x) => (x.parentId && ids.has(x.parentId) ? x.parentId : null) === parent)) {
      if (out.some((o) => o.id === r.id) || depth > 10) continue;
      out.push({ ...r, depth });
      walk(r.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export interface Role {
  id: string;
  name: string;
  permissions: string[];
  _count?: { users: number };
}

export interface User {
  id: string;
  code?: string | null;
  name: string;
  email: string | null;
  phone?: string | null;
  roleId: string;
  role: Role;
  isActive: boolean;
  hasPassword: boolean;
  mustChangePassword?: boolean;
  twoFactor?: boolean;
  hasPin: boolean;
  legacyPin?: boolean;
  branchIds: string[];
  /** نطاق البيانات في لوحة التحكم */
  dataScope?: 'ALL' | 'REGION' | 'FRANCHISEE' | 'BRANCHES';
  scopeRegionId?: string | null;
  scopeFranchiseeId?: string | null;
}

// ───── الصلاحيات ─────
export interface PermissionGroup { group: string; items: { key: string; label: string }[] }

export async function loadPermissions() {
  const groups = await api<PermissionGroup[]>('/admin/permissions');
  const labels: Record<string, string> = Object.fromEntries(groups.flatMap((g) => g.items.map((i) => [i.key, i.label])));
  return { groups, labels };
}

/** هل يملك المستخدم الحالي أيًّا من الصلاحيات؟ */
export function canAny(session: Session | null, anyOf?: string[]) {
  if (!anyOf?.length) return true;
  const p = session?.user.permissions ?? [];
  // المستخدم المحصور في فروع لا يرى شاشات الإدارة المركزية (المستخدمون، السجل، الاستيراد، حسابات الموردين)
  const scoped = !!session?.user.scope && session.user.scope.type !== 'ALL';
  const list = scoped ? anyOf.filter((x) => !CENTRAL_READ.includes(x)) : anyOf;
  return (p.includes('*') && list.length > 0) || list.some((x) => p.includes(x));
}
const CENTRAL_READ = ['org.users', 'audit.view', 'import.data', 'inventory.suppliers', 'inventory.payments'];
