'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import Shell, { ErrorBox } from '../../components/Shell';
import ScopeFilters, { Scope, emptyScope, scopeQuery } from '../../components/ScopeFilters';
import { ColumnChart, RankBars } from '../../components/charts';
import SearchSelect, { norm } from '../../components/SearchSelect';
import { api, businessToday, getSession, sar } from '../../lib/api';

interface Def { id: string; group: string; title: string; desc: string; filters: string[]; groupBy?: { key: string; label: string }[] }
type ColType = 'text' | 'int' | 'money' | 'pct' | 'date' | 'datetime' | 'time' | 'hour' | 'qty';
interface Col { key: string; label: string; type: ColType; total?: boolean }
interface Result {
  report: { id: string; title: string }; from: string; to: string; ms: number;
  columns: Col[]; rows: Record<string, unknown>[]; totals?: Record<string, number>; truncated?: boolean; note?: string;
  chart?: { x: string; y: string; kind: 'bar' | 'line' };
  kpis?: { label: string; value: number; type: 'money' | 'int' }[];
}
interface Opt { id: string; name: string; code?: string }
interface Options { users: Opt[]; devices: Opt[]; categories: Opt[]; tenders: Opt[]; suppliers?: Opt[] }

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400_000) + 1;
const TYPES: [string, string][] = [['DRIVE_THRU', 'درايف ثرو'], ['TAKEAWAY', 'سفري'], ['DINE_IN', 'محلي'], ['DELIVERY', 'توصيل']];
const num = (n: number, d = 0) => n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });

