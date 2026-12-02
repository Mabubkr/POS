'use client';

import { API_ORIGIN } from './api';

/** جلسة مالك المنصة — منفصلة تمامًا عن جلسة لوحة الشركة */
const KEY = 'pos_platform_token';
const API = `${API_ORIGIN}/api/v1/platform`;

export const platformToken = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
export const setPlatformToken = (t: string) => { try { localStorage.setItem(KEY, t); } catch { /* تجاهل */ } };
export function platformLogout() {
  try { localStorage.removeItem(KEY); } catch { /* تجاهل */ }
  window.location.href = '/login';
}

export async function papi<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const t = platformToken();
  if (t) headers.set('Authorization', `Bearer ${t}`);
  if (init.body) headers.set('Content-Type', 'application/json');
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, { ...init, headers });
  } catch {
    throw new Error('تعذّر الاتصال بالخادم');
  }
  // خطوات الدخول (كلمة مرور أو رمز خاطئ) تعرض الرسالة ولا تُخرج المستخدم من الصفحة
  if (res.status === 401 && !path.startsWith('/auth/login')) {
    platformLogout();
    throw new Error('انتهت الجلسة');
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(Array.isArray(data?.message) ? data.message.join('، ') : data?.message ?? `خطأ ${res.status}`);
  return data as T;
}
export const ppost = <T>(path: string, body: unknown) => papi<T>(path, { method: 'POST', body: JSON.stringify(body) });
export const pput = <T>(path: string, body: unknown) => papi<T>(path, { method: 'PUT', body: JSON.stringify(body) });

export interface PCompany {
  id: string; name: string; nameEn: string | null; vatNumber: string | null; crNumber: string | null; logoUrl: string | null;
  status: 'ACTIVE' | 'SUSPENDED'; isDemo: boolean; plan: string | null; planCode: string | null;
  maxBranches: number | null; maxDevices: number | null; maxUsers: number | null;
  subscriptionEndsAt: string | null; platformNotes: string | null; zatcaMode: string; createdAt: string;
  owner: { name: string; email: string | null } | null;
  branches: number;
  devices: { total: number; active: number; online: number; silent: number; pending: number; oldestPending: string | null; lastSync: string | null };
  users: number; lastLoginAt: string | null;
  orders30: number; sales30: number; ordersToday: number; lastOrderAt: string | null;
  zatcaRejected7: number; errors7: number; openTickets: number;
  /** استثناءات الخصائص السارية فوق الباقة */
  overrides?: { feature: string; mode: 'ADD' | 'REMOVE'; expiresAt: string | null }[];
  flags: string[];
}

export interface PMe {
  name: string; email: string; role: 'OWNER' | 'MANAGER' | 'SUPPORT' | 'SALES'; roleLabel: string; abilities: string[];
  twoFactor?: { enabled: boolean; required: boolean; recoveryLeft: number };
  /** كلمة مرور وضعها غيره (التشغيل الأول أو المالك): تُغيَّر قبل أي شاشة */
  mustChangePassword?: boolean;
}
/** التحقق الثنائي إلزامي لفريق المنصة ولم يُفعَّل بعد */
export const needsTfa = (me: PMe) => !!me.twoFactor?.required && !me.twoFactor.enabled;
/** قبل الشاشات: كلمة المرور المؤقتة ثم التحقق الثنائي */
export const needsSetup = (me: PMe) => !!me.mustChangePassword || needsTfa(me);
export const canDo = (me: PMe | null, ability: string) => !!me?.abilities.includes(ability);

export interface PPlan {
  code: string; name: string; description: string | null; priceMonthly: number | null;
  maxBranches: number | null; maxDevices: number | null; maxUsers: number | null; features: string[];
  isTrial: boolean; trialDays: number | null; sort: number; archived: boolean; companies: number;
}
export interface PFeature { key: string; label: string }

/** تنزيل ملف من واجهة المنصة (مثل النسخة الاحتياطية) */
export async function pdownload(path: string) {
  const res = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${platformToken()}` } });
  if (res.status === 401) { platformLogout(); throw new Error('انتهت الجلسة'); }
  if (!res.ok) {
    const t = await res.text();
    let msg = `خطأ ${res.status}`;
    try { msg = JSON.parse(t).message ?? msg; } catch { /* نص عادي */ }
    throw new Error(msg);
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'download';
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return { name, bytes: blob.size };
}

/** «قبل 5 د» */
export function ago(d: string | null | undefined, none = '—') {
  if (!d) return none;
  const m = Math.round((Date.now() - Date.parse(d)) / 60000);
  if (m < 1) return 'الآن';
  if (m < 60) return `قبل ${m} د`;
  if (m < 1440) return `قبل ${Math.round(m / 60)} س`;
  return `قبل ${Math.round(m / 1440)} يوم`;
}
export const daysLeft = (d: string | null) => (d ? Math.ceil((Date.parse(d) - Date.now()) / 86400_000) : null);
export const fmtDate = (d: string | null | undefined) => (d ? new Date(d).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

/** كلمة مرور عشوائية قوية سهلة النقل (بدون أحرف ملتبسة) */
export function strongPassword(n = 12) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const a = new Uint32Array(n);
  crypto.getRandomValues(a);
  return Array.from(a, (x) => chars[x % chars.length]).join('');
}
