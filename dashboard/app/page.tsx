'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import Shell, { ErrorBox } from '../components/Shell';
import SetupGuide from '../components/SetupGuide';
import Digest from '../components/Digest';
import {
  ColumnChart, Delta, KpiTile, RankBars, Segment, StackBar, TrendChart, TrendPoint,
} from '../components/charts';
import { api, Branch, Region, businessToday, getSession, regionTree, sar } from '../lib/api';

interface Report {
  dayStart?: string;
  from: string;
  to: string;
  totals: {
    orders: number; total: number; subtotal: number; vat: number; discount: number;
    averageTicket: number; voidedOrders: number; voidedTotal: number; refundOrders?: number; refundTotal?: number;
  };
  daily: { day: string; orders: number; total: number }[];
  hourly: { hour: number; orders: number; total: number }[];
  byBranch: { id: string; name: string; orders: number; total: number }[];
  byRegion: { id: string | null; name: string; orders: number; total: number }[];
  byOwnership: { ownership: 'OWNED' | 'FRANCHISE'; orders: number; total: number }[];
  byUser: { id: string; name: string; orders: number; total: number }[];
  byMethod: { method: string; total: number }[];
  byTender?: { tenderId: string | null; code: string; name: string; kind: string; count: number; total: number }[];
  topProducts: { id: string; name: string; quantity: number; netSales: number }[];
  byCategory?: { id: string; name: string; quantity: number; netSales: number }[];
  profit?: { netSales: number; cogs: number; recipeCoverage: number };
  completeness: {
    devices: { name: string; branch: string; pendingCount: number; oldestPendingAt: string | null; lastSyncAt: string | null }[];
    lateOrders: number;
    lateTotal: number;
  };
  byChannel: { type: string; providerId: string | null; provider: string | null; orders: number; total: number; commission: number }[];
}

const TYPES: Record<string, string> = { DRIVE_THRU: 'درايف ثرو', DINE_IN: 'محلي', TAKEAWAY: 'سفري', DELIVERY: 'توصيل خاص' };
const METHODS: Record<string, string> = { CASH: 'نقدًا', CARD: 'بطاقة', ONLINE: 'أونلاين', OTHER: 'أخرى' };
/** طرق الدفع بأكوادها (مدى، فيزا…)، أو بالتصنيف في الاستجابات القديمة */
const tenders = (r: Report) => r.byTender
  ?? r.byMethod.map((m) => ({ tenderId: null, code: m.method, name: METHODS[m.method] ?? m.method, kind: m.method, count: 0, total: m.total }));
const SERIES = Array.from({ length: 8 }, (_, i) => `var(--series-${i + 1})`);

// ── التواريخ (بتوقيت الرياض، كنصوص YYYY-MM-DD)
// «اليوم» = يوم العمل الحالي (بعد منتصف الليل وقبل بداية اليوم يبقى اليوم السابق)
const riyadhToday = () => businessToday(getSession()?.company.dayCutoffMinutes);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000);
const dayList = (a: string, b: string) => Array.from({ length: Math.max(0, daysBetween(a, b)) + 1 }, (_, i) => addDays(a, i));
const shortDate = (d: string) => `${Number(d.slice(8, 10))}/${Number(d.slice(5, 7))}`;
const weekday = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('ar-SA-u-ca-gregory-nu-latn', { weekday: 'long', timeZone: 'UTC' });
const longDate = (d: string) => `${weekday(d)} ${shortDate(d)}`;
const monthStart = (d: string) => `${d.slice(0, 8)}01`;
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const num = (n: number) => n.toLocaleString('en-US');

type Tab = 'overview' | 'sales' | 'products' | 'channels' | 'profit';
const TABS: { key: Tab; label: string }[] = [
  { key: 'overview', label: 'نظرة عامة' },
  { key: 'sales', label: 'المبيعات' },
  { key: 'products', label: 'الأصناف' },
  { key: 'channels', label: 'القنوات والدفع' },
  { key: 'profit', label: 'الربحية' },
];

