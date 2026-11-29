'use client';

import { useEffect, useMemo, useState } from 'react';
import Shell, { ErrorBox } from '../../components/Shell';
import Digest from '../../components/Digest';
import OrderFlags from '../../components/OrderFlags';
import { BenchmarkView, ChannelsView, FranchiseView, MarginView, SyncView } from '../../components/InsightsMore';
import { api, sar } from '../../lib/api';
import { arCount, arDays } from '../../lib/arabic';

interface Finding {
  level: 'cashier' | 'branch'; id: string; name: string; branch: string | null;
  metric: 'void' | 'refund' | 'discount' | 'cash' | 'removal'; metricLabel: string; severity: 'high' | 'medium';
  value: number; peer: number | null; usual: number | null; events: number; amount: number; selfApproved: number; text: string;
}
interface Anomalies { from: string; to: string; days: number; checked: { cashiers: number; branches: number }; findings: Finding[] }
interface MenuItem {
  productId: string; product: string; category: string; qty: number; net: number; cost: number;
  unitPrice: number; unitCost: number; unitMargin: number; marginPct: number | null; share: number;
  class: 'STAR' | 'PLOWHORSE' | 'PUZZLE' | 'DOG' | 'UNKNOWN'; advice: string;
}
interface Menu { from: string; to: string; days: number; summary: Record<string, number>; items: MenuItem[] }

const CLASS: Record<string, [string, string, string]> = {
  STAR: ['نجوم', 'b-ok', 'مطلوبة ومربحة'],
  PLOWHORSE: ['أحصنة عمل', 'b-warn', 'مطلوبة وربحها أقل'],
  PUZZLE: ['ألغاز', 'b-info', 'مربحة وقليلة الطلب'],
  DOG: ['تحتاج مراجعة', 'b-err', 'قليلة الطلب والربح'],
  UNKNOWN: ['بلا تكلفة', 'b-wait', 'لا وصفة بتكلفة'],
};
const pct = (r: number | null) => (r == null ? '—' : `${(r * 100).toFixed(r < 0.1 ? 1 : 0)}%`);
type Tab = 'digest' | 'sync' | 'anomalies' | 'franchise' | 'margin' | 'menu' | 'benchmark' | 'channels';
const TABS: [Tab, string][] = [
  ['digest', 'الملخص اليومي'], ['sync', 'إنذار المزامنة'], ['anomalies', 'الحالات غير المعتادة'], ['franchise', 'فروع الامتياز'],
  ['margin', 'تآكل الهامش'], ['menu', 'هندسة المنيو'], ['benchmark', 'مقارنة الفروع'], ['channels', 'ربحية القنوات'],
];

export default function InsightsPage() {
  const [tab, setTab] = useState<Tab>('digest');
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('tab');
    if (TABS.some(([k]) => k === t)) setTab(t as Tab);
  }, []);
  const go = (t: Tab) => { setTab(t); history.replaceState(null, '', t === 'digest' ? '/insights' : `/insights?tab=${t}`); };

  return (
    <Shell title="التحليلات الذكية">
      <div className="tabs" role="tablist">
        {TABS.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={`tab ${tab === k ? 'on' : ''}`} onClick={() => go(k)}>{l}</button>
        ))}
      </div>
      {tab === 'digest' && (
        <>
          <Digest />
          <p className="faint small">
            التحليلات تُحسب داخل النظام من بيانات منشأتك فقط، ولا تُرسل لأي خدمة خارجية. الأرقام لأيام العمل المكتملة (حتى أمس)، وفي نطاق الفروع المسموحة لك.
          </p>
        </>
      )}
      {tab === 'anomalies' && <AnomaliesView />}
      {tab === 'menu' && <MenuView />}
      {tab === 'sync' && <SyncView />}
      {tab === 'franchise' && <FranchiseView />}
      {tab === 'margin' && <MarginView />}
      {tab === 'benchmark' && <BenchmarkView />}
      {tab === 'channels' && <ChannelsView />}
    </Shell>
  );
}

