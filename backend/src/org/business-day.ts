import { BadRequestException } from '@nestjs/common';

/** المنطقة الزمنية الافتراضية: الرياض (UTC+3، بلا توقيت صيفي). الفروع خارج المملكة تحمل منطقتها. */
export const DEFAULT_TZ = 'Asia/Riyadh';
const RIYADH_MS = 3 * 3600_000;
const formats = new Map<string, Intl.DateTimeFormat>();

/** فرق التوقيت المحلي عن UTC لمنطقة زمنية في لحظة معينة (يراعي التوقيت الصيفي حيث يوجد) */
export function tzOffsetMs(at: Date, tz: string = DEFAULT_TZ): number {
  if (tz === DEFAULT_TZ) return RIYADH_MS;
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    formats.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  const local = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return local - Math.floor(at.getTime() / 1000) * 1000;
}

/** تاريخ يوم العمل (منتصف ليل UTC ليُخزَّن في عمود DATE) لوقتٍ ما، بتوقيت الفرع وبعد إزاحة بداية اليوم */
export function businessDateOf(at: Date, cutoffMinutes: number, tz: string = DEFAULT_TZ): Date {
  const shifted = new Date(at.getTime() + tzOffsetMs(at, tz) - cutoffMinutes * 60_000);
  return new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()));
}

/** YYYY-MM-DD → تاريخ عمود DATE. تاريخ غير موجود بالتقويم (2026-02-31، 2026-13-01) يُرفض بدل أن يُزاح أو يفشل لاحقًا */
export const dateOnly = (ymd: string) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd) || isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== ymd) throw new BadRequestException(`التاريخ «${String(ymd).slice(0, 20)}» غير صحيح`);
  return d;
};
export const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** حدود يوم العمل بالوقت الفعلي بتوقيت الفرع: من بداية اليوم حتى بداية التالي */
export function dayBounds(date: Date, cutoffMinutes: number, tz: string = DEFAULT_TZ) {
  const local = (d: Date) => {
    // الفرق عند بداية اليوم نفسها (يختلف عن منتصف الليل في أيام تغيّر التوقيت الصيفي)
    const guess = new Date(d.getTime() + cutoffMinutes * 60_000 - tzOffsetMs(d, tz));
    return new Date(d.getTime() + cutoffMinutes * 60_000 - tzOffsetMs(guess, tz));
  };
  return { start: local(date), end: local(new Date(date.getTime() + 24 * 3600_000)) };
}

/** «4:00 ص» لعرض بداية اليوم */
export function cutoffLabel(cutoffMinutes: number) {
  const h = Math.floor(cutoffMinutes / 60), m = cutoffMinutes % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${h < 12 ? 'ص' : 'م'}`;
}