function presets() {
  const t = riyadhToday();
  const lmEnd = addDays(monthStart(t), -1);
  return [
    { key: 'today', label: 'اليوم', from: t, to: t },
    { key: 'yesterday', label: 'أمس', from: addDays(t, -1), to: addDays(t, -1) },
    { key: '7', label: '7 أيام', from: addDays(t, -6), to: t },
    { key: '30', label: '30 يومًا', from: addDays(t, -29), to: t },
    { key: 'month', label: 'هذا الشهر', from: monthStart(t), to: t },
    { key: 'lastMonth', label: 'الشهر الماضي', from: monthStart(lmEnd), to: lmEnd },
  ];
}

export default function DashboardPage() {
  const [from, setFrom] = useState(riyadhToday());
  const [to, setTo] = useState(riyadhToday());
  const [branchId, setBranchId] = useState('');
  const [branches, setBranches] = useState<Branch[]>([]);
  const [regions, setRegions] = useState<Region[]>([]);
  const [regionId, setRegionId] = useState('');
  const [ownership, setOwnership] = useState('');
  const [franchiseeId, setFranchiseeId] = useState('');
  const [cur, setCur] = useState<Report | null>(null);
  const [prev, setPrev] = useState<Report | null>(null);
  const [tab, setTab] = useState<Tab>('overview');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // الفترة السابقة بنفس الطول مباشرةً قبل الفترة المختارة
  const len = daysBetween(from, to) + 1;
  const prevTo = addDays(from, -1);
  const prevFrom = addDays(prevTo, -(len - 1));

  useEffect(() => {
    api<Branch[]>('/admin/branches').then(setBranches).catch(() => undefined);
    api<Region[]>('/admin/regions').then(setRegions).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (len < 1) return;
    const q = (f: string, t: string) => new URLSearchParams({
      from: f, to: t, ...(branchId ? { branchId } : {}), ...(regionId ? { regionId } : {}),
      ...(ownership ? { ownership } : {}), ...(franchiseeId ? { franchiseeId } : {}),
    });
    setError(null);
    setLoading(true);
    Promise.all([
      api<Report>(`/admin/reports/sales?${q(from, to)}`),
      api<Report>(`/admin/reports/sales?${q(prevFrom, prevTo)}`),
    ])
      .then(([c, p]) => { setCur(c); setPrev(p); })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [from, to, branchId, regionId, ownership, franchiseeId, len, prevFrom, prevTo]);

  const ps = presets();
  const active = ps.find((p) => p.from === from && p.to === to)?.key;
  // الفلاتر المتاحة تظهر فقط عند وجود مناطق أو فروع امتياز
  const tree = useMemo(() => regionTree(regions), [regions]);
  const franchiseOpts = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of branches) if (b.franchisee) m.set(b.franchisee.id, b.franchisee.name);
    return [...m.entries()];
  }, [branches]);
  const regionIds = useMemo(() => {
    if (!regionId) return null;
    const ids = new Set([regionId]);
    for (let grew = true; grew;) {
      grew = false;
      for (const r of regions) if (r.parentId && ids.has(r.parentId) && !ids.has(r.id)) { ids.add(r.id); grew = true; }
    }
    return ids;
  }, [regionId, regions]);
  const branchOpts = branches.filter((b) => (!regionIds || (b.regionId && regionIds.has(b.regionId)))
    && (!ownership || b.ownership === ownership) && (!franchiseeId || b.franchiseeId === franchiseeId));
  const scopeName = [
    regionId && regions.find((r) => r.id === regionId)?.name,
    ownership && (ownership === 'OWNED' ? 'الفروع المملوكة' : 'فروع الامتياز'),
    franchiseeId && franchiseOpts.find(([id]) => id === franchiseeId)?.[1],
  ].filter(Boolean).join(' · ');
  const branchName = branchId ? branches.find((b) => b.id === branchId)?.name ?? '' : scopeName || 'كل الفروع';
  const rangeText = from === to ? from : `${from} ← ${to}`;
  const prevText = prevFrom === prevTo ? prevFrom : `${prevFrom} ← ${prevTo}`;

  // ── السلسلة الزمنية: بالساعة ليوم واحد، باليوم لأكثر
  const trend: TrendPoint[] = useMemo(() => {
    if (!cur || !prev) return [];
    if (len === 1) {
      const hc = new Map(cur.hourly.map((h) => [h.hour, h.total]));
      const hp = new Map(prev.hourly.map((h) => [h.hour, h.total]));
      const hours = [...cur.hourly, ...prev.hourly].map((h) => h.hour);
      const lo = hours.length ? Math.min(...hours) : 8;
      const hi = hours.length ? Math.max(...hours) : 23;
      return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).map((h) => ({
        label: `${h}`, tip: `${h}:00 – ${h + 1}:00`, value: hc.get(h) ?? 0, prev: hp.get(h) ?? 0, prevTip: 'نفس الساعة أمس',
      }));
    }
    const dc = new Map(cur.daily.map((d) => [d.day, d.total]));
    const dp = new Map(prev.daily.map((d) => [d.day, d.total]));
    const pd = dayList(prevFrom, prevTo);
    return dayList(from, to).map((d, i) => ({
      label: shortDate(d), tip: longDate(d), value: dc.get(d) ?? 0,
      prev: dp.get(pd[i]) ?? 0, prevTip: pd[i] ? longDate(pd[i]) : undefined,
    }));
  }, [cur, prev, len, from, to, prevFrom, prevTo]);

  const spark = useMemo(() => {
    if (!cur) return { total: [], orders: [], avg: [] };
    const m = new Map(cur.daily.map((d) => [d.day, d]));
    const days = dayList(from, to).map((d) => m.get(d) ?? { day: d, orders: 0, total: 0 });
    return { total: days.map((d) => d.total), orders: days.map((d) => d.orders), avg: days.map((d) => (d.orders ? d.total / d.orders : 0)) };
  }, [cur, from, to]);

  // ── ألوان القنوات ثابتة لكل قناة (لا تتغير مع الفلاتر)
  const channelColor = useMemo(() => {
    const ids = Array.from(new Set([...(cur?.byChannel ?? []), ...(prev?.byChannel ?? [])]
      .filter((c) => c.providerId).map((c) => `${c.provider}|${c.providerId}`))).sort();
    const map = new Map<string, string>([['DRIVE_THRU', SERIES[0]], ['TAKEAWAY', SERIES[1]], ['DINE_IN', SERIES[2]], ['DELIVERY', SERIES[3]]]);
    ids.forEach((k, i) => map.set(k.split('|')[1], i + 4 < 8 ? SERIES[i + 4] : 'var(--series-prev)'));
    return (c: { type: string; providerId: string | null }) => map.get(c.providerId ?? c.type) ?? 'var(--series-prev)';
  }, [cur, prev]);

  const channels: Segment[] = (cur?.byChannel ?? [])
    .map((c) => ({ key: c.providerId ?? c.type, label: c.provider ?? TYPES[c.type] ?? c.type, value: c.total, color: channelColor(c), sub: ` · ${c.orders} طلب` }))
    .sort((a, b) => b.value - a.value);

  return (
    <Shell title="لوحة القيادة" exportInfo={`الفترة ${rangeText} · ${branchName}`}>
      <SetupGuide />
      <Digest compact />
      <div className="toolbar">
        <div className="seg" role="group" aria-label="الفترة">
          {ps.map((p) => (
            <button key={p.key} className={`btn small ${active === p.key ? 'on' : ''}`} onClick={() => { setFrom(p.from); setTo(p.to); }}>{p.label}</button>
          ))}
        </div>
        <label className="inline">من <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
        <label className="inline">إلى <input type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
        {regions.length > 0 && (
          <select value={regionId} onChange={(e) => { setRegionId(e.target.value); setBranchId(''); }} aria-label="المنطقة">
            <option value="">كل المناطق</option>
            {tree.map((r) => <option key={r.id} value={r.id}>{'\u00a0\u00a0'.repeat(r.depth)}{r.name}</option>)}
          </select>
        )}
        {franchiseOpts.length > 0 && (
          <select value={franchiseeId ? `F:${franchiseeId}` : ownership} aria-label="الملكية"
            onChange={(e) => {
              const v = e.target.value;
              setBranchId('');
              if (v.startsWith('F:')) { setOwnership('FRANCHISE'); setFranchiseeId(v.slice(2)); } else { setOwnership(v); setFranchiseeId(''); }
            }}>
            <option value="">المملوكة والامتياز</option>
            <option value="OWNED">المملوكة فقط</option>
            <option value="FRANCHISE">الامتياز فقط</option>
            {franchiseOpts.map(([id, name]) => <option key={id} value={`F:${id}`}>امتياز: {name}</option>)}
          </select>
        )}
        <select value={branchId} onChange={(e) => setBranchId(e.target.value)} aria-label="الفرع">
          <option value="">{scopeName ? `كل فروع النطاق (${branchOpts.length})` : 'كل الفروع'}</option>
          {branchOpts.map((b) => <option key={b.id} value={b.id}>{b.code ? `${b.code} · ` : ''}{b.name}</option>)}
        </select>
        <span className="compare-note">مقارنة بـ {prevText}{cur?.dayStart && cur.dayStart !== '12:00 ص' ? ` · يوم العمل يبدأ ${cur.dayStart}` : ''}{loading ? ' · جارٍ التحميل…' : ''}</span>
      </div>
      <ErrorBox error={error} />

      {cur && (cur.completeness.devices.length > 0 || cur.completeness.lateOrders > 0) && (
        <div className="warn-box">
          {cur.completeness.devices.length > 0 && (
            <div>
              <strong>⚠ الأرقام قد لا تكون نهائية:</strong>{' '}
              {cur.completeness.devices.map((d) => d.pendingCount
                ? `${d.name} (${d.branch}) لديه ${d.pendingCount} طلب لم يُرسل`
                : `${d.name} (${d.branch}) لم يتزامن منذ ${d.lastSyncAt ? new Date(d.lastSyncAt).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }) : 'البداية'}`).join(' · ')}
            </div>
          )}
          {cur.completeness.lateOrders > 0 && (
            <div>
              تتضمن الفترة {cur.completeness.lateOrders} طلبًا وصل بعد إقفال شهره ({sar(cur.completeness.lateTotal)}) — <Link href="/periods">راجعها في صفحة إقفال الأشهر</Link>.
            </div>
          )}
        </div>
      )}

      {cur && prev && (
        <>
          <section className="kpis">
            <KpiTile label="صافي المبيعات (شامل الضريبة)" value={sar(cur.totals.total)} cur={cur.totals.total} prev={prev.totals.total} spark={spark.total} />
            <KpiTile label="عدد الطلبات" value={num(cur.totals.orders)} cur={cur.totals.orders} prev={prev.totals.orders} spark={spark.orders} />
            <KpiTile label="متوسط الفاتورة" value={sar(cur.totals.averageTicket)} cur={cur.totals.averageTicket} prev={prev.totals.averageTicket} spark={spark.avg} />
            {cur.profit && cur.profit.cogs > 0 && cur.profit.recipeCoverage >= 0.8 ? (
              <KpiTile label="مجمل الربح" value={sar(cur.profit.netSales - cur.profit.cogs)}
                unit={cur.profit.netSales ? `هامش ${pct((cur.profit.netSales - cur.profit.cogs) / cur.profit.netSales)}` : undefined}
                cur={cur.profit.netSales - cur.profit.cogs} prev={(prev.profit?.netSales ?? 0) - (prev.profit?.cogs ?? 0)}
                hint="صافي المبيعات قبل الضريبة − تكلفة المكونات حسب الوصفات" />
            ) : (
              <KpiTile label="ضريبة القيمة المضافة" value={sar(cur.totals.vat)} cur={cur.totals.vat} prev={prev.totals.vat} />
            )}
            <KpiTile label="الخصومات" value={sar(cur.totals.discount)} cur={cur.totals.discount} prev={prev.totals.discount} invert />
            <KpiTile label="الطلبات الملغاة" value={num(cur.totals.voidedOrders)} unit={cur.totals.voidedOrders ? `بقيمة ${sar(cur.totals.voidedTotal)}` : undefined}
              cur={cur.totals.voidedOrders} prev={prev.totals.voidedOrders} invert warn={cur.totals.voidedOrders > 0} />
            {(cur.totals.refundOrders ?? 0) + (prev.totals.refundOrders ?? 0) > 0 && (
              <KpiTile label="المرتجعات" value={sar(cur.totals.refundTotal ?? 0)} unit={`${num(cur.totals.refundOrders ?? 0)} مرتجع · مطروحة من المبيعات`}
                cur={cur.totals.refundTotal ?? 0} prev={prev.totals.refundTotal ?? 0} invert warn={(cur.totals.refundOrders ?? 0) > 0}
                hint="إشعارات دائنة لمرتجعات جزئية أو كاملة من طلبات مدفوعة" />
            )}
          </section>

          <div className="tabs underline mt" role="tablist">
            {TABS.map((t) => (
              <button key={t.key} role="tab" aria-selected={tab === t.key} className={`tab ${tab === t.key ? 'on' : ''}`} onClick={() => setTab(t.key)}>{t.label}</button>
            ))}
          </div>

          {tab === 'overview' && <Overview cur={cur} prev={prev} trend={trend} len={len} channels={channels} />}
          {tab === 'sales' && <SalesTab cur={cur} prev={prev} from={from} to={to} prevFrom={prevFrom} prevTo={prevTo} />}
          {tab === 'products' && <ProductsTab cur={cur} />}
          {tab === 'channels' && <ChannelsTab cur={cur} prev={prev} channels={channels} />}
          {tab === 'profit' && <ProfitTab cur={cur} prev={prev} />}
        </>
      )}
    </Shell>
  );
}

