'use client';

/**
 * تصدير عام لأي شاشة: يقرأ الجداول الظاهرة ويحوّلها إلى Excel منسّق أو PDF.
 * - تُستبعد أعمدة الإجراءات (رأس فارغ) والأزرار وأي عنصر عليه data-noexport.
 * - الحقول (input/select) تُصدَّر بقيمتها.
 * - المبالغ (ر.س) والأرقام تُحوّل إلى أرقام حقيقية، وسطور tfoot تُعامل كإجماليات.
 * - اسم كل ورقة = data-export-title على الجدول أو عنوان البطاقة (h2).
 */

export interface ExportedTable {
  name: string;
  header: string[];
  rows: (string | number)[][];
  /** أعمدة المبالغ بالريال (تنسيق خانتين عشريتين) */
  money: boolean[];
  /** أرقام الصفوف التي هي إجماليات (من tfoot) */
  totals: Set<number>;
}
export interface ExportMeta { company?: string; logo?: string | null; info?: string; user?: string }

const NUMERIC = /^-?[\d,]+(\.\d+)?$/;
const MONEY = /^-?[\d,]+(\.\d+)?\s*ر\.س$/;

function cellValue(cell: Element): { v: string | number; money: boolean } {
  const c = cell.cloneNode(true) as HTMLElement;
  const src = cell.querySelectorAll('input, select, textarea');
  c.querySelectorAll('input, select, textarea').forEach((el, i) => {
    const o = src[i] as HTMLInputElement | HTMLSelectElement;
    let v = '';
    if (o instanceof HTMLSelectElement) v = o.selectedOptions[0]?.textContent ?? '';
    else if (o instanceof HTMLInputElement && o.type === 'checkbox') v = o.checked ? '✓' : '';
    else v = (o as HTMLInputElement).value || (o as HTMLInputElement).placeholder || '';
    el.replaceWith(document.createTextNode(v));
  });
  c.querySelectorAll('button, [data-noexport], svg').forEach((el) => el.remove());
  c.querySelectorAll('div, br').forEach((el) => el.before(document.createTextNode(' ')));
  const text = (c.textContent ?? '').replace(/\s+/g, ' ').trim();
  if (MONEY.test(text) || NUMERIC.test(text)) {
    const n = Number(text.replace(/[^\d.-]/g, ''));
    if (Number.isFinite(n)) return { v: n, money: MONEY.test(text) };
  }
  return { v: text, money: false };
}

function tableName(t: HTMLTableElement, i: number, fallback: string) {
  const own = t.getAttribute('data-export-title');
  if (own) return own;
  const card = t.closest('.card, .modal, details');
  const h = card?.querySelector('h2, h3');
  return h?.textContent?.trim() || `${fallback} ${i + 1}`;
}

export function collectTables(root: ParentNode, fallbackName: string): ExportedTable[] {
  const tables = Array.from(root.querySelectorAll<HTMLTableElement>('table')).filter((t) => !t.closest('[data-noexport]'));
  return tables.map((t, i) => {
    const headRow = t.tHead?.rows[0];
    let header = headRow ? Array.from(headRow.cells).map((c) => String(cellValue(c).v)) : [];
    const keep = header.length ? header.map((h) => h !== '') : null;
    const money: boolean[] = [];
    const totals = new Set<number>();
    const rows: (string | number)[][] = [];
    const add = (r: HTMLTableRowElement, isTotal: boolean) => {
      const cells = Array.from(r.cells);
      if (cells.length === 1 && cells[0].colSpan > 1) return; // "لا توجد بيانات"
      const out: (string | number)[] = [];
      cells.forEach((c, j) => {
        const span = Math.max(1, c.colSpan);
        if (!keep || keep[j] !== false) {
          const { v, money: m } = cellValue(c);
          if (m) money[out.length] = true;
          out.push(v);
          for (let k = 1; k < span; k++) out.push('');
        }
      });
      if (!out.some((x) => x !== '')) return;
      if (isTotal) totals.add(rows.length);
      rows.push(out);
    };
    Array.from(t.tBodies).forEach((b) => Array.from(b.rows).forEach((r) => add(r, false)));
    if (t.tFoot) Array.from(t.tFoot.rows).forEach((r) => add(r, true));
    if (keep) header = header.filter((_, j) => keep[j]);
    const width = Math.max(header.length, ...rows.map((r) => r.length), 0);
    return { name: tableName(t, i, fallbackName), header, rows, money: Array.from({ length: width }, (_, j) => !!money[j]), totals };
  }).filter((t) => t.rows.length || t.header.length);
}