function fmt(c: Col, v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v);
  switch (c.type) {
    case 'money': return sar(n);
    case 'int': return num(n);
    case 'qty': return num(n, Number.isInteger(n) ? 0 : 2);
    case 'pct': return `${(n * 100).toFixed(1)}%`;
    case 'hour': return `${String(n).padStart(2, '0')}:00`;
    case 'date': return String(v);
    case 'datetime': return new Date(String(v)).toLocaleString('en-GB', { timeZone: 'Asia/Riyadh', day: 'numeric', month: 'numeric', year: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
    default: return String(v);
  }
}
const numeric = (t: ColType) => ['money', 'int', 'qty', 'pct', 'hour'].includes(t);

export default function ReportsPage() {
  return <Suspense fallback={null}><ReportsCenter /></Suspense>;
}

/**
 * التقرير المفتوح يُقرأ من رابط الصفحة عبر راوتر Next (‎?id=)، فأي رابط إلى «/reports»
 * — من القائمة الجانبية أو التبويب أو مسار التنقّل — يعيد المستخدم إلى قائمة التقارير.
 */
function ReportsCenter() {
  const [catalog, setCatalog] = useState<Def[]>([]);
  const params = useSearchParams();
  const id = params.get('id');
  const focusGroup = params.get('g');
  const router = useRouter();
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Def[]>('/admin/report-center').then(setCatalog).catch((e) => setError(e.message));
  }, []);

  const open = (rid: string | null) => router.push(rid ? `/reports?id=${rid}` : '/reports', { scroll: true });
  // الرجوع من مسار التنقّل إلى مجموعة معيّنة: نمرّر إليها
  useEffect(() => {
    if (id || !focusGroup || !catalog.length) return;
    const gi = [...new Set(catalog.map((d) => d.group))].indexOf(focusGroup);
    if (gi >= 0) document.getElementById(`grp-${gi}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [id, focusGroup, catalog]);
  const def = catalog.find((d) => d.id === id);
  if (id && !catalog.length && !error) return <Shell title="مركز التقارير" noExport><p className="muted">جارٍ التحميل…</p></Shell>;
  if (def) return <Runner key={def.id} def={def} onBack={() => open(null)} />;

  const groups = [...new Set(catalog.map((d) => d.group))];
  const q = norm(search);
  return (
    <Shell title="مركز التقارير" noExport>
      <div className="toolbar">
        <input placeholder="ابحث عن تقرير (مثل: طرق الدفع، الأصناف، العجز)" value={search} onChange={(e) => setSearch(e.target.value)} style={{ minWidth: 320 }} />
        <span className="muted small">{catalog.length} تقريرًا في {groups.length} مجموعات · كل التقارير بأيام العمل، والمرتجع يُطرح في يومه</span>
      </div>
      <ErrorBox error={error} />
      <div className="report-groups">
        {groups.map((g, gi) => {
          const items = catalog.filter((d) => d.group === g && (!q || norm(`${d.title} ${d.desc} ${d.group}`).includes(q) || d.id === q));
          if (!items.length) return null;
          return (
            <section key={g} id={`grp-${gi}`} className={`card${g === focusGroup ? ' focus' : ''}`}>
              <h2>{g}</h2>
              <ul className="report-list">
                {items.map((d) => (
                  <li key={d.id}>
                    <button className="report-link" onClick={() => open(d.id)}>
                      <span className="report-no">{d.id}</span>
                      <span><strong>{d.title}</strong><span className="muted small">{d.desc}</span></span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </Shell>
  );
}

function Runner({ def, onBack }: { def: Def; onBack: () => void }) {
  const today = businessToday(getSession()?.company.dayCutoffMinutes);
  const store = `report-filters-${def.id}`;
  const initial = useMemo<Record<string, string>>(() => {
    try { return JSON.parse(localStorage.getItem(store) ?? '{}'); } catch { return {}; }
  }, [store]);
  const [from, setFrom] = useState(initial.from ?? addDays(today, -6));
  const [to, setTo] = useState(initial.to ?? today);
  const [scope, setScope] = useState<Scope>(emptyScope);
  const [v, setV] = useState<Record<string, string>>(() => {
    const { from: _f, to: _t, ...rest } = initial;
    return { includeRefunds: '1', top: '10', ...rest };
  });
  const set = (k: string, val: string) => setV((x) => ({ ...x, [k]: val }));
  const [opts, setOpts] = useState<Options | null>(null);
  const [reasons, setReasons] = useState<Opt[]>();
  const [res, setRes] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sort, setSort] = useState<{ key: string; desc: boolean } | null>(null);
  const has = (k: string) => def.filters.includes(k);

  useEffect(() => {
    if (def.filters.some((k) => ['cashier', 'device', 'category', 'tender', 'supplier'].includes(k))) {
      api<Options>('/admin/report-center/options').then(setOpts).catch(() => undefined);
    }
  }, [def]);

  useEffect(() => {
    if (def.filters.includes('reason')) api<{ code: string; label: string }[]>('/admin/reasons?kind=RECEIPT_SHORT').then((r) => setReasons(r.map((x) => ({ id: x.code, name: x.label })))).catch(() => undefined);
  }, [def]);

  // فترة المقارنة الافتراضية: الفترة السابقة بنفس الطول
  useEffect(() => {
    if (has('compare') && !v.from2) {
      const n = days(from, to);
      setV((x) => ({ ...x, from2: addDays(from, -n), to2: addDays(from, -1) }));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [def]);

  async function run() {
    setLoading(true);
    setError(null);
    setSort(null);
    const params: Record<string, string> = { from, to, ...scopeQuery(scope) };
    for (const [k, val] of Object.entries(v)) if (val !== '' && val != null) params[k] = val;
    try { localStorage.setItem(store, JSON.stringify({ from, to, ...v })); } catch { /* تخزين غير متاح */ }
    try {
      setRes(await api<Result>(`/admin/report-center/${def.id}?${new URLSearchParams(params)}`));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }
  // تشغيل أولي بالفلاتر المحفوظة
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { run(); }, [def.id]);

  const rows = useMemo(() => {
    if (!res || !sort) return res?.rows ?? [];
    const c = res.columns.find((x) => x.key === sort.key);
    return [...res.rows].sort((a, b) => {
      const x = a[sort.key], y = b[sort.key];
      const r = c && numeric(c.type) ? Number(x ?? -Infinity) - Number(y ?? -Infinity) : String(x ?? '').localeCompare(String(y ?? ''), 'ar');
      return sort.desc ? -r : r;
    });
  }, [res, sort]);

  const chartCol = res?.chart && res.columns.find((c) => c.key === res.chart!.y);
  const xCol = res?.chart && res.columns.find((c) => c.key === res.chart!.x);
  const sel = (k: string, label: string, list: Opt[] | undefined, all: string) => (
    <SearchSelect value={v[k] ?? ''} onChange={(x) => set(k, x)} ariaLabel={label} allLabel={all} minWidth={160}
      options={(list ?? []).map((o) => ({ value: o.id, label: `${o.code ? `${o.code} · ` : ''}${o.name}` }))} />
  );
  const check = (k: string, label: string, def0 = '') => (
    <label className="inline check"><input type="checkbox" checked={(v[k] ?? def0) === '1'} onChange={(e) => set(k, e.target.checked ? '1' : '0')} /> {label}</label>
  );

  return (
    <Shell title={`${def.id} · ${def.title}`} exportInfo={`${from} ← ${to}`}
      actions={<button className="btn" onClick={onBack}>كل التقارير</button>}>
      <nav className="breadcrumb" aria-label="مسار التنقّل">
        <Link href="/reports">مركز التقارير</Link>
        <span aria-hidden>‹</span>
        <Link href={`/reports?g=${encodeURIComponent(def.group)}`}>{def.group}</Link>
        <span aria-hidden>‹</span>
        <span aria-current="page">{def.title}</span>
      </nav>
      <p className="muted small" style={{ marginTop: 0 }}>{def.desc}</p>
      <div className="toolbar">
        <div className="seg" role="group" aria-label="الفترة">
          {[['اليوم', today, today], ['أمس', addDays(today, -1), addDays(today, -1)], ['7 أيام', addDays(today, -6), today], ['30 يومًا', addDays(today, -29), today]].map(([l, f, t]) => (
            <button key={l} className={`btn small ${from === f && to === t ? 'on' : ''}`} onClick={() => { setFrom(f); setTo(t); }}>{l}</button>
          ))}
        </div>
        <label className="inline">من <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
        <label className="inline">إلى <input type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
        {has('scope') && <ScopeFilters value={scope} onChange={setScope} />}
      </div>
      <div className="toolbar">
        {has('compare') && (
          <span className="inline">مقارنة مع:
            <input type="date" value={v.from2 ?? ''} onChange={(e) => set('from2', e.target.value)} aria-label="بداية فترة المقارنة" />
            <input type="date" value={v.to2 ?? ''} onChange={(e) => set('to2', e.target.value)} aria-label="نهاية فترة المقارنة" />
          </span>
        )}
        {has('groupBy') && def.groupBy && (
          <select value={v.groupBy ?? ''} onChange={(e) => set('groupBy', e.target.value)} aria-label="تجميع حسب">
            {def.groupBy.map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
          </select>
        )}
        {has('type') && (
          <select value={v.type ?? ''} onChange={(e) => set('type', e.target.value)} aria-label="طريقة البيع">
            <option value="">كل طرق البيع</option>
            {TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        )}
        {has('cashier') && sel('userId', 'الكاشير', opts?.users, 'كل الكاشيرية')}
        {has('device') && sel('deviceId', 'الجهاز', opts?.devices, 'كل الأجهزة')}
        {has('category') && sel('categoryId', 'الفئة', opts?.categories, 'كل الفئات')}
        {has('tender') && sel('tenderId', 'طريقة الدفع', opts?.tenders, 'كل طرق الدفع')}
        {has('supplier') && sel('supplierId', 'المورد', opts?.suppliers, 'كل الموردين')}
        {has('reason') && sel('reasonCode', 'السبب', reasons, 'كل الأسباب')}
        {has('voidKind') && (
          <select value={v.kind ?? ''} onChange={(e) => set('kind', e.target.value)} aria-label="النوع">
            <option value="">الإلغاءات والمرتجعات</option><option value="VOID">الإلغاءات فقط</option><option value="RETURN">المرتجعات فقط</option>
          </select>
        )}
        {has('zatcaStatus') && (
          <select value={v.zatcaStatus ?? ''} onChange={(e) => set('zatcaStatus', e.target.value)} aria-label="الحالة">
            <option value="">المرفوضة والفاشلة</option><option value="REJECTED">المرفوضة</option><option value="FAILED">فشل الإرسال</option>
            <option value="PENDING">بانتظار الإرسال</option><option value="WARNING">مقبولة بتحذير</option>
          </select>
        )}
        {has('product') && <input placeholder="اسم أو كود الصنف" value={v.product ?? ''} onChange={(e) => set('product', e.target.value)} />}
        {has('invoice') && <input placeholder="رقم الفاتورة" value={v.invoice ?? ''} onChange={(e) => set('invoice', e.target.value)} style={{ width: 120 }} />}
        {has('customer') && <input placeholder="اسم أو جوال العميل" value={v.customer ?? ''} onChange={(e) => set('customer', e.target.value)} />}
        {has('hours') && (
          <span className="inline">من الساعة
            <select value={v.hourFrom ?? ''} onChange={(e) => set('hourFrom', e.target.value)}><option value="">—</option>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{h}</option>)}</select>
            إلى
            <select value={v.hourTo ?? ''} onChange={(e) => set('hourTo', e.target.value)}><option value="">—</option>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{h}</option>)}</select>
          </span>
        )}
        {has('top') && (
          <select value={v.top ?? '10'} onChange={(e) => set('top', e.target.value)} aria-label="عدد الأصناف">
            {['10', '20', '50', '100'].map((n) => <option key={n} value={n}>أعلى {n}</option>)}
          </select>
        )}
        {has('dayStatus') && (
          <select value={v.dayStatus ?? ''} onChange={(e) => set('dayStatus', e.target.value)} aria-label="الحالة">
            <option value="">كل الأيام</option><option value="OPEN">مفتوحة</option><option value="CLOSED">مقفلة</option>
          </select>
        )}
        {has('shiftStatus') && (
          <select value={v.shiftStatus ?? ''} onChange={(e) => set('shiftStatus', e.target.value)} aria-label="الحالة">
            <option value="">كل الورديات</option><option value="OPEN">مفتوحة</option><option value="CLOSED">مغلقة</option>
          </select>
        )}
        {has('zatcaStatus') && (
          <select value={v.zatcaStatus ?? ''} onChange={(e) => set('zatcaStatus', e.target.value)} aria-label="حالة التبليغ">
            <option value="">كل الحالات</option><option value="PENDING">بانتظار الإرسال</option><option value="REPORTED">مقبولة</option>
            <option value="WARNING">مقبولة بتحذيرات</option><option value="REJECTED">مرفوضة</option><option value="FAILED">تعذّر الإرسال</option>
          </select>
        )}
        {has('showWarehouse') && check('showWarehouse', 'عرض كود المخزن')}
        {has('includeRefunds') && check('includeRefunds', 'يشمل المرتجع', '1')}
        {has('discountOnly') && check('discountOnly', 'فواتير الخصم فقط')}
        {has('refundsOnly') && check('refundsOnly', 'فواتير المرتجع فقط')}
        <button className="btn primary" onClick={run} disabled={loading}>{loading ? 'جارٍ التشغيل…' : 'تشغيل'}</button>
      </div>
      <ErrorBox error={error} />

      {res && (
        <>
          {res.note && <p className="muted small">{res.note}</p>}
          {res.kpis && (
            <section className="kpis">
              {res.kpis.map((k) => (
                <div key={k.label} className="kpi"><span className="kpi-label">{k.label}</span><strong className="kpi-value">{k.type === 'money' ? sar(k.value) : num(k.value)}</strong></div>
              ))}
            </section>
          )}
          {res.chart && chartCol && xCol && res.rows.length > 0 && (
            <div className="card mt">
              {xCol.type === 'hour'
                ? <ColumnChart points={res.rows.map((r) => ({ label: fmt(xCol, r[xCol.key]).slice(0, 2), tip: `${fmt(xCol, r[xCol.key])} · ${fmt(chartCol, r[chartCol.key])}`, value: Number(r[chartCol.key] ?? 0) }))} format={(n) => sar(n)} />
                : <RankBars rows={res.rows.map((r) => ({ key: String(r[xCol.key]), label: String(r[xCol.key] ?? '—'), value: Number(r[chartCol.key] ?? 0) }))} format={(n) => sar(n)} limit={12} />}
            </div>
          )}
          {(res.columns.length > 0 || !res.note) && (
            <div className="card mt report-table">
              <div className="muted small" style={{ marginBottom: 6 }}>
                {num(res.rows.length)} صفًا · {res.from} ← {res.to}{res.truncated && <span className="warn-text"> · النتائج كثيرة: يُعرض أول جزء فقط، ضيّق الفلاتر أو صدّر لفترات أقصر</span>}
              </div>
              <table>
                <thead>
                  <tr>
                    {res.columns.map((c) => (
                      <th key={c.key} className={`sortable ${numeric(c.type) ? 'num' : ''}`} onClick={() => setSort((s) => ({ key: c.key, desc: s?.key === c.key ? !s.desc : numeric(c.type) }))}>
                        {c.label}{sort?.key === c.key ? (sort.desc ? ' ▼' : ' ▲') : ''}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i}>
                      {res.columns.map((c) => (
                        <td key={c.key} className={`${numeric(c.type) ? 'num' : ''} ${c.type === 'money' && Number(r[c.key]) < 0 ? 'neg' : ''}`} dir={c.type === 'datetime' || c.type === 'date' ? 'ltr' : undefined}>
                          {fmt(c, r[c.key])}
                        </td>
                      ))}
                    </tr>
                  ))}
                  {!rows.length && <tr><td colSpan={res.columns.length || 1} className="muted">لا توجد بيانات لهذه الفلاتر</td></tr>}
                </tbody>
                {res.totals && Object.keys(res.totals).length > 0 && rows.length > 1 && (
                  <tfoot>
                    <tr>
                      {res.columns.map((c, i) => (
                        <td key={c.key} className={numeric(c.type) ? 'num' : ''}>
                          {i === 0 ? <strong>الإجمالي</strong> : res.totals![c.key] !== undefined ? <strong>{fmt(c, res.totals![c.key])}</strong> : ''}
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}
        </>
      )}
    </Shell>
  );
}
