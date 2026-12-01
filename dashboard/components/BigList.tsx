'use client';

import { useEffect, useMemo, useState } from 'react';
import { norm } from './SearchSelect';

/**
 * أدوات القوائم الكبيرة (مئات الفروع والأجهزة):
 * مربعات عدّ قابلة للنقر كفلتر، بحث موحّد، تجميع، وتقسيم صفحات.
 * القاعدة: الشاشة تبدأ بالملخص والاستثناءات، لا بجدول كل الصفوف.
 */

export type Tone = 'ok' | 'warn' | 'err' | 'info' | 'muted';
export interface Tile { key: string; label: string; count: number; tone?: Tone; hint?: string }

/** مربعات عدّ؛ النقر يفلتر القائمة، والنقر مرة أخرى يلغي الفلتر */
export function FilterTiles({ tiles, value, onChange }: { tiles: Tile[]; value: string; onChange: (k: string) => void }) {
  return (
    <div className="ftiles" role="group" aria-label="تصفية حسب الحالة">
      {tiles.map((t) => (
        <button key={t.key} type="button" className={`ftile t-${t.tone ?? 'muted'}${value === t.key ? ' on' : ''}`}
          aria-pressed={value === t.key} title={t.hint} onClick={() => onChange(value === t.key ? '' : t.key)}>
          <span className="ftile-n">{t.count.toLocaleString('en-US')}</span>
          <span className="ftile-l">{t.label}</span>
        </button>
      ))}
    </div>
  );
}

/** تقسيم صفحات بسيط (صفحة = 50 صفًا افتراضيًا) يعود للأولى عند تغيّر الفلاتر */
export function usePaged<T>(rows: T[], size = 50, resetKey: unknown = null) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  useEffect(() => { setPage(0); }, [resetKey]);
  useEffect(() => { if (page >= pages) setPage(pages - 1); }, [page, pages]);
  const slice = useMemo(() => rows.slice(page * size, page * size + size), [rows, page, size]);
  return { slice, page, pages, setPage, total: rows.length, from: rows.length ? page * size + 1 : 0, to: Math.min(rows.length, page * size + size) };
}

export function Pager({ p }: { p: ReturnType<typeof usePaged> }) {
  if (p.pages <= 1) return p.total ? <div className="pager muted small">{p.total} صف</div> : null;
  return (
    <div className="pager">
      <span className="muted small">{p.from}–{p.to} من {p.total.toLocaleString('en-US')}</span>
      <span className="pager-btns">
        <button className="btn small" disabled={p.page === 0} onClick={() => p.setPage(0)} aria-label="الأولى">«</button>
        <button className="btn small" disabled={p.page === 0} onClick={() => p.setPage(p.page - 1)}>السابق</button>
        <span className="small">صفحة {p.page + 1} من {p.pages}</span>
        <button className="btn small" disabled={p.page >= p.pages - 1} onClick={() => p.setPage(p.page + 1)}>التالي</button>
        <button className="btn small" disabled={p.page >= p.pages - 1} onClick={() => p.setPage(p.pages - 1)} aria-label="الأخيرة">»</button>
      </span>
    </div>
  );
}

/** فلترة نصية موحّدة على عدة حقول */
export function matches(q: string, ...fields: (string | null | undefined)[]) {
  const t = norm(q);
  if (!t) return true;
  const hay = norm(fields.filter(Boolean).join(' '));
  return t.split(/\s+/).every((w) => hay.includes(w));
}

/** تجميع صفوف حسب مفتاح مع الحفاظ على الترتيب */
export function groupRows<T>(rows: T[], keyOf: (r: T) => string): [string, T[]][] {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = keyOf(r);
    const a = m.get(k);
    if (a) a.push(r); else m.set(k, [r]);
  }
  return [...m.entries()];
}

/** شريط البحث والتجميع المعتاد فوق القوائم الكبيرة */
export function ListToolbar({ q, onQ, placeholder = 'ابحث بالفرع أو الكود أو الجهاز…', groupBy, onGroupBy, groupOptions, children }: {
  q: string; onQ: (s: string) => void; placeholder?: string;
  groupBy?: string; onGroupBy?: (g: string) => void; groupOptions?: [string, string][];
  children?: React.ReactNode;
}) {
  return (
    <div className="toolbar">
      <input type="search" placeholder={placeholder} value={q} onChange={(e) => onQ(e.target.value)} style={{ minWidth: 260 }} aria-label="بحث" />
      {groupOptions && onGroupBy && (
        <label className="inline">تجميع
          <select value={groupBy} onChange={(e) => onGroupBy(e.target.value)}>
            {groupOptions.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
      )}
      {children}
    </div>
  );
}
