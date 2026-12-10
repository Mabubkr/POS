/**
 * CSV آمن لبرامج الجداول (Excel وغيره).
 * - الاقتباس عند وجود فاصلة أو علامة اقتباس أو سطر جديد.
 * - نص يبدأ بـ = أو + أو - أو @ (أو تبويب) يُعامَل صيغة في Excel: نسبق بعلامة ' فيُعرض نصًا ولا يُنفَّذ
 *   (اسم مورد أو بيان بصيغة خبيثة لا يجب أن يعمل عند من يفتح الملف).
 */
export const CSV_BOM = '﻿';

export function csvCell(v: unknown): string {
  if (v == null) return '';
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const csvLine = (cells: unknown[]) => cells.map(csvCell).join(',') + '\r\n';

/** مبلغ بالهللة → ريالات بخانتين عشريتين بلا فواصل آلاف (مناسب للاستيراد في برامج المحاسبة): 123456 → "1234.56" */
export function halalasToSar(h: number): string {
  const neg = h < 0;
  const a = Math.abs(Math.round(h));
  return `${neg ? '-' : ''}${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`;
}