// ═════════════ التبويبات ═════════════

function Overview({ cur, prev, trend, len, channels }: { cur: Report; prev: Report; trend: TrendPoint[]; len: number; channels: Segment[] }) {
  const methods = tenders(cur).filter((t) => t.total).map((t) => ({ key: t.code, label: t.name, value: t.total }));
  const products = cur.topProducts.map((p) => ({ key: p.id, label: p.name, value: p.netSales, sub: `${num(p.quantity)} قطعة` }));
  const cats = (cur.byCategory ?? []).map((c) => ({ key: c.id, label: c.name, value: c.netSales, sub: `${num(c.quantity)} قطعة` }));
  const hourly = fullHours(cur.hourly);
  return (
    <>
      <div className="card">
        <div className="card-head">
          <div>
            <h2>{len === 1 ? 'المبيعات خلال اليوم' : 'اتجاه المبيعات اليومية'}</h2>
            <div className="card-sub">شاملة الضريبة · الخط المتقطع للفترة السابقة</div>
          </div>
          <div className="kpi-label">الإجمالي {sar(cur.totals.total)} <Delta cur={cur.totals.total} prev={prev.totals.total} /></div>
        </div>
        <TrendChart points={trend} format={sar} curLabel="الفترة الحالية" prevLabel="الفترة السابقة" />
        <DataView title={len === 1 ? 'المبيعات بالساعة' : 'المبيعات اليومية'}
          head={[len === 1 ? 'الساعة' : 'اليوم', 'الحالية', 'السابقة', 'التغير']}
          rows={trend.map((p) => [p.tip, sar(p.value), sar(p.prev ?? 0), <Delta key="d" cur={p.value} prev={p.prev ?? 0} />])} />
      </div>

      <section className="grid-2">
        <div className="card">
          <h2>قنوات البيع</h2>
          <StackBar segments={channels} format={sar} />
        </div>
        <div className="card">
          <h2>طرق الدفع</h2>
          <RankBars rows={methods} format={sar} />
          <DataView title="طرق الدفع" head={['الطريقة', 'المبلغ']} rows={methods.map((m) => [m.label, sar(m.value)])} />
        </div>
        <div className="card">
          <h2>الأصناف الأكثر مبيعًا</h2>
          <div className="card-sub" style={{ marginBottom: 10 }}>قبل الضريبة</div>
          <RankBars rows={products} format={sar} limit={7} />
        </div>
        <div className="card">
          <h2>التصنيفات</h2>
          <div className="card-sub" style={{ marginBottom: 10 }}>قبل الضريبة</div>
          <RankBars rows={cats} format={sar} limit={7} />
        </div>
        {len > 1 && (
          <div className="card span-2">
            <h2>أوقات الذروة</h2>
            <div className="card-sub" style={{ marginBottom: 6 }}>مجموع المبيعات حسب ساعة اليوم خلال الفترة</div>
            <ColumnChart points={hourly} format={sar} />
          </div>
        )}
      </section>
    </>
  );
}

