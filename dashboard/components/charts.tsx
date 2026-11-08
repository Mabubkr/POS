'use client';

import { useEffect, useLayoutEffect, useState } from 'react';

/**
 * رسوم بيانية خفيفة بدون مكتبات خارجية (SVG).
 * القواعد: محور واحد، خطوط 2px، أطراف أعمدة مستديرة 4px، شبكة باهتة،
 * تلميح عند المرور على كل رسم، وجدول بيانات بديل في كل بطاقة.
 */

export type Fmt = (n: number) => string;

/** تنسيق مختصر للمحور: المبالغ بالهللة ← ريال مختصر */
export const compactSar = (h: number) => {
  const v = h / 100;
  const a = Math.abs(v);
  if (a >= 1e6) return `${(v / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
  if (a >= 1e3) return `${(v / 1e3).toFixed(a >= 1e4 ? 0 : 1)}K`;
  return `${Math.round(v)}`;
};

function niceStep(raw: number) {
  if (raw <= 0) return 1;
  const e = 10 ** Math.floor(Math.log10(raw));
  const f = raw / e;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * e;
}
function scaleY(max: number, ticks = 4) {
  const step = niceStep((max || 1) / ticks);
  const top = Math.max(step, Math.ceil((max || 1) / step) * step);
  return { top, ticks: Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step) };
}

/** يقيس عرض العنصر (callback ref حتى يعمل لو ظهر العنصر لاحقًا) */
function useWidth<T extends HTMLElement>() {
  const [el, setEl] = useState<T | null>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, w] as const;
}

export function pctChange(cur: number, prev: number) {
  if (!prev) return cur ? null : 0;
  return (cur - prev) / Math.abs(prev);
}

/** مؤشر التغير مقارنةً بالفترة السابقة. invert: الانخفاض جيد (مثل الإلغاءات) */
export function Delta({ cur, prev, invert, vs }: { cur: number; prev: number; invert?: boolean; vs?: string }) {
  if (!cur && !prev) return <span className="delta flat" title="لا توجد قيم في الفترتين">—</span>;
  const p = pctChange(cur, prev);
  if (p === null) return <span className="delta flat">جديد{vs && <span className="vs">{vs}</span>}</span>;
  const flat = Math.abs(p) < 0.0005;
  const good = invert ? p < 0 : p > 0;
  const cls = flat ? 'flat' : good ? 'up' : 'down';
  return (
    <span className={`delta ${cls}`} title="مقارنة بالفترة السابقة">
      {!flat && <span aria-hidden>{p > 0 ? '▲' : '▼'}</span>}
      {flat ? '0%' : `${Math.abs(p * 100).toFixed(Math.abs(p) < 0.1 ? 1 : 0)}%`}
      {vs && <span className="vs">{vs}</span>}
    </span>
  );
}

export function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2) return <svg className="spark" aria-hidden />;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const W = 84, H = 26;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * W},${H - 2 - ((v - min) / (max - min || 1)) * (H - 4)}`).join(' ');
  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} aria-hidden style={{ direction: 'ltr' }}>
      <polyline points={pts} fill="none" stroke="var(--series-1)" strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

// ───────────── خط زمني مع مقارنة بالفترة السابقة ─────────────

export interface TrendPoint { label: string; tip: string; value: number; prev?: number; prevTip?: string }