const fileSafe = (s: string) => s.replace(/[\\/:*?"<>|[\]]+/g, ' ').replace(/\s+/g, ' ').trim() || 'تصدير';
const riyadhNow = () => new Date(Date.now() + 3 * 3600_000);
const stamp = () => riyadhNow().toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
const nowText = () => riyadhNow().toISOString().slice(0, 16).replace('T', ' ');

function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

async function logoBase64(url?: string | null): Promise<{ base64: string; ext: 'png' | 'jpeg' } | null> {
  if (!url) return null;
  try {
    const blob = await (await fetch(url)).blob();
    const ext = blob.type.includes('png') ? 'png' : blob.type.includes('jpeg') || blob.type.includes('jpg') ? 'jpeg' : null;
    if (!ext) return null;
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    buf.forEach((b) => { bin += String.fromCharCode(b); });
    return { base64: btoa(bin), ext };
  } catch {
    return null;
  }
}

// ألوان التقرير
const BRAND = 'FF1C5CAB';
const HEAD_BG = 'FFE8F0FB';
const ZEBRA = 'FFF7F9FC';
const LINE = 'FFD5DBE4';

/** Excel منسّق: عنوان، بيانات المنشأة والفترة، رأس ملوّن، تجميد الرأس، فلترة، أرقام حقيقية، صف إجمالي */
export async function exportExcel(tables: ExportedTable[], title: string, meta: ExportMeta = {}) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = meta.company ?? 'POS';
  wb.created = new Date();
  const logo = await logoBase64(meta.logo);
  const logoId = logo ? wb.addImage({ base64: logo.base64, extension: logo.ext }) : null;
  const used = new Set<string>();

  for (const t of tables) {
    let name = fileSafe(t.name).slice(0, 28) || 'ورقة';
    for (let n = 2; used.has(name); n++) name = `${fileSafe(t.name).slice(0, 25)} ${n}`;
    used.add(name);
    const width = Math.max(t.header.length, ...t.rows.map((r) => r.length), 1);
    const ws = wb.addWorksheet(name, {
      views: [{ rightToLeft: true, state: 'frozen', ySplit: 5, showGridLines: false }],
      pageSetup: { paperSize: 9, orientation: width > 6 ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true },
      headerFooter: { oddFooter: `&L&8صفحة &P من &N&R&8${meta.company ?? ''} — ${title}` },
    });

    // ── الترويسة: الصف 1 العنوان، 2 المنشأة، 3 الفترة/التاريخ
    const span = (r: number) => ws.mergeCells(r, 1, r, Math.max(width, 2));
    ws.getRow(1).height = 30;
    ws.getCell(1, 1).value = tables.length > 1 ? `${title} — ${t.name}` : title;
    ws.getCell(1, 1).font = { name: 'Arial', size: 16, bold: true, color: { argb: BRAND } };
    span(1);
    ws.getCell(2, 1).value = meta.company ?? '';
    ws.getCell(2, 1).font = { name: 'Arial', size: 11, bold: true };
    span(2);
    ws.getCell(3, 1).value = [meta.info, `تاريخ التصدير ${nowText()}`, meta.user ? `بواسطة ${meta.user}` : ''].filter(Boolean).join('   ·   ');
    ws.getCell(3, 1).font = { name: 'Arial', size: 9, color: { argb: 'FF5B6474' } };
    span(3);
    for (const r of [1, 2, 3]) ws.getCell(r, 1).alignment = { horizontal: 'right', vertical: 'middle', readingOrder: 'rtl' };
    if (logoId !== null) {
      // الشعار في أقصى يسار الترويسة (الورقة من اليمين لليسار)
      ws.addImage(logoId, { tl: { col: Math.max(width, 2) - 1 + 0.55, row: 0.15 }, ext: { width: 48, height: 48 } });
    }
    // خط فاصل
    for (let c = 1; c <= width; c++) ws.getCell(4, c).border = { top: { style: 'medium', color: { argb: BRAND } } };
    ws.getRow(4).height = 6;

    // ── رأس الجدول
    const HR = 5;
    if (t.header.length) {
      const hr = ws.getRow(HR);
      hr.height = 24;
      t.header.forEach((h, j) => {
        const c = hr.getCell(j + 1);
        c.value = h + (t.money[j] && !h.includes('ر.س') ? ' (ر.س)' : '');
        c.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF1F2937' } };
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEAD_BG } };
        c.alignment = { vertical: 'middle', horizontal: 'right', wrapText: true, readingOrder: 'rtl' };
        c.border = { bottom: { style: 'thin', color: { argb: BRAND } } };
      });
    }

    // ── البيانات
    t.rows.forEach((r, i) => {
      const row = ws.getRow(HR + 1 + i);
      const total = t.totals.has(i);
      for (let j = 0; j < width; j++) {
        const c = row.getCell(j + 1);
        const v = r[j] ?? '';
        c.value = v;
        c.font = { name: 'Arial', size: 10, bold: total };
        c.alignment = { vertical: 'middle', horizontal: typeof v === 'number' ? 'left' : 'right', readingOrder: 'rtl' };
        if (typeof v === 'number') c.numFmt = t.money[j] ? '#,##0.00;[Red]-#,##0.00' : Number.isInteger(v) ? '#,##0;[Red]-#,##0' : '#,##0.00##;[Red]-#,##0.00##';
        if (total) {
          c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEAD_BG } };
          c.border = { top: { style: 'thin', color: { argb: BRAND } }, bottom: { style: 'double', color: { argb: BRAND } } };
        } else {
          if (i % 2 === 1) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA } };
          c.border = { bottom: { style: 'hair', color: { argb: LINE } } };
        }
      }
    });

    // ── صف إجمالي تلقائي للأعمدة المالية إذا لم يكن في الجدول إجمالي
    const last = HR + t.rows.length;
    if (t.rows.length > 1 && !t.totals.size && t.money.some(Boolean)) {
      const row = ws.getRow(last + 1);
      row.getCell(1).value = 'الإجمالي';
      for (let j = 0; j < width; j++) {
        const c = row.getCell(j + 1);
        if (t.money[j]) {
          const L = ws.getColumn(j + 1).letter;
          c.value = { formula: `SUM(${L}${HR + 1}:${L}${last})` };
          c.numFmt = '#,##0.00;[Red]-#,##0.00';
        }
        c.font = { name: 'Arial', size: 10, bold: true };
        c.alignment = { horizontal: j === 0 ? 'right' : 'left', readingOrder: 'rtl' };
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEAD_BG } };
        c.border = { top: { style: 'thin', color: { argb: BRAND } }, bottom: { style: 'double', color: { argb: BRAND } } };
      }
    }

    // ── عرض الأعمدة
    for (let j = 0; j < width; j++) {
      const lens = [t.header[j] ?? '', ...t.rows.map((r) => (typeof r[j] === 'number' ? (r[j] as number).toLocaleString('en-US', { minimumFractionDigits: 2 }) : String(r[j] ?? '')))].map((s) => s.length);
      ws.getColumn(j + 1).width = Math.min(50, Math.max(11, Math.max(...lens) + 3));
    }
    if (t.header.length && t.rows.length) ws.autoFilter = { from: { row: HR, column: 1 }, to: { row: last, column: width } };
    ws.pageSetup.printTitlesRow = `${HR}:${HR}`;
  }

  const buf = await wb.xlsx.writeBuffer();
  download(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${fileSafe(title)}_${stamp()}.xlsx`);
}

/** تهريب النص قبل كتابته في HTML (نوافذ الطباعة) */
export const esc = (s: string | number) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const fmtNum = (v: number, money: boolean) =>
  v.toLocaleString('en-US', money ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 4 });

/** PDF عبر الطباعة: ترويسة بالشعار، أعمدة أرقام محاذاة، صفوف إجماليات، ترقيم صفحات، وأفقي تلقائيًا للجداول العريضة */
export function exportPdf(tables: ExportedTable[], title: string, meta: ExportMeta = {}) {
  const wide = tables.some((t) => Math.max(t.header.length, ...t.rows.map((r) => r.length)) > 7);
  const body = tables.map((t) => {
    const autoTotal = t.rows.length > 1 && !t.totals.size && t.money.some(Boolean)
      ? t.money.map((m, j) => (j === 0 ? 'الإجمالي' : m ? t.rows.reduce((s, r) => s + (typeof r[j] === 'number' ? (r[j] as number) : 0), 0) : ''))
      : null;
    const tr = (r: (string | number)[], cls = '') => `<tr class="${cls}">${r.map((v, j) =>
      `<td class="${typeof v === 'number' ? 'n' : ''}">${typeof v === 'number' ? esc(fmtNum(v, t.money[j])) : esc(v)}</td>`).join('')}</tr>`;
    return `
    <section>
      ${tables.length > 1 || t.name !== title ? `<h2>${esc(t.name)} <small>${t.rows.length - t.totals.size} سجل</small></h2>` : ''}
      <table>
        ${t.header.length ? `<thead><tr>${t.header.map((h, j) => `<th class="${t.money[j] ? 'n' : ''}">${esc(h)}${t.money[j] && !h.includes('ر.س') ? ' <span>(ر.س)</span>' : ''}</th>`).join('')}</tr></thead>` : ''}
        <tbody>${t.rows.map((r, i) => tr(r, t.totals.has(i) ? 'tot' : '')).join('')}${autoTotal ? tr(autoTotal, 'tot') : ''}</tbody>
      </table>
    </section>`;
  }).join('');

  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${esc(title)}</title>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;600;700&display=swap" rel="stylesheet">
<style>
  @page { size: A4 ${wide ? 'landscape' : 'portrait'}; margin: 12mm 10mm 14mm;
    @bottom-left { content: "صفحة " counter(page) " من " counter(pages); font-size: 8px; color: #777; }
    @bottom-right { content: "${esc(meta.company ?? '')}"; font-size: 8px; color: #777; } }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font-family: 'IBM Plex Sans Arabic', 'Segoe UI', Tahoma, sans-serif; color: #111827; font-size: 10.5px; margin: 0; }
  header { display: flex; align-items: center; gap: 14px; padding-bottom: 10px; margin-bottom: 14px; border-bottom: 2.5px solid #1c5cab; }
  header img { width: 52px; height: 52px; object-fit: contain; }
  header .t { flex: 1; }
  header h1 { font-size: 18px; margin: 0 0 2px; color: #1c5cab; }
  header .co { font-weight: 700; font-size: 12px; }
  header .m { color: #5b6474; font-size: 9.5px; text-align: left; line-height: 1.6; }
  .info { background: #f2f5f9; border-radius: 6px; padding: 6px 10px; margin-bottom: 12px; color: #374151; }
  h2 { font-size: 12.5px; margin: 16px 0 6px; color: #111827; }
  h2 small { color: #8a93a3; font-weight: 400; font-size: 9.5px; margin-inline-start: 6px; }
  section { break-inside: auto; }
  table { width: 100%; border-collapse: collapse; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; }
  th { background: #e8f0fb; color: #1f2937; font-weight: 700; text-align: start; border-bottom: 1.5px solid #1c5cab; padding: 6px 7px; font-size: 10px; }
  th span { font-weight: 400; color: #5b6474; }
  td { padding: 5px 7px; border-bottom: 0.6px solid #dfe4ec; text-align: start; vertical-align: top; }
  .n { direction: ltr; text-align: left; font-variant-numeric: tabular-nums; white-space: nowrap; }
  th.n { text-align: left; direction: rtl; }
  tbody tr:nth-child(even) td { background: #f8fafc; }
  tr.tot td { background: #e8f0fb !important; font-weight: 700; border-top: 1.5px solid #1c5cab; border-bottom: 3px double #1c5cab; }
</style></head><body>
<header>
  ${meta.logo ? `<img src="${esc(meta.logo)}" alt="">` : ''}
  <div class="t"><h1>${esc(title)}</h1><div class="co">${esc(meta.company ?? '')}</div></div>
  <div class="m">تاريخ التصدير<br><b>${esc(nowText())}</b>${meta.user ? `<br>${esc(meta.user)}` : ''}</div>
</header>
${meta.info ? `<div class="info">${esc(meta.info)}</div>` : ''}
${body || '<p>لا توجد بيانات</p>'}
</body></html>`;

  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;inset-inline-end:0;bottom:0;width:0;height:0;border:0;';
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(html);
  doc.close();
  let done = false;
  const go = () => {
    if (done) return;
    done = true;
    frame.contentWindow!.focus();
    frame.contentWindow!.print();
    setTimeout(() => frame.remove(), 2000);
  };
  // انتظار الخط والشعار (بحد أقصى ثانيتين)
  const ready = Promise.all([
    (doc as Document & { fonts?: FontFaceSet }).fonts?.ready ?? Promise.resolve(),
    ...Array.from(doc.images).map((img) => (img.complete ? Promise.resolve() : new Promise((r) => { img.onload = img.onerror = r; }))),
  ]);
  Promise.race([ready, new Promise((r) => setTimeout(r, 2000))]).then(() => setTimeout(go, 100));
}
