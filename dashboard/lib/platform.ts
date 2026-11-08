'use client';

import { API_ORIGIN } from './api';

/** جلسة مالك المنصة — منفصلة تمامًا عن جلسة لوحة الشركة */
const KEY = 'pos_platform_token';
const API = `${API_ORIGIN}/api/v1/platform`;

export const platformToken = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
export const setPlatformToken = (t: string) => { try { localStorage.setItem(KEY, t); } catch { /* تجاهل */ } };
export function platformLogout() {
  try { localStorage.removeItem(KEY); } catch { /* تجاهل */ }
  window.location.href = '/platform/login';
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
  if (res.status === 401 && path !== '/auth/login') {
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
  status: 'ACTIVE' | 'SUSPENDED'; plan: string | null; maxBranches: number | null; maxDevices: number | null;
  subscriptionEndsAt: string | null; platformNotes: string | null; zatcaMode: string; createdAt: string;
  owner: { name: string; email: string | null } | null;
  branches: number; devices: { total: number; active: number; online: number }; users: number;
  orders30: number; sales30: number; lastOrderAt: string | null;
}

/** كلمة مرور عشوائية قوية سهلة النقل (بدون أحرف ملتبسة) */
export function strongPassword(n = 12) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const a = new Uint32Array(n);
  crypto.getRandomValues(a);
  return Array.from(a, (x) => chars[x % chars.length]).join('');
}
