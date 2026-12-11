'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ErrorBox } from '../Shell';
import { papi } from '../../lib/platform';

/**
 * موارد الخادم لفريق المنصة (ولو لم يكونوا فنيين): هل الخادم كافٍ؟ وماذا نزيد؟
 * التوصيات أولًا بلغة بسيطة، ثم القراءات الحالية، ثم رسوم الاستهلاك عبر الزمن مع حدّ الخطة.
 */
type Range = '1h' | '24h' | '7d' | '30d';
interface Point { at: string; cpu: number; cpuMax: number; memMb: number; reqP95Ms: number | null; reqCount: number; dbMs: number | null; loopP99Ms: number; dbConns: number | null; dbActive: number | null }
interface RouteRow { method: string; route: string; count: number; avgMs: number; p95Ms: number; maxMs: number; slow: number; err5xx: number }
interface DbStats {
  now: { total: number; active: number | null; idle: number | null; idleTx: number | null; longestMs: number | null } | null;
  max: number | null; pool: number; poolSource: 'url' | 'default'; peak: number | null; avg: number | null;
  cacheHit: number | null; cacheHitAvg: number | null; deadlocks: number; longestMs: number | null; idleTxBuckets: number; buckets: number;
}
interface Advice { key: string; level: 'ok' | 'info' | 'watch' | 'act'; resource: string; title: string; why: string; todo: string | null }
interface Report {
  range: Range;
  instance: string;
  limits: { cpuCores: number; cpuSource: string; memoryMb: number; memorySource: string; dbSizeMb: number | null; dbMaxConns: number | null };
  now: { at: string; cpu: number; memMb: number; reqP95Ms: number | null; dbMs: number | null; dbSizeMb: number | null; dbConns: number | null; zatcaPending: number; postBacklog: number } | null;
  points: Point[];
  advice: Advice[];
  db: DbStats;
  routes: RouteRow[];
  slowMs: number;
}

const RANGES: [Range, string][] = [['1h', 'آخر ساعة'], ['24h', 'آخر 24 ساعة'], ['7d', 'آخر 7 أيام'], ['30d', 'آخر 30 يومًا']];
const LEVEL: Record<Advice['level'], [string, string]> = {
  act: ['يحتاج إجراء', 'b-err'], watch: ['للمتابعة', 'b-warn'], ok: ['سليم', 'b-ok'], info: ['معلومة', 'b-info'],
};
const SOURCE: Record<string, string> = { cgroup: 'حد خطة الاستضافة', env: 'مضبوط يدويًا', host: 'عتاد الجهاز' };
const mb = (v: number) => (v >= 1024 ? `${(v / 1024).toFixed(1)} جيجا` : `${Math.round(v)} ميجا`);
const ms = (v: number | null) => (v == null ? '—' : v >= 1000 ? `${(v / 1000).toFixed(1)} ث` : `${Math.round(v)} م.ث`);
const cores = (c: number) => (c < 1 ? `${Math.round(c * 100)}% من نواة` : `${+c.toFixed(2)} نواة`);