export function TrendChart({ points, format, axisFormat = compactSar, height = 260, curLabel = 'الفترة الحالية', prevLabel = 'الفترة السابقة' }: {
  points: TrendPoint[]; format: Fmt; axisFormat?: Fmt; height?: number; curLabel?: string; prevLabel?: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const hasPrev = points.some((p) => p.prev !== undefined);
  if (!points.length || points.every((p) => !p.value && !p.prev)) {
    return <div className="empty" style={{ textAlign: 'center' }}>لا توجد مبيعات في هذه الفترة ولا في الفترة السابقة لها</div>;
  }

  const pad = { l: 48, r: 14, t: 14, b: 28 };
  const W = Math.max(width, 200);
  const iw = W - pad.l - pad.r, ih = height - pad.t - pad.b;
  const max = Math.max(...points.map((p) => Math.max(p.value, p.prev ?? 0)), 0);
  const { top, ticks } = scaleY(max);
  const n = points.length;
  const x = (i: number) => pad.l + (n === 1 ? iw / 2 : (i / (n - 1)) * iw);
  const y = (v: number) => pad.t + ih - (v / top) * ih;
  const line = (get: (p: TrendPoint) => number | undefined) =>
    points.map((p, i) => (get(p) === undefined ? null : `${x(i)},${y(get(p)!)}`)).filter(Boolean).join(' L');
  const cur = `M${line((p) => p.value)}`;
  const area = `${cur} L${x(n - 1)},${y(0)} L${x(0)},${y(0)} Z`;
  const prev = hasPrev ? `M${line((p) => p.prev)}` : '';
  const labelEvery = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(iw / 64))));

  const onMove = (e: React.MouseEvent<SVGRectElement>) => {
    const r = (e.currentTarget as SVGRectElement).getBoundingClientRect();
    const px = e.clientX - r.left;
    setHover(n === 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round((px / r.width) * (n - 1)))));
  };
  const h = hover !== null ? points[hover] : null;

  return (
    <div>
      {hasPrev && (
        <div className="legend" style={{ marginBottom: 8 }}>
          <span><i className="key line" style={{ background: 'var(--series-1)' }} />{curLabel}</span>
          <span><i className="key dash" />{prevLabel}</span>
        </div>
      )}
      <div className="chart" ref={ref} style={{ height }}>
        {width > 0 && (
          <svg width={W} height={height} role="img" aria-label="رسم المبيعات عبر الزمن">
            <defs>
              <linearGradient id="trendFill" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor="var(--series-1)" stopOpacity={0.16} />
                <stop offset="1" stopColor="var(--series-1)" stopOpacity={0} />
              </linearGradient>
            </defs>
            <g className="grid">
              {ticks.map((t) => <line key={t} x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} />)}
            </g>
            <g className="axis">
              {ticks.map((t) => <text key={t} x={pad.l - 8} y={y(t) + 4} textAnchor="end">{axisFormat(t)}</text>)}
              {points.map((p, i) => (i % labelEvery === 0 || i === n - 1) && (i === n - 1 || n - 1 - i >= labelEvery * 0.6)
                ? <text key={i} x={x(i)} y={height - 8} textAnchor="middle">{p.label}</text> : null)}
            </g>
            {hasPrev && <path d={prev} fill="none" stroke="var(--series-prev)" strokeWidth={2} strokeDasharray="5 4" strokeLinejoin="round" />}
            {n > 1 && <path d={area} fill="url(#trendFill)" />}
            {n > 1 && <path d={cur} fill="none" stroke="var(--series-1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />}
            {n === 1 && <circle cx={x(0)} cy={y(points[0].value)} r={5} fill="var(--series-1)" />}
            {h && hover !== null && (
              <g>
                <line className="cross" x1={x(hover)} x2={x(hover)} y1={pad.t} y2={pad.t + ih} />
                {h.prev !== undefined && <circle cx={x(hover)} cy={y(h.prev)} r={4} fill="var(--series-prev)" stroke="var(--surface)" strokeWidth={2} />}
                <circle cx={x(hover)} cy={y(h.value)} r={4.5} fill="var(--series-1)" stroke="var(--surface)" strokeWidth={2} />
              </g>
            )}
            <rect x={pad.l} y={pad.t} width={iw} height={ih} fill="transparent" onMouseMove={onMove} onMouseLeave={() => setHover(null)} />
          </svg>
        )}
        {h && hover !== null && (
          <div className="chart-tip" style={{ left: Math.min(Math.max(x(hover), 90), W - 90), top: pad.t + 4 }}>
            <div className="t">{h.tip}</div>
            <div className="r"><span><i className="key" style={{ background: 'var(--series-1)' }} />{curLabel}</span><strong>{format(h.value)}</strong></div>
            {h.prev !== undefined && (
              <>
                <div className="r"><span><i className="key" style={{ background: 'var(--series-prev)' }} />{h.prevTip ?? prevLabel}</span><span>{format(h.prev)}</span></div>
                <div className="r"><span>التغير</span><Delta cur={h.value} prev={h.prev} /></div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ───────────── أعمدة رأسية (مثل المبيعات بالساعة) ─────────────

export interface ColumnPoint { label: string; tip: string; value: number; sub?: string }

export function ColumnChart({ points, format, axisFormat = compactSar, height = 220 }: {
  points: ColumnPoint[]; format: Fmt; axisFormat?: Fmt; height?: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  if (!points.length || points.every((p) => !p.value)) return <div className="empty">لا توجد بيانات للفترة</div>;
  const pad = { l: 44, r: 8, t: 20, b: 26 };
  const W = Math.max(width, 200);
  const iw = W - pad.l - pad.r, ih = height - pad.t - pad.b;
  const max = Math.max(...points.map((p) => p.value));
  const { top, ticks } = scaleY(max);
  const band = iw / points.length;
  const bw = Math.max(2, Math.min(36, band - Math.max(2, band * 0.28)));
  const y = (v: number) => pad.t + ih - (v / top) * ih;
  const peak = points.findIndex((p) => p.value === max);
  const labelEvery = Math.max(1, Math.ceil(points.length / Math.max(1, Math.floor(iw / 34))));
  const bar = (i: number, v: number) => {
    const x0 = pad.l + i * band + (band - bw) / 2, y0 = y(v), hgt = pad.t + ih - y0;
    const r = Math.min(4, bw / 2, hgt);
    return `M${x0},${pad.t + ih} V${y0 + r} Q${x0},${y0} ${x0 + r},${y0} H${x0 + bw - r} Q${x0 + bw},${y0} ${x0 + bw},${y0 + r} V${pad.t + ih} Z`;
  };
  const h = hover !== null ? points[hover] : null;

  return (
    <div className="chart" ref={ref} style={{ height }}>
      {width > 0 && (
        <svg width={W} height={height} role="img" aria-label="رسم أعمدة">
          <g className="grid">{ticks.map((t) => <line key={t} x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} />)}</g>
          <g className="axis">
            {ticks.map((t) => <text key={t} x={pad.l - 8} y={y(t) + 4} textAnchor="end">{axisFormat(t)}</text>)}
            {points.map((p, i) => i % labelEvery === 0 && <text key={i} x={pad.l + i * band + band / 2} y={height - 8} textAnchor="middle">{p.label}</text>)}
          </g>
          {points.map((p, i) => p.value > 0 && (
            <path key={i} d={bar(i, p.value)} fill="var(--series-1)" opacity={hover === null || hover === i ? 1 : 0.45} />
          ))}
          {peak >= 0 && hover === null && (
            <text className="peak-label" x={pad.l + peak * band + band / 2} y={y(max) - 6} textAnchor="middle">{axisFormat(max)}</text>
          )}
          {points.map((_, i) => (
            <rect key={i} x={pad.l + i * band} y={pad.t} width={band} height={ih} fill="transparent"
              onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} />
          ))}
        </svg>
      )}
      {h && hover !== null && (
        <div className="chart-tip" style={{ left: Math.min(Math.max(pad.l + hover * band + band / 2, 80), W - 80), top: Math.max(y(h.value) - 6, 50) }}>
          <div className="t">{h.tip}</div>
          <div className="r"><span>المبيعات</span><strong>{format(h.value)}</strong></div>
          {h.sub && <div className="r"><span>الطلبات</span><span>{h.sub}</span></div>}
        </div>
      )}
    </div>
  );
}

// ───────────── ترتيب بأشرطة أفقية (لون واحد = مقدار) ─────────────

export interface RankRow { key: string; label: string; value: number; sub?: string }

export function RankBars({ rows, format, limit = 8, showShare = true }: { rows: RankRow[]; format: Fmt; limit?: number; showShare?: boolean }) {
  const [hover, setHover] = useState<string | null>(null);
  if (!rows.length) return <div className="empty">لا توجد بيانات للفترة</div>;
  const sorted = [...rows].sort((a, b) => b.value - a.value);
  const shown = sorted.slice(0, limit);
  const rest = sorted.slice(limit);
  if (rest.length) shown.push({ key: '__other', label: `أخرى (${rest.length})`, value: rest.reduce((s, r) => s + r.value, 0) });
  const total = rows.reduce((s, r) => s + r.value, 0) || 1;
  const max = Math.max(...shown.map((r) => r.value), 1);
  return (
    <div className="rank">
      {shown.map((r) => (
        <div key={r.key} className="rank-row" onMouseEnter={() => setHover(r.key)} onMouseLeave={() => setHover(null)}
          title={`${r.label}: ${format(r.value)}${r.sub ? ` · ${r.sub}` : ''}`}>
          <span className="lbl">{r.label}</span>
          <span className="track"><span className="fill" style={{ width: `${(r.value / max) * 100}%`, opacity: hover && hover !== r.key ? 0.5 : 1, background: r.key === '__other' ? 'var(--series-prev)' : undefined }} /></span>
          <span className="val">{format(r.value)}{showShare && <span className="muted">{((r.value / total) * 100).toFixed(0)}%</span>}</span>
        </div>
      ))}
    </div>
  );
}

// ───────────── توزيع النسب: شريط مكدّس + مفتاح ─────────────

export interface Segment { key: string; label: string; value: number; color: string; sub?: string }

export function StackBar({ segments, format }: { segments: Segment[]; format: Fmt }) {
  const [hover, setHover] = useState<string | null>(null);
  const total = segments.reduce((s, x) => s + x.value, 0);
  if (!total) return <div className="empty">لا توجد بيانات للفترة</div>;
  return (
    <div>
      <div className="stack" role="img" aria-label="توزيع النسب">
        {segments.filter((s) => s.value > 0).map((s) => (
          <span key={s.key} style={{ width: `${(s.value / total) * 100}%`, background: s.color, opacity: hover && hover !== s.key ? 0.4 : 1 }}
            title={`${s.label}: ${format(s.value)} (${((s.value / total) * 100).toFixed(1)}%)`}
            onMouseEnter={() => setHover(s.key)} onMouseLeave={() => setHover(null)} />
        ))}
      </div>
      <div className="stack-legend">
        {segments.map((s) => (
          <div key={s.key} className="row" onMouseEnter={() => setHover(s.key)} onMouseLeave={() => setHover(null)}
            style={{ opacity: hover && hover !== s.key ? 0.55 : 1 }}>
            <span><i className="key" style={{ background: s.color }} />{s.label}{s.sub && <span className="faint small">{s.sub}</span>}</span>
            <span>{format(s.value)}</span>
            <span className="muted small" style={{ minWidth: 42, textAlign: 'end' }}>{((s.value / total) * 100).toFixed(1)}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** بطاقة مؤشر رئيسية مع التغير ومنحنى صغير */
export function KpiTile({ label, value, unit, cur, prev, invert, spark, warn, hint }: {
  label: string; value: string; unit?: string; cur?: number; prev?: number; invert?: boolean; spark?: number[]; warn?: boolean; hint?: string;
}) {
  return (
    <div className={`kpi ${warn ? 'warn' : ''}`} title={hint}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      {unit && <div className="kpi-sub">{unit}</div>}
      <div className="kpi-foot">
        {cur !== undefined && prev !== undefined ? <Delta cur={cur} prev={prev} invert={invert} /> : <span />}
        {spark && <Sparkline values={spark} />}
      </div>
    </div>
  );
}

/** تُستخدم لإظهار المحتوى بعد التحميل فقط (لتفادي اختلاف العرض بين الخادم والمتصفح) */
export function useMounted() {
  const [m, setM] = useState(false);
  useEffect(() => setM(true), []);
  return m;
}