function AnomaliesView() {
  const [days, setDays] = useState(7);
  const [d, setD] = useState<Anomalies | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setD(null);
    setError(null);
    api<Anomalies>(`/admin/insights/anomalies?days=${days}`).then(setD).catch((e) => setError(e.message));
  }, [days]);

  return (
    <>
      <div className="toolbar">
        <div className="seg" role="group" aria-label="الفترة">
          {[7, 14, 30].map((n) => <button key={n} className={`btn small ${days === n ? 'on' : ''}`} onClick={() => setDays(n)}>آخر {arDays(n)}</button>)}
        </div>
        {d && <span className="muted small">{d.from} ← {d.to} · فُحص {arCount(d.checked.cashiers, 'كاشير واحد', 'كاشيران', 'كاشيرين', 'كاشيرًا')} و{arCount(d.checked.branches, 'فرع واحد', 'فرعان', 'فروع', 'فرعًا')}</span>}
      </div>
      <OrderFlags days={days} />
      <h3 className="of-title">أنماط غير معتادة لدى الكاشير والفروع</h3>
      <ErrorBox error={error} />
      {!d && !error && <div className="empty">جارٍ التحليل…</div>}
      {d && !d.findings.length && <div className="card empty">لا حالات غير معتادة في هذه الفترة. ✓</div>}
      {d && d.findings.length > 0 && (
        <div className="card">
          <table>
            <thead><tr><th>الأهمية</th><th>المجال</th><th>الكاشير / الفرع</th><th>النسبة</th><th>الزملاء</th><th>المعتاد</th><th>العدد</th><th>القيمة</th><th>التفاصيل</th></tr></thead>
            <tbody>
              {d.findings.map((f, i) => (
                <tr key={`${f.level}-${f.id}-${f.metric}-${i}`}>
                  <td><span className={`badge ${f.severity === 'high' ? 'b-err' : 'b-warn'}`}>{f.severity === 'high' ? 'مهمة' : 'متابعة'}</span></td>
                  <td>{f.metricLabel}</td>
                  <td>{f.name}<div className="faint small">{f.level === 'branch' ? 'فرع' : f.branch ?? ''}</div></td>
                  <td className="nowrap">{f.metric === 'cash' ? sar(f.value) : pct(f.value)}</td>
                  <td className="nowrap faint">{f.peer == null ? '—' : f.metric === 'cash' ? `${sar(f.peer)}/وردية` : pct(f.peer)}</td>
                  <td className="nowrap faint">{pct(f.usual)}</td>
                  <td>{f.events}</td>
                  <td className="nowrap">{sar(f.amount)}</td>
                  <td className="small">{f.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <details className="mt">
        <summary className="small">كيف تُرصد الحالات؟</summary>
        <ul className="small muted">
          <li>تُقارن نسبة الإلغاء والمرتجعات والخصومات وقيمة الأصناف المحذوفة من الطلبات قبل الدفع لكل كاشير (ولكل فرع) بالوسيط لدى الزملاء في نفس الفترة، وبمعدله هو في الأسابيع الأربعة السابقة.</li>
          <li>تُرصد الحالة إذا كانت النسبة أعلى بوضوح (ثلاثة أضعاف التشتت المعتاد وضعف الوسيط على الأقل)، أو ثلاثة أضعاف معدله السابق، أو تجاوزت حدًا واضحًا (إلغاء 5%، مرتجعات 3%، خصم 10%، حذف أصناف قبل الدفع 20% من قيمة المبيعات).</li>
          <li>لا تُفحص إلا من لديه 30 طلبًا على الأقل في الفترة، ولا تُرصد حالة بأقل من 3 عمليات، لتجنب التنبيهات العشوائية.</li>
          <li>عجز الصندوق: عجز أكثر من 10 ر.س في ورديتين على الأقل وإجمالي 50 ر.س فأكثر.</li>
          <li>تنبيهات الطلبات (أعلى الصفحة) تُفحص لحظة وصول كل طلب: سعر أقل من سعر المنيو للفرع ونوع الطلب ومزود التوصيل مع الإضافات، أو صنف أو إضافة غير موجودة، أو خصم أو إلغاء أو مرتجع بموافقة من لا يملك الصلاحية (بصلاحياته الحالية). الأسعار الأعلى من المنيو لا تُنبَّه، والمرتجع يُقارن بطلبه الأصلي.</li>
          <li>«مهمة»: انحراف كبير جدًا، أو أن نصف العمليات على الأقل بموافقة الكاشير نفسه. الحالة مؤشر للمراجعة وليست اتهامًا؛ راجع الطلبات في مركز التقارير قبل أي إجراء.</li>
        </ul>
      </details>
    </>
  );
}

function MenuView() {
  const [days, setDays] = useState(30);
  const [d, setD] = useState<Menu | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cls, setCls] = useState('');
  const [cat, setCat] = useState('');
  useEffect(() => {
    setD(null);
    setError(null);
    api<Menu>(`/admin/insights/menu?days=${days}`).then(setD).catch((e) => setError(e.message));
  }, [days]);
  const cats = useMemo(() => [...new Set(d?.items.map((i) => i.category) ?? [])], [d]);
  const shown = (d?.items ?? []).filter((i) => (!cls || i.class === cls) && (!cat || i.category === cat));

  return (
    <>
      <div className="toolbar">
        <div className="seg" role="group" aria-label="الفترة">
          {[30, 60, 90].map((n) => <button key={n} className={`btn small ${days === n ? 'on' : ''}`} onClick={() => setDays(n)}>آخر {arDays(n)}</button>)}
        </div>
        <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="الفئة">
          <option value="">كل الفئات</option>
          {cats.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        {d && <span className="muted small">{d.from} ← {d.to}</span>}
      </div>
      <ErrorBox error={error} />
      {!d && !error && <div className="empty">جارٍ التحليل…</div>}
      {d && (
        <>
          <section className="kpis">
            {Object.entries(CLASS).map(([k, [label, , hint]]) => (
              <button key={k} className={`kpi as-link ${cls === k ? 'on' : ''}`} onClick={() => setCls(cls === k ? '' : k)}>
                <div className="kpi-label">{label}</div>
                <div className="kpi-value">{d.summary[k] ?? 0}</div>
                <div className="kpi-sub">{hint}</div>
              </button>
            ))}
          </section>
          <div className="card">
            <table>
              <thead><tr><th>الصنف</th><th>الفئة</th><th>التصنيف</th><th>الكمية</th><th>الحصة في الفئة</th><th>سعر الوحدة</th><th>تكلفة الوحدة</th><th>ربح الوحدة</th><th>الهامش</th><th>صافي المبيعات</th><th>التوصية</th></tr></thead>
              <tbody>
                {shown.map((i) => (
                  <tr key={i.productId}>
                    <td>{i.product}</td>
                    <td className="small">{i.category}</td>
                    <td><span className={`badge ${CLASS[i.class][1]}`}>{CLASS[i.class][0]}</span></td>
                    <td>{Math.round(i.qty).toLocaleString('en-US')}</td>
                    <td>{pct(i.share)}</td>
                    <td className="nowrap">{sar(i.unitPrice)}</td>
                    <td className="nowrap">{i.cost > 0 ? sar(i.unitCost) : '—'}</td>
                    <td className="nowrap">{i.cost > 0 ? sar(i.unitMargin) : '—'}</td>
                    <td>{pct(i.marginPct)}</td>
                    <td className="nowrap">{sar(i.net)}</td>
                    <td className="small">{i.advice}</td>
                  </tr>
                ))}
                {!shown.length && <tr><td colSpan={11} className="empty">لا أصناف</td></tr>}
              </tbody>
            </table>
          </div>
          <details className="mt">
            <summary className="small">كيف يُصنَّف الصنف؟</summary>
            <ul className="small muted">
              <li>يُقارن كل صنف بأصناف فئته فقط (القهوة بالقهوة والحلى بالحلى).</li>
              <li>الشعبية: الصنف «مطلوب» إذا كانت حصته من كمية الفئة 70% على الأقل من الحصة المتساوية (مثلًا 10 أصناف: 7% فأكثر).</li>
              <li>الربح: ربح الوحدة (السعر الصافي قبل الضريبة − تكلفة الوصفة بمتوسط تكلفة المخزون) مقارنةً بمتوسط ربح الوحدة في الفئة.</li>
              <li>الأصناف بلا وصفة لا تُقيَّم ربحيتها؛ أكمل وصفاتها من «وصفات المنيو».</li>
            </ul>
          </details>
        </>
      )}
    </>
  );
}
