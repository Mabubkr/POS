'use client';

import { useEffect, useState } from 'react';
import Shell, { ErrorBox } from '../../components/Shell';
import ScopeFilters, { Scope, emptyScope, scopeQuery } from '../../components/ScopeFilters';
import { ColumnChart, RankBars } from '../../components/charts';
import { api, businessToday, getSession } from '../../lib/api';

interface M { orders: number; cars: number; delivered: number; avgTake: number; avgHandover: number; avgTotal: number; p90Total: number; over5min: number }
interface Resp {
  from: string; to: string; totals: M;
  byBranch: (M & { branchId: string; name: string; code: string | null })[];
  byHour: (M & { hour: number })[];
  byType: (M & { type: string })[];
}

const TYPES: Record<string, string> = { DRIVE_THRU: 'درايف ثرو', TAKEAWAY: 'سفري', DINE_IN: 'محلي', DELIVERY: 'توصيل' };
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
/** ثوانٍ ← «2:05» دقائق وثوانٍ */
const mmss = (s: number) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : '—');
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');

export default function ServiceTimePage() {
  const today = businessToday(getSession()?.company.dayCutoffMinutes);
  const [from, setFrom] = useState(addDays(today, -6));
  const [to, setTo] = useState(today);
  const [scope, setScope] = useState<Scope>(emptyScope);
  const [type, setType] = useState('DRIVE_THRU');
  const [data, setData] = useState<Resp | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setLoading(true);
    setError(null);
    api<Resp>(`/admin/reports/service-time?${new URLSearchParams({ from, to, ...scopeQuery(scope), ...(type ? { type } : {}) })}`)
      .then(setData).catch((e) => setError(e.message)).finally(() => setLoading(false));
  }, [from, to, scope, type]);

  const t = data?.totals;
  return (
    <Shell title="وقت الخدمة" exportInfo={`${from} ← ${to}${type ? ` · ${TYPES[type]}` : ''}`}>
      <div className="toolbar">
        <div className="seg" role="group" aria-label="الفترة">
          {[['اليوم', today, today], ['أمس', addDays(today, -1), addDays(today, -1)], ['7 أيام', addDays(today, -6), today], ['30 يومًا', addDays(today, -29), today]].map(([l, f, tt]) => (
            <button key={l} className={`btn small ${from === f && to === tt ? 'on' : ''}`} onClick={() => { setFrom(f); setTo(tt); }}>{l}</button>
          ))}
        </div>
        <label className="inline">من <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
        <label className="inline">إلى <input type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
        <select value={type} onChange={(e) => setType(e.target.value)} aria-label="نوع الطلب">
          <option value="">كل أنواع الطلب</option>
          {Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <ScopeFilters value={scope} onChange={setScope} />
        {loading && <span className="muted small">جارٍ التحميل…</span>}
      </div>
      <ErrorBox error={error} />
      <p className="muted small" style={{ marginTop: 0 }}>
        أخذ الطلب: من أول صنف حتى الدفع. التسليم: من الدفع حتى ضغط «تم التسليم» في الكاشير. الإجمالي: من أول صنف حتى التسليم.
        المتوسطات بالدقائق والثواني، وتُستبعد أوقات تزيد على ساعة (طلب نُسي مفتوحًا).
      </p>

      {t && (
        <section className="kpis">
          <div className="kpi"><span className="kpi-label">متوسط الخدمة الإجمالي</span><strong className="kpi-value">{mmss(t.avgTotal)}</strong><span className="muted small">90% خلال {mmss(t.p90Total)}</span></div>
          <div className="kpi"><span className="kpi-label">أخذ الطلب</span><strong className="kpi-value">{mmss(t.avgTake)}</strong></div>
          <div className="kpi"><span className="kpi-label">التحضير والتسليم</span><strong className="kpi-value">{mmss(t.avgHandover)}</strong></div>
          <div className="kpi"><span className="kpi-label">الطلبات / السيارات</span><strong className="kpi-value">{t.orders.toLocaleString('en-US')}</strong><span className="muted small">{t.cars.toLocaleString('en-US')} سيارة · سُلّم {pct(t.delivered, t.orders)}</span></div>
          <div className={`kpi ${t.over5min ? 'warn' : ''}`}><span className="kpi-label">تجاوزت 5 دقائق</span><strong className="kpi-value">{t.over5min.toLocaleString('en-US')}</strong><span className="muted small">{pct(t.over5min, t.delivered)} من المسلّمة</span></div>
        </section>
      )}

      {data && (
        <section className="grid-2 mt">
          <div className="card">
            <h2>متوسط الخدمة حسب الساعة</h2>
            <ColumnChart points={data.byHour.map((h) => ({ label: `${h.hour}`, tip: `${h.hour}:00 – ${h.hour + 1}:00 · ${h.orders} طلب`, value: h.avgTotal }))}
              format={mmss} axisFormat={mmss} />
          </div>
          <div className="card">
            <h2>الفروع الأبطأ</h2>
            <RankBars rows={data.byBranch.filter((b) => b.delivered).map((b) => ({ key: b.branchId, label: b.name, value: b.avgTotal, sub: `${b.delivered} طلب` }))}
              format={mmss} showShare={false} />
          </div>
        </section>
      )}

      {data && (
        <div className="card mt">
          <h2>حسب الفرع</h2>
          <table>
            <thead><tr><th>الفرع</th><th>الطلبات</th><th>السيارات</th><th>أخذ الطلب</th><th>التسليم</th><th>الإجمالي</th><th>90% خلال</th><th>فوق 5 د</th></tr></thead>
            <tbody>
              {data.byBranch.map((b) => (
                <tr key={b.branchId}>
                  <td>{b.code ? <span className="muted small" dir="ltr">{b.code} · </span> : null}{b.name}</td>
                  <td>{b.orders.toLocaleString('en-US')}</td><td>{b.cars.toLocaleString('en-US')}</td>
                  <td>{mmss(b.avgTake)}</td><td>{mmss(b.avgHandover)}</td><td><strong>{mmss(b.avgTotal)}</strong></td>
                  <td>{mmss(b.p90Total)}</td><td>{b.over5min ? `${b.over5min} (${pct(b.over5min, b.delivered)})` : '—'}</td>
                </tr>
              ))}
              {!data.byBranch.length && <tr><td colSpan={8} className="muted">لا توجد طلبات بأوقات خدمة في هذه الفترة</td></tr>}
            </tbody>
          </table>
          {!type && data.byType.length > 1 && (
            <>
              <h2 className="mt">حسب نوع الطلب</h2>
              <table>
                <thead><tr><th>النوع</th><th>الطلبات</th><th>أخذ الطلب</th><th>التسليم</th><th>الإجمالي</th></tr></thead>
                <tbody>
                  {data.byType.map((x) => (
                    <tr key={x.type}><td>{TYPES[x.type] ?? x.type}</td><td>{x.orders.toLocaleString('en-US')}</td><td>{mmss(x.avgTake)}</td><td>{mmss(x.avgHandover)}</td><td>{mmss(x.avgTotal)}</td></tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      )}
    </Shell>
  );
}
