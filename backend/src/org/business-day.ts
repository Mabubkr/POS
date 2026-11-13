/** توقيت الرياض ثابت (UTC+3، بلا توقيت صيفي) */
const RIYADH_MS = 3 * 3600_000;

/** تاريخ يوم العمل (منتصف ليل UTC ليُخزَّن في عمود DATE) لوقتٍ ما، بعد إزاحة بداية اليوم */
export function businessDateOf(at: Date, cutoffMinutes: number): Date {
  const shifted = new Date(at.getTime() + RIYADH_MS - cutoffMinutes * 60_000);
  return new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()));
}

/** YYYY-MM-DD → تاريخ عمود DATE */
export const dateOnly = (ymd: string) => new Date(`${ymd}T00:00:00Z`);
export const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** حدود يوم العمل بالوقت الفعلي: من بداية اليوم حتى بداية التالي */
export function dayBounds(date: Date, cutoffMinutes: number) {
  const start = new Date(date.getTime() - RIYADH_MS + cutoffMinutes * 60_000);
  return { start, end: new Date(start.getTime() + 24 * 3600_000) };
}

/** «4:00 ص» لعرض بداية اليوم */
export function cutoffLabel(cutoffMinutes: number) {
  const h = Math.floor(cutoffMinutes / 60), m = cutoffMinutes % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${h < 12 ? 'ص' : 'م'}`;
}
