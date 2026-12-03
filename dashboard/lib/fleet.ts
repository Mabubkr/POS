/** الأسطول: المركبات والسائقون وتنبيهات وثائقهم (مشترك بين صفحة الأسطول والرحلات) */

export interface Vehicle {
  id: string; name: string; plate: string | null; kind: string; refrigerated: boolean; capacityKg: number | null;
  registrationExpiry: string | null; insuranceExpiry: string | null; inspectionExpiry: string | null;
  nextServiceDate: string | null; nextServiceKm: number | null; odometerKm: number | null; notes: string | null;
  isActive: boolean; franchiseeId: string | null; ownerName: string | null;
}

export interface Driver {
  id: string; name: string; phone: string | null; licenseNumber: string | null; licenseExpiry: string | null; notes: string | null;
  isActive: boolean; franchiseeId: string | null; ownerName: string | null;
}

export interface FleetAlert {
  level: 'expired' | 'soon'; kind: 'vehicle' | 'driver'; id: string; name: string; owner: string; what: string;
  date: string | null; daysLeft: number | null; blocking: boolean;
}

export const VEHICLE_KINDS: Record<string, string> = { VAN: 'فان', TRUCK: 'شاحنة', PICKUP: 'ونيت', CAR: 'سيارة صغيرة', MOTORCYCLE: 'دراجة نارية' };

/** الأيام المتبقية على تاريخ (سالب = منتهٍ) */
export function daysTo(date: string | null) {
  if (!date) return null;
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`).getTime();
  const t = new Date();
  const today = Date.UTC(t.getFullYear(), t.getMonth(), t.getDate());
  return Math.round((d - today) / 86400_000);
}

/** حالة وثيقة: منتهية، تنتهي قريبًا (30 يومًا)، أو سارية */
export function docBadge(date: string | null): { cls: string; text: string } | null {
  const n = daysTo(date);
  if (n == null) return null;
  if (n < 0) return { cls: 'b-err', text: `منتهية منذ ${-n} يوم` };
  if (n <= 30) return { cls: 'b-warn', text: n === 0 ? 'تنتهي اليوم' : `تنتهي خلال ${n} يوم` };
  return { cls: 'b-ok', text: date!.slice(0, 10) };
}

/** هل تمنع الوثائق المنتهية استخدام السيارة أو السائق؟ (نفس قاعدة الخادم) */
export function blockedReason(v?: Vehicle | null, d?: Driver | null, on?: string) {
  const left = (x: string | null) => {
    if (!x) return null;
    const ref = on ? new Date(`${on}T00:00:00Z`).getTime() : Date.now();
    return Math.floor((new Date(`${x.slice(0, 10)}T00:00:00Z`).getTime() - ref) / 86400_000);
  };
  if (v) {
    for (const [what, x] of [['الاستمارة', v.registrationExpiry], ['التأمين', v.insuranceExpiry], ['الفحص الدوري', v.inspectionExpiry]] as const) {
      const n = left(x);
      if (n != null && n < 0) return `${what} للسيارة منتهية`;
    }
  }
  if (d) {
    const n = left(d.licenseExpiry);
    if (n != null && n < 0) return 'رخصة السائق منتهية';
  }
  return null;
}

/** ريال ← هللة (مدخلات التكاليف) */
export const toHalalas = (s: string) => Math.round(Number(s || 0) * 100);
export const fromHalalas = (n: number | null | undefined) => (n ? (n / 100).toFixed(2).replace(/\.00$/, '') : '');