export default function Resources() {
  const [range, setRange] = useState<Range>('24h');
  const [d, setD] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => papi<Report>(`/resources?range=${range}`).then((r) => { setD(r); setError(null); }).catch((e) => setError(e.message)), [range]);
  useEffect(() => {
    setD(null);
    load();
    const t = setInterval(load, range === '1h' ? 15_000 : 120_000);
    return () => clearInterval(t);
  }, [load, range]);

  const top = d?.advice[0];
  return (
    <div className="rs">
      <div className="toolbar">
        <div className="seg" role="group" aria-label="الفترة">
          {RANGES.map(([k, l]) => <button key={k} className={`btn small ${range === k ? 'on' : ''}`} onClick={() => setRange(k)}>{l}</button>)}
        </div>
        {d && <span className="faint small">النسخة {d.instance} · تتحدّث تلقائيًا</span>}
      </div>
      <ErrorBox error={error} />
      {!d && !error && <div className="empty">جارٍ التحميل…</div>}
      {d && (
        <>
          <section className={`card rs-verdict rs-${top?.level ?? 'ok'}`}>
            <h3>{top?.level === 'act' ? 'الخادم يحتاج ترقية' : top?.level === 'watch' ? 'الخادم كافٍ الآن، مع ما يُتابَع' : 'موارد الخادم كافية'}</h3>
            <ul className="rs-advice">
              {d.advice.map((a) => (
                <li key={a.key}>
                  <span className={`badge ${LEVEL[a.level][1]}`}>{LEVEL[a.level][0]}</span>
                  <div>
                    <strong>{a.title}</strong>
                    <p className="small">{a.why}</p>
                    {a.todo && <p className="small rs-todo">{a.todo}</p>}
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <div className="kpis rs-kpis">
            <Kpi label="المعالج (CPU) الآن" value={d.now ? `${Math.round(d.now.cpu)}%` : '—'} hint={`المتاح: ${cores(d.limits.cpuCores)} (${SOURCE[d.limits.cpuSource]})`} pct={d.now?.cpu} />
            <Kpi label="الذاكرة (RAM) الآن" value={d.now ? mb(d.now.memMb) : '—'} hint={`من ${mb(d.limits.memoryMb)} (${SOURCE[d.limits.memorySource]})`} pct={d.now ? (d.now.memMb / d.limits.memoryMb) * 100 : undefined} />
            <Kpi label="زمن الاستجابة (أبطأ 5%)" value={ms(d.now?.reqP95Ms ?? null)} hint="المريح أقل من ثانية" />
            <Kpi label="قاعدة البيانات" value={d.now?.dbSizeMb != null ? mb(d.now.dbSizeMb) : '—'}
              hint={`${d.limits.dbSizeMb ? `من ${mb(d.limits.dbSizeMb)} · ` : ''}استجابة ${ms(d.now?.dbMs ?? null)}${d.now?.dbConns != null && d.limits.dbMaxConns ? ` · اتصالات ${d.now.dbConns}/${d.limits.dbMaxConns}` : ''}`}
              pct={d.now?.dbSizeMb != null && d.limits.dbSizeMb ? (d.now.dbSizeMb / d.limits.dbSizeMb) * 100 : undefined} />
            <Kpi label="اتصالات قاعدة البيانات" value={d.db.now ? `${d.db.now.total}` : '—'}
              hint={d.db.max ? `من ${d.db.max} مسموحًا · الأعلى ${d.db.peak ?? '—'}` : `الأعلى ${d.db.peak ?? '—'}`}
              pct={d.db.now && d.db.max ? (d.db.now.total / d.db.max) * 100 : undefined} />
            <Kpi label="أعمال في الانتظار" value={d.now ? `${d.now.zatcaPending + d.now.postBacklog}` : '—'} hint={d.now ? `${d.now.zatcaPending} للهيئة · ${d.now.postBacklog} طلبًا` : ''} />
          </div>

          {d.points.length < 2 ? (
            <div className="card empty">لا قراءات كافية لهذه الفترة بعد — تُجمع قراءة كل 15 ثانية، وملخّص كل 5 دقائق.</div>
          ) : (
            <div className="rs-charts">
              <Chart title="المعالج (CPU)" unit="%" points={d.points} value={(p) => p.cpu} peak={range === '1h' ? undefined : (p) => p.cpuMax}
                limit={100} limitLabel="كامل المتاح" fmt={(v) => `${Math.round(v)}%`} />
              <Chart title="الذاكرة (RAM)" unit="ميجا" points={d.points} value={(p) => p.memMb}
                limit={d.limits.memoryMb} limitLabel={`حد الخطة ${mb(d.limits.memoryMb)}`} fmt={mb} />
              <Chart title="زمن الاستجابة — أبطأ 5% من الطلبات" unit="م.ث" points={d.points} value={(p) => p.reqP95Ms} fmt={ms} />
              <Chart title="استجابة قاعدة البيانات" unit="م.ث" points={d.points} value={(p) => p.dbMs} fmt={ms} />
              <Chart title="الاتصالات بقاعدة البيانات" unit="اتصال" points={d.points} value={(p) => p.dbConns}
                limit={d.db.max ?? undefined} limitLabel={d.db.max ? `الحد ${d.db.max}` : undefined} fmt={(v) => `${Math.round(v)}`} />
            </div>
          )}
          <DbCard db={d.db} />
          <Slowest routes={d.routes} slowMs={d.slowMs} />
          <details className="mt">
            <summary className="small">كيف تُحسب القراءات والتوصيات؟</summary>
            <ul className="small muted">
              <li>المعالج نسبة من المتاح لخطة الاستضافة (لا من عتاد الجهاز المضيف): 100% يعني أن الخطة مستنفدة. الذاكرة ما تستهلكه الحاوية من حدّ خطتها.</li>
              <li>قراءة كل 15 ثانية تُعرض لآخر ساعة، وملخّص كل 5 دقائق يُحفظ 35 يومًا (المتوسط وأعلى قراءة).</li>
              <li>التوصيات تعتمد على أوقات الذروة خلال آخر 24 ساعة (أعلى 5%) لا على لحظة واحدة، فلا تُضلّلها قفزة عابرة.</li>
              <li>إن لم تقرأ المنصة حدود الخطة تلقائيًا، اضبطها في متغيرات البيئة: SERVER_CPU_CORES وSERVER_MEMORY_MB وDB_SIZE_LIMIT_MB.</li>
            </ul>
          </details>
        </>
      )}
    </div>
  );
}

/** إحصاءات الاتصالات بقاعدة البيانات: من يعمل ومن ينتظر، وصحة الكاش والأقفال */
function DbCard({ db }: { db: DbStats }) {
  const n = db.now;
  const cell = (label: string, value: string, hint?: string, bad = false) => (
    <div className="rs-stat"><div className="faint small">{label}</div><div className={`rs-stat-v ${bad ? 'rs-bad' : ''}`}>{value}</div>{hint && <div className="faint small">{hint}</div>}</div>
  );
  return (
    <section className="card rs-db">
      <h3>اتصالات قاعدة البيانات</h3>
      <div className="rs-stats">
        {cell('الآن (الكل)', n ? `${n.total}` : '—', db.max ? `من ${db.max}` : undefined)}
        {cell('نشطة (تنفّذ استعلامًا)', n?.active != null ? `${n.active}` : '—')}
        {cell('خاملة (جاهزة)', n?.idle != null ? `${n.idle}` : '—')}
        {cell('معلّقة داخل معاملة', n?.idleTx != null ? `${n.idleTx}` : '—', 'يُفضّل صفر', (n?.idleTx ?? 0) > 0)}
        {cell('الأعلى في الفترة', db.peak != null ? `${db.peak}` : '—', db.avg != null ? `المتوسط ${db.avg}` : undefined)}
        {cell('أطول استعلام', ms(db.longestMs), 'خلال الفترة', (db.longestMs ?? 0) >= 30_000)}
        {cell('نسبة الكاش', db.cacheHit != null ? `${db.cacheHit}%` : '—', 'الطبيعي فوق 99%', db.cacheHit != null && db.cacheHit < 95)}
        {cell('تعارض أقفال', `${db.deadlocks}`, 'يُفضّل صفر', db.deadlocks > 0)}
        {cell('تجمّع التطبيق', `${db.pool}`, db.poolSource === 'url' ? 'من إعداد الرابط' : 'الافتراضي (حسب الأنوية)')}
      </div>
    </section>
  );
}

/** أبطأ الشاشات (المسارات): مرتّبة بعدد الطلبات البطيئة ثم بإجمالي الزمن */
function Slowest({ routes, slowMs }: { routes: RouteRow[]; slowMs: number }) {
  const [open, setOpen] = useState(true);
  return (
    <section className="card rs-slow">
      <button className="rs-slow-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <strong>أبطأ الشاشات</strong>
        <span className="faint small">بطيء = أكثر من {slowMs} مللي ثانية</span>
        <span className="rs-caret">{open ? '▾' : '◂'}</span>
      </button>
      {open && (routes.length === 0 ? <div className="empty">لا طلبات مسجّلة لهذه الفترة بعد — تُحفظ الإحصاءات كل 5 دقائق.</div> : (
        <div className="table-scroll">
          <table>
            <thead><tr><th>العنوان</th><th>الطلبات</th><th>المتوسط</th><th>الأبطأ (95%)</th><th>الأقصى</th><th>بطيء</th><th>أخطاء</th></tr></thead>
            <tbody>
              {routes.map((r) => (
                <tr key={`${r.method} ${r.route}`}>
                  <td dir="ltr" className="rs-route"><span className="faint">{r.method}</span> {r.route}</td>
                  <td>{r.count.toLocaleString('en')}</td>
                  <td>{ms(r.avgMs)}</td>
                  <td>{ms(r.p95Ms)}</td>
                  <td>{ms(r.maxMs)}</td>
                  <td>{r.slow > 0 ? <span className="badge b-warn">{r.slow}</span> : <span className="faint">0</span>}</td>
                  <td>{r.err5xx > 0 ? <span className="badge b-err">{r.err5xx}</span> : <span className="faint">0</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </section>
  );
}

function Kpi({ label, value, hint, pct }: { label: string; value: string; hint: string; pct?: number }) {
  const lvl = pct == null ? '' : pct >= 90 ? 'err' : pct >= 75 ? 'warn' : 'ok';
  return (
    <div className="kpi">
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      {pct != null && <div className={`rs-meter rs-${lvl}`} role="meter" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${Math.min(100, pct)}%` }} /></div>}
      <div className="faint small">{hint}</div>
    </div>
  );
}

const W = 640;
const H = 230;
const PAD = { l: 8, r: 64, t: 14, b: 28 };

function Chart({ title, points, value, peak, limit, limitLabel, fmt }: {
  title: string; unit: string; points: Point[]; value: (p: Point) => number | null; peak?: (p: Point) => number | null;
  limit?: number; limitLabel?: string; fmt: (v: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const geo = useMemo(() => {
    const t0 = +new Date(points[0].at);
    const t1 = +new Date(points[points.length - 1].at);
    const vals = points.flatMap((p) => [value(p), peak?.(p) ?? null]).filter((v): v is number => v != null);
    const top = Math.max(1, ...vals, limit && Math.max(...vals) > limit * 0.5 ? limit : 0) * 1.1;
    const x = (t: number) => PAD.l + ((t - t0) / Math.max(1, t1 - t0)) * (W - PAD.l - PAD.r);
    const y = (v: number) => H - PAD.b - (v / top) * (H - PAD.t - PAD.b);
    // فجوة أكبر من 4 أضعاف الفاصل المعتاد = الخادم كان متوقفًا: نقطع الخط ولا نصل بين الطرفين
    const dts = points.slice(1).map((p, i) => +new Date(p.at) - +new Date(points[i].at)).sort((a, b) => a - b);
    const gap = Math.max(60_000, (dts[Math.floor(dts.length / 2)] ?? 0) * 4);
    const path = (get: (p: Point) => number | null) => {
      let d = '';
      let pen = false;
      let prev = 0;
      for (const p of points) {
        const v = get(p);
        const t = +new Date(p.at);
        if (pen && t - prev > gap) pen = false;
        prev = t;
        if (v == null) { pen = false; continue; }
        d += `${pen ? 'L' : 'M'}${x(+new Date(p.at)).toFixed(1)},${y(v).toFixed(1)}`;
        pen = true;
      }
      return d;
    };
    const ticks = [0, top / 2, top].map((v) => ({ v, y: y(v) }));
    const span = t1 - t0;
    const label = (t: number) => new Date(t).toLocaleString('ar-SA-u-nu-latn', span > 2 * 86400_000 ? { day: 'numeric', month: 'short' } : { hour: 'numeric', minute: '2-digit' });
    return { x, y, line: path(value), peakLine: peak ? path(peak) : '', ticks, top, t0, t1, label };
  }, [points, value, peak, limit]);

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = svg.current!.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    let best = 0;
    let dist = Infinity;
    points.forEach((p, i) => {
      const dd = Math.abs(geo.x(+new Date(p.at)) - px);
      if (dd < dist) { dist = dd; best = i; }
    });
    setHover(best);
  };
  const hp = hover != null ? points[hover] : null;
  const hv = hp ? value(hp) : null;

  return (
    <figure className="card rs-chart">
      <figcaption>
        <strong>{title}</strong>
        <span className="faint small">{hp ? `${new Date(hp.at).toLocaleString('ar-SA-u-nu-latn', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} — ${hv == null ? '—' : fmt(hv)}${peak && hp ? ` (أعلى ${fmt(peak(hp) ?? 0)})` : ''}` : 'مرّر المؤشر على الرسم'}</span>
      </figcaption>
      <svg ref={svg} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        {geo.ticks.map((t) => (
          <g key={t.v}>
            <line x1={PAD.l} x2={W - PAD.r} y1={t.y} y2={t.y} className="rs-grid" />
            <text x={W - PAD.r + 6} y={t.y + 4} className="rs-tick">{fmt(t.v)}</text>
          </g>
        ))}
        {limit != null && limit < geo.top && (
          <g>
            <line x1={PAD.l} x2={W - PAD.r} y1={geo.y(limit)} y2={geo.y(limit)} className="rs-limit" />
            <text x={PAD.l + 4} y={geo.y(limit) - 4} className="rs-tick">{limitLabel}</text>
          </g>
        )}
        {geo.peakLine && <path d={geo.peakLine} className="rs-peak" />}
        <path d={geo.line} className="rs-line" />
        {hp && hv != null && (
          <g>
            <line x1={geo.x(+new Date(hp.at))} x2={geo.x(+new Date(hp.at))} y1={PAD.t} y2={H - PAD.b} className="rs-cross" />
            <circle cx={geo.x(+new Date(hp.at))} cy={geo.y(hv)} r={4} className="rs-dot" />
          </g>
        )}
        <text x={PAD.l} y={H - 6} className="rs-tick">{geo.label(geo.t0)}</text>
        <text x={W - PAD.r} y={H - 6} className="rs-tick" textAnchor="end">{geo.label(geo.t1)}</text>
      </svg>
    </figure>
  );
}