function SalesTab({ cur, prev, from, to, prevFrom, prevTo }: { cur: Report; prev: Report; from: string; to: string; prevFrom: string; prevTo: string }) {
  const dc = new Map(cur.daily.map((d) => [d.day, d]));
  const dp = new Map(prev.daily.map((d) => [d.day, d]));
  const pd = dayList(prevFrom, prevTo);
  const days = dayList(from, to).map((d, i) => ({ d, c: dc.get(d), p: dp.get(pd[i]) }));
  const branches = cur.byBranch.map((b) => ({ key: b.id, label: b.name, value: b.total, sub: `${b.orders} طلب` }));
  const showRegions = cur.byRegion.some((r) => r.id) && cur.byRegion.length > 1;
  const showOwnership = cur.byOwnership.length > 1;
  return (
    <>
      {(showRegions || showOwnership) && (
        <section className="grid-2" style={{ marginTop: 0 }}>
          {showRegions && (
            <div className="card">
              <h2>المبيعات حسب المنطقة</h2>
              <RankBars rows={cur.byRegion.map((r) => ({ key: r.id ?? '-', label: r.name, value: r.total, sub: `${r.orders} طلب` }))} format={sar} />
              <DataView title="المبيعات حسب المنطقة" head={['المنطقة', 'الطلبات', 'المبيعات', 'التغير']}
                rows={cur.byRegion.map((r) => [r.name, num(r.orders), sar(r.total), <Delta key="d" cur={r.total} prev={prev.byRegion.find((x) => x.id === r.id)?.total ?? 0} />])} />
            </div>
          )}
          {showOwnership && (
            <div className="card">
              <h2>المملوكة مقابل الامتياز</h2>
              <RankBars rows={cur.byOwnership.map((o) => ({ key: o.ownership, label: o.ownership === 'OWNED' ? 'الفروع المملوكة' : 'فروع الامتياز', value: o.total, sub: `${o.orders} طلب` }))} format={sar} />
            </div>
          )}
        </section>
      )}
      <section className="grid-2" style={{ marginTop: 0 }}>
        <div className="card">
          <h2>المبيعات حسب الساعة</h2>
          <ColumnChart points={fullHours(cur.hourly)} format={sar} />
          <DataView title="المبيعات حسب الساعة" head={['الساعة', 'الطلبات', 'المبيعات']}
            rows={cur.hourly.map((h) => [`${h.hour}:00`, num(h.orders), sar(h.total)])} />
        </div>
        <div className="card">
          <h2>المبيعات حسب الفرع</h2>
          <RankBars rows={branches} format={sar} />
          <table className="mt">
            <thead><tr><th>الفرع</th><th>الطلبات</th><th>المبيعات</th><th>متوسط الفاتورة</th><th>التغير</th></tr></thead>
            <tbody>
              {cur.byBranch.map((b) => {
                const p = prev.byBranch.find((x) => x.id === b.id);
                return (
                  <tr key={b.id}><td>{b.name}</td><td>{num(b.orders)}</td><td>{sar(b.total)}</td>
                    <td>{sar(b.orders ? Math.round(b.total / b.orders) : 0)}</td><td><Delta cur={b.total} prev={p?.total ?? 0} /></td></tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <div className="card mt">
        <h2>المبيعات اليومية</h2>
        <table>
          <thead><tr><th>اليوم</th><th>الطلبات</th><th>المبيعات</th><th>متوسط الفاتورة</th><th>الفترة السابقة</th><th>التغير</th></tr></thead>
          <tbody>
            {days.map(({ d, c, p }) => (
              <tr key={d}>
                <td>{longDate(d)} <span className="faint small">{d}</span></td>
                <td>{num(c?.orders ?? 0)}</td>
                <td>{sar(c?.total ?? 0)}</td>
                <td>{sar(c?.orders ? Math.round(c.total / c.orders) : 0)}</td>
                <td className="muted">{sar(p?.total ?? 0)}</td>
                <td><Delta cur={c?.total ?? 0} prev={p?.total ?? 0} /></td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr><td>الإجمالي</td><td>{num(cur.totals.orders)}</td><td>{sar(cur.totals.total)}</td><td>{sar(cur.totals.averageTicket)}</td>
              <td className="muted">{sar(prev.totals.total)}</td><td><Delta cur={cur.totals.total} prev={prev.totals.total} /></td></tr>
          </tfoot>
        </table>
      </div>

      <div className="card mt">
        <h2>المبيعات حسب الكاشير</h2>
        <table>
          <thead><tr><th>الموظف</th><th>الطلبات</th><th>المبيعات</th><th>متوسط الفاتورة</th></tr></thead>
          <tbody>
            {[...cur.byUser].sort((a, b) => b.total - a.total).map((u) => (
              <tr key={u.id}><td>{u.name}</td><td>{num(u.orders)}</td><td>{sar(u.total)}</td><td>{sar(u.orders ? Math.round(u.total / u.orders) : 0)}</td></tr>
            ))}
            {!cur.byUser.length && <tr><td colSpan={4} className="empty">لا توجد مبيعات</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

function ProductsTab({ cur }: { cur: Report }) {
  const total = cur.topProducts.reduce((s, p) => s + p.netSales, 0);
  const catTotal = (cur.byCategory ?? []).reduce((s, c) => s + c.netSales, 0) || 1;
  return (
    <section className="grid-2" style={{ marginTop: 0 }}>
      <div className="card">
        <h2>الأصناف الأكثر مبيعًا</h2>
        <table>
          <thead><tr><th>#</th><th>الصنف</th><th>الكمية</th><th>المبيعات (قبل الضريبة)</th><th>الحصة</th></tr></thead>
          <tbody>
            {cur.topProducts.map((p, i) => (
              <tr key={p.id}><td className="faint">{i + 1}</td><td>{p.name}</td><td>{num(p.quantity)}</td><td>{sar(p.netSales)}</td>
                <td className="muted">{total ? pct(p.netSales / total) : '—'}</td></tr>
            ))}
            {!cur.topProducts.length && <tr><td colSpan={5} className="empty">لا توجد مبيعات</td></tr>}
          </tbody>
        </table>
        <p className="faint small">الحصة من مجموع أعلى 20 صنفًا.</p>
      </div>
      <div className="card">
        <h2>التصنيفات</h2>
        <RankBars rows={(cur.byCategory ?? []).map((c) => ({ key: c.id, label: c.name, value: c.netSales }))} format={sar} />
        <table className="mt">
          <thead><tr><th>التصنيف</th><th>الكمية</th><th>المبيعات (قبل الضريبة)</th><th>الحصة</th></tr></thead>
          <tbody>
            {(cur.byCategory ?? []).map((c) => (
              <tr key={c.id}><td>{c.name}</td><td>{num(c.quantity)}</td><td>{sar(c.netSales)}</td><td className="muted">{pct(c.netSales / catTotal)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function ChannelsTab({ cur, prev, channels }: { cur: Report; prev: Report; channels: Segment[] }) {
  const total = cur.byChannel.reduce((s, c) => s + c.total, 0) || 1;
  const methods = tenders(cur).filter((t) => t.total).map((t) => ({ key: t.code, label: t.name, value: t.total }));
  return (
    <>
      <section className="grid-2" style={{ marginTop: 0 }}>
        <div className="card">
          <h2>توزيع المبيعات على القنوات</h2>
          <StackBar segments={channels} format={sar} />
        </div>
        <div className="card">
          <h2>طرق الدفع</h2>
          <RankBars rows={methods} format={sar} />
          <table className="mt">
            <thead><tr><th>الطريقة</th><th>الكود</th><th>العمليات</th><th>المبلغ</th><th>التغير</th></tr></thead>
            <tbody>
              {tenders(cur).map((t) => (
                <tr key={t.code}><td>{t.name}</td><td className="mono small">{t.code}</td><td>{t.count ? num(t.count) : '—'}</td><td>{sar(t.total)}</td>
                  <td><Delta cur={t.total} prev={tenders(prev).find((x) => x.code === t.code)?.total ?? 0} /></td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <div className="card mt">
        <h2>تفاصيل القنوات ومزودي التوصيل</h2>
        <table>
          <thead><tr><th>القناة</th><th>الطلبات</th><th>المبيعات</th><th>الحصة</th><th>متوسط الفاتورة</th><th>عمولة المزود</th><th>الصافي بعد العمولة</th><th>التغير</th></tr></thead>
          <tbody>
            {[...cur.byChannel].sort((a, b) => b.total - a.total).map((c) => {
              const p = prev.byChannel.find((x) => x.type === c.type && x.providerId === c.providerId);
              return (
                <tr key={c.type + (c.providerId ?? '')}>
                  <td>{c.provider ?? TYPES[c.type] ?? c.type}</td>
                  <td>{num(c.orders)}</td>
                  <td>{sar(c.total)}</td>
                  <td className="muted">{pct(c.total / total)}</td>
                  <td>{sar(c.orders ? Math.round(c.total / c.orders) : 0)}</td>
                  <td>{c.commission ? sar(c.commission) : '—'}</td>
                  <td>{sar(c.total - c.commission)}</td>
                  <td><Delta cur={c.total} prev={p?.total ?? 0} /></td>
                </tr>
              );
            })}
            {!cur.byChannel.length && <tr><td colSpan={8} className="empty">لا توجد مبيعات</td></tr>}
          </tbody>
        </table>
        <p className="faint small">العمولة تقديرية حسب النسبة المسجلة لكل مزود في صفحة قنوات البيع.</p>
      </div>
    </>
  );
}

function ProfitTab({ cur, prev }: { cur: Report; prev: Report }) {
  const c = cur.profit ?? { netSales: cur.totals.total - cur.totals.vat, cogs: 0, recipeCoverage: 0 };
  const p = prev.profit ?? { netSales: prev.totals.total - prev.totals.vat, cogs: 0, recipeCoverage: 0 };
  const gp = c.netSales - c.cogs, pgp = p.netSales - p.cogs;
  const rows: [string, number, number, boolean?][] = [
    ['صافي المبيعات (قبل الضريبة وبعد الخصم)', c.netSales, p.netSales],
    ['تكلفة المبيعات (المكونات المستهلكة)', c.cogs, p.cogs, true],
    ['مجمل الربح', gp, pgp],
  ];
  return (
    <>
      {c.recipeCoverage < 0.95 && (
        <div className="warn-box">
          ⚠ {c.cogs ? `${pct(c.recipeCoverage)} فقط من المبيعات لأصناف لها وصفات` : 'لا توجد تكلفة مسجلة لمبيعات الفترة'} —
          التكلفة تُحسب من استهلاك الوصفات، فالأصناف بدون وصفة تظهر بلا تكلفة ويرتفع الهامش ظاهريًا.{' '}
          <Link href="/inventory/recipes">أكمل وصفات المنيو</Link>
        </div>
      )}
      <section className="kpis">
        <KpiTile label="صافي المبيعات" value={sar(c.netSales)} cur={c.netSales} prev={p.netSales} />
        <KpiTile label="تكلفة المبيعات" value={sar(c.cogs)} cur={c.cogs} prev={p.cogs} invert />
        <KpiTile label="مجمل الربح" value={sar(gp)} cur={gp} prev={pgp} />
        <KpiTile label="هامش مجمل الربح" value={c.netSales ? pct(gp / c.netSales) : '—'}
          unit={p.netSales ? `السابقة ${pct(pgp / p.netSales)}` : undefined} />
      </section>
      <div className="card mt">
        <h2>قائمة الربح المختصرة</h2>
        <table>
          <thead><tr><th>البند</th><th>الفترة الحالية</th><th>الفترة السابقة</th><th>التغير</th></tr></thead>
          <tbody>
            {rows.map(([label, a, b, inv]) => (
              <tr key={label}><td>{label}</td><td>{sar(a)}</td><td className="muted">{sar(b)}</td><td><Delta cur={a} prev={b} invert={inv} /></td></tr>
            ))}
            <tr><td>نسبة تغطية الوصفات</td><td>{pct(c.recipeCoverage)}</td><td className="muted">{pct(p.recipeCoverage)}</td><td /></tr>
          </tbody>
        </table>
        <p className="faint small">لتفاصيل التكلفة لكل صنف مخزون راجع تقارير المخزون.</p>
      </div>
    </>
  );
}

// ═════════════ مساعدات ═════════════

function fullHours(hourly: Report['hourly']) {
  if (!hourly.length) return [];
  const m = new Map(hourly.map((h) => [h.hour, h]));
  const lo = Math.min(...hourly.map((h) => h.hour)), hi = Math.max(...hourly.map((h) => h.hour));
  return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).map((h) => ({
    label: `${h}`, tip: `${h}:00 – ${h + 1}:00`, value: m.get(h)?.total ?? 0, sub: num(m.get(h)?.orders ?? 0),
  }));
}

/** جدول البيانات خلف كل رسم (للوصول وللتصدير) */
function DataView({ title, head, rows }: { title: string; head: string[]; rows: React.ReactNode[][] }) {
  if (!rows.length) return null;
  return (
    <details className="data-view">
      <summary>عرض كجدول</summary>
      <table data-export-title={title}>
        <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
      </table>
    </details>
  );
}
