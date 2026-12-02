'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { Branch } from '../lib/api';

export interface Opt { value: string; label: string; hint?: string; group?: string; keywords?: string }

/** يوحّد الحروف العربية للبحث: أ/إ/آ→ا، ة→ه، ى→ي، ويحذف التشكيل */
export function norm(s: string): string {
  return s.toLowerCase().replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').trim();
}

const MAX = 200;

/**
 * قائمة اختيار بالبحث — بديل <select> للقوائم الطويلة (مئات الفروع).
 * تبحث في الاسم والكود والوصف، تجمّع الخيارات، وتدعم لوحة المفاتيح.
 */
export default function SearchSelect({ value, onChange, options, allLabel, placeholder = 'اختر…', ariaLabel, disabled, minWidth = 200, required }: {
  value: string;
  onChange: (v: string) => void;
  options: Opt[];
  /** خيار فارغ في أعلى القائمة (مثل «كل الفروع»)؛ بدونه لا يمكن إلغاء الاختيار */
  allLabel?: string;
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  minWidth?: number;
  required?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  // داخل <label>: اسم الزر من نص الحقل (الموقع، يورّد له…) لا من الاسم الافتراضي
  const [inLabel, setInLabel] = useState(false);
  useEffect(() => { setInLabel(!!box.current?.closest('label')); }, []);

  const selected = options.find((o) => o.value === value);
  const label = selected ? selected.label : value === '' && allLabel ? allLabel : placeholder;

  const filtered = useMemo(() => {
    const t = norm(q);
    const all: Opt[] = allLabel !== undefined ? [{ value: '', label: allLabel }, ...options] : options;
    if (!t) return all;
    const words = t.split(/\s+/);
    return all.filter((o) => {
      const hay = norm(`${o.label} ${o.hint ?? ''} ${o.group ?? ''} ${o.keywords ?? ''}`);
      return words.every((w) => hay.includes(w));
    });
  }, [q, options, allLabel]);
  const shown = filtered.slice(0, MAX);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  useEffect(() => {
    if (open) {
      setQ('');
      const i = Math.max(0, (allLabel !== undefined ? [{ value: '' }, ...options] : options).findIndex((o) => o.value === value));
      setHi(i);
      setTimeout(() => input.current?.focus(), 0);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => { list.current?.querySelector<HTMLElement>(`[data-i="${hi}"]`)?.scrollIntoView({ block: 'nearest' }); }, [hi]);

  const pick = (o: Opt) => { onChange(o.value); setOpen(false); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(shown.length - 1, h + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (shown[hi]) pick(shown[hi]); }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
  };

  let lastGroup: string | undefined;
  return (
    <div className="ss" ref={box} style={{ minWidth }}>
      <button type="button" className={`ss-btn${selected || (value === '' && allLabel) ? '' : ' ss-ph'}`} disabled={disabled}
        aria-haspopup="listbox" aria-expanded={open} aria-label={inLabel ? undefined : ariaLabel} aria-required={required}
        onClick={() => setOpen((o) => !o)} onKeyDown={(e) => { if (e.key === 'ArrowDown' && !open) { e.preventDefault(); setOpen(true); } }}>
        <span className="ss-label">{label}</span>
        <span className="ss-caret" aria-hidden>▾</span>
      </button>
      {open && (
        <div className="ss-pop" role="dialog">
          <input ref={input} className="ss-q" placeholder="ابحث بالاسم أو الكود…" value={q} onKeyDown={onKey}
            onChange={(e) => { setQ(e.target.value); setHi(0); }} aria-label="بحث" />
          <ul className="ss-list" role="listbox" ref={list}>
            {shown.map((o, i) => {
              const head = o.group && o.group !== lastGroup ? o.group : null;
              lastGroup = o.group;
              return (
                <li key={`${o.value}|${i}`} role="presentation">
                  {head && <div className="ss-group">{head}</div>}
                  <div data-i={i} role="option" aria-selected={o.value === value}
                    className={`ss-opt${i === hi ? ' hi' : ''}${o.value === value ? ' on' : ''}`}
                    onMouseEnter={() => setHi(i)} onMouseDown={(e) => { e.preventDefault(); pick(o); }}>
                    <span>{o.label}</span>{o.hint && <span className="ss-hint">{o.hint}</span>}
                  </div>
                </li>
              );
            })}
            {!shown.length && <li className="ss-empty">لا نتائج</li>}
          </ul>
          {filtered.length > MAX && <div className="ss-more">يظهر أول {MAX} من {filtered.length} — اكتب للتضييق</div>}
        </div>
      )}
    </div>
  );
}

/** خيارات الفروع: «الكود · الاسم» مع المدينة، مجمّعة حسب المنطقة أو شركة الامتياز إن أُعطيت */
export function branchOptions(branches: Partial<Branch>[], groupOf?: (b: Partial<Branch>) => string | undefined): Opt[] {
  const opts = branches.map((b) => ({
    value: b.id!,
    label: `${b.code ? `${b.code} · ` : ''}${b.name}`,
    hint: b.city ?? undefined,
    group: groupOf?.(b),
    keywords: `${b.nameEn ?? ''} ${b.district ?? ''}`,
  }));
  if (groupOf) opts.sort((a, b) => (a.group ?? '￿').localeCompare(b.group ?? '￿', 'ar'));
  return opts;
}

/** اختيار فرع بالبحث — يستبدل <select> الفروع في كل الشاشات */
export function BranchPicker({ branches, value, onChange, allLabel, placeholder = 'اختر الفرع', groupOf, ariaLabel = 'الفرع', minWidth, disabled, required }: {
  branches: Partial<Branch>[];
  value: string;
  onChange: (v: string) => void;
  allLabel?: string;
  placeholder?: string;
  groupOf?: (b: Partial<Branch>) => string | undefined;
  ariaLabel?: string;
  minWidth?: number;
  disabled?: boolean;
  required?: boolean;
}) {
  const options = useMemo(() => branchOptions(branches, groupOf), [branches, groupOf]);
  return <SearchSelect value={value} onChange={onChange} options={options} allLabel={allLabel} placeholder={placeholder}
    ariaLabel={ariaLabel} minWidth={minWidth} disabled={disabled} required={required} />;
}
