'use client';

import { useEffect } from 'react';

/**
 * فرز كل الجداول بالنقر على رأس العمود (تصاعدي ← تنازلي ← الترتيب الأصلي)،
 * والجداول الزمنية تبدأ بالأحدث في الأعلى ما لم يفرزها المستخدم.
 * يعمل على الصفوف الظاهرة فقط (الصفحة الحالية)، ويُبقي صفوف الإجمالي أسفل الجدول.
 * يُستثنى جدول فيه حقول إدخال أو صفوف مدمجة، أو عليه class="no-sort".
 * data-keep-order على الجدول (أو حاويته) يُبقي ترتيب الخادم افتراضيًا (مثل الصلاحية: الأقرب انتهاءً أولًا، وكشف الحساب التراكمي بالتسلسل) مع بقاء الفرز بالنقر.
 */

type Dir = 'asc' | 'desc';
interface State { col: number; dir: Dir; touched: boolean; applying: boolean; original: HTMLTableRowElement[] }

const AR_DIGITS = /[٠-٩۰-۹]/g;
const norm = (s: string) =>
  s.replace(AR_DIGITS, (d) => String('٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹'.indexOf(d) % 10)).replace(/[‎‏‪-‮]/g, '').replace(/\s+/g, ' ').trim();

/** تاريخ (+ وقت إن وُجد) بصيغ: 29/11/2026 و 29-11-2026 و 2026-11-29 → رقم قابل للمقارنة */
function parseDate(s: string): number | null {
  let y: number, m: number, d: number;
  let r = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (r) { y = +r[1]; m = +r[2]; d = +r[3]; }
  else if ((r = s.match(/(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/))) { d = +r[1]; m = +r[2]; y = +r[3]; }
  else return null;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = s.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  return Date.UTC(y, m - 1, d, t ? +t[1] : 0, t ? +t[2] : 0, t ? +(t[3] ?? 0) : 0);
}

function parseNumber(s: string): number | null {
  const t = s.replace(/ر\.?\s?س\.?|SAR|%|٪/g, '').replace(/[,،\s]/g, '').replace(/^\+/, '').replace(/[^\d.\-]*$/g, '').replace(/^[^\d.\-]+/, '');
  if (!t || !/^-?\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
}

type Kind = 'date' | 'num' | 'text';
interface Key { kind: Kind; v: number | string }

function columnKeys(cells: string[]): { kind: Kind; keys: Key[] } {
  const filled = cells.filter((c) => c && c !== '—' && c !== '-');
  const frac = (n: number) => (filled.length ? n / filled.length : 0);
  const dates = filled.filter((c) => parseDate(c) != null).length;
  // العمود الذي يحوي اسم يوم وتاريخ ("الأحد 29/11 29-11-2026") أو تاريخ ووقت يُعدّ تاريخًا
  if (filled.length && frac(dates) >= 0.8) {
    return { kind: 'date', keys: cells.map((c) => ({ kind: 'date', v: parseDate(c) ?? Number.NEGATIVE_INFINITY })) };
  }
  const nums = filled.filter((c) => parseNumber(c) != null).length;
  if (filled.length && frac(nums) >= 0.8) {
    return { kind: 'num', keys: cells.map((c) => ({ kind: 'num', v: parseNumber(c) ?? Number.NEGATIVE_INFINITY })) };
  }
  return { kind: 'text', keys: cells.map((c) => ({ kind: 'text', v: c })) };
}

const cmp = (a: Key, b: Key) => (a.kind === 'text' ? String(a.v).localeCompare(String(b.v), 'ar', { numeric: true }) : (a.v as number) - (b.v as number));

const isTotalRow = (tr: HTMLTableRowElement) => tr.parentElement?.tagName === 'TFOOT' || /^(الإجمالي|الاجمالي|المجموع|إجمالي)/.test(norm(tr.cells[0]?.textContent ?? ''));

function eligible(t: HTMLTableElement): boolean {
  if (t.classList.contains('no-sort') || t.closest('[data-nosort]')) return false;
  if (!t.tHead || !t.tHead.rows[0] || t.tHead.rows[0].cells.length < 2) return false;
  const body = t.tBodies[0];
  if (!body) return false;
  if (body.querySelector('input, select, textarea')) return false;
  const rows = Array.from(body.rows);
  if (rows.some((r) => Array.from(r.cells).some((c) => c.colSpan > 1) && r.cells.length > 1)) return false; // صفوف تفاصيل مدمجة
  return true;
}

export default function TableSort() {
  useEffect(() => {
    const states = new WeakMap<HTMLTableElement, State>();

    const dataRows = (t: HTMLTableElement) => {
      const body = t.tBodies[0];
      const all = Array.from(body.rows).filter((r) => !(r.cells.length === 1 && r.cells[0].colSpan > 1)); // «لا توجد بيانات»
      return { data: all.filter((r) => !isTotalRow(r)), totals: all.filter(isTotalRow), body };
    };

    const mark = (t: HTMLTableElement, st: State | null) => {
      Array.from(t.tHead!.rows[0].cells).forEach((th, i) => {
        if (st && st.col === i) th.setAttribute('aria-sort', st.dir === 'asc' ? 'ascending' : 'descending');
        else th.removeAttribute('aria-sort');
      });
    };

    const apply = (t: HTMLTableElement, st: State) => {
      const { data, totals, body } = dataRows(t);
      if (data.length < 2) return;
      st.applying = true;
      const { kind, keys } = columnKeys(data.map((r) => norm(r.cells[st.col]?.textContent ?? '')));
      void kind;
      const idx = new Map(data.map((r, i) => [r, i]));
      const k = new Map(data.map((r, i) => [r, keys[i]]));
      const sorted = [...data].sort((a, b) => {
        const c = cmp(k.get(a)!, k.get(b)!);
        return (st.dir === 'asc' ? c : -c) || idx.get(a)! - idx.get(b)!;
      });
      mark(t, st);
      if (sorted.every((r, i) => r === data[i])) { st.applying = false; return; } // مرتّب أصلًا: لا لمس للـDOM (يمنع حلقة المراقبة)
      const anchor = totals[0] ?? null;
      sorted.forEach((r) => body.insertBefore(r, anchor));
      queueMicrotask(() => { st.applying = false; });
    };

    /** أول عمود تاريخ (إن وُجد) ليكون الأحدث أعلى افتراضيًا */
    const dateColumn = (t: HTMLTableElement): number => {
      const { data } = dataRows(t);
      if (data.length < 2) return -1;
      const n = t.tHead!.rows[0].cells.length;
      for (let c = 0; c < n; c++) {
        if (columnKeys(data.map((r) => norm(r.cells[c]?.textContent ?? ''))).kind === 'date') return c;
      }
      return -1;
    };

    const setup = (t: HTMLTableElement) => {
      if (t.dataset.sortable) return;
      if (!eligible(t)) return;
      t.dataset.sortable = '1';
      const st: State = { col: -1, dir: 'desc', touched: false, applying: false, original: [] };
      states.set(t, st);
      const heads = Array.from(t.tHead!.rows[0].cells);
      const hit = (i: number) => {
        const { data } = dataRows(t);
        if (!st.touched) st.original = [...data];
        st.touched = true;
        if (st.col === i && st.dir === 'desc') { // الثالثة: عودة للترتيب الأصلي
          st.col = -1;
          const { totals, body } = dataRows(t);
          st.applying = true;
          st.original.filter((r) => r.isConnected).forEach((r) => body.insertBefore(r, totals[0] ?? null));
          mark(t, null);
          queueMicrotask(() => { st.applying = false; });
          st.touched = false;
          return;
        }
        st.dir = st.col === i && st.dir === 'asc' ? 'desc' : 'asc';
        st.col = i;
        apply(t, st);
      };
      heads.forEach((th, i) => {
        if (!th.textContent?.trim()) return; // عمود الأزرار
        th.classList.add('sortable-th');
        th.tabIndex = 0;
        th.addEventListener('click', () => hit(i));
        th.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); hit(i); } });
      });
    };

    /** افتراضي: الأحدث أعلى للجداول الزمنية — ويُعاد عند تحميل بيانات جديدة ما لم يختر المستخدم عمودًا */
    const autoDefault = (t: HTMLTableElement) => {
      const st = states.get(t);
      if (!st || st.touched || st.applying) return;
      if (t.closest('[data-keep-order]')) return;
      const c = dateColumn(t);
      if (c < 0) return;
      st.col = c; st.dir = 'desc';
      apply(t, st);
    };

    const watched = new WeakSet<HTMLTableElement>();
    const scan = () => {
      document.querySelectorAll<HTMLTableElement>('table').forEach((t) => {
        setup(t);
        const st = states.get(t);
        if (st && !watched.has(t)) {
          watched.add(t);
          new MutationObserver(() => {
            if (st.applying) return;
            if (st.touched && st.col >= 0) apply(t, st); // صفوف جديدة بعد الفرز اليدوي
            else autoDefault(t);
          }).observe(t.tBodies[0], { childList: true });
        }
        if (st) autoDefault(t);
      });
    };

    let raf = 0;
    const schedule = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(scan); };
    const root = new MutationObserver(schedule);
    root.observe(document.body, { childList: true, subtree: true });
    schedule();
    return () => { root.disconnect(); cancelAnimationFrame(raf); };
  }, []);
  return null;
}
