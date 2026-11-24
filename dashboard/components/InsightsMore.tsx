'use client';

import { useEffect, useState } from 'react';
import { ErrorBox } from './Shell';
import { api, sar } from '../lib/api';
import { arDays } from '../lib/arabic';

const pct = (r: number | null | undefined) => (r == null ? '—' : `${(r * 100).toFixed(Math.abs(r) < 0.1 ? 1 : 0)}%`);
const sev = (s: 'high' | 'medium') => <span className={`badge ${s === 'high' ? 'b-err' : 'b-warn'}`}>{s === 'high' ? 'مهمة' : 'متابعة'}</span>;

function useData<T>(url: string) {
  const [d, setD] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setD(null);
    setError(null);
    api<T>(url).then(setD).catch((e) => setError(e.message));
  }, [url]);
  return { d, error };
}
const Loading = () => <div className="empty">جارٍ التحليل…</div>;
function Periods({ value, set, options }: { value: number; set: (n: number) => void; options: number[] }) {
  return (
    <div className="seg" role="group" aria-label="الفترة">
      {options.map((n) => <button key={n} className={`btn small ${value === n ? 'on' : ''}`} onClick={() => set(n)}>آخر {arDays(n)}</button>)}
    </div>
  );
}
function How({ items }: { items: string[] }) {
  return (
    <details className="mt">
      <summary className="small">كيف يُحسب؟</summary>
      <ul className="small muted">{items.map((t, i) => <li key={i}>{t}</li>)}</ul>
    </details>
  );
}

// ───────────── إنذار المزامنة ─────────────
interface SyncData { at: string; devices: { total: number; online: number; pending: number }; alerts: { severity: 'high' | 'medium'; kind: string; branch: string; device?: string; text: string }[] }
const KIND: Record<string, string> = { pending: 'طلبات عالقة', silent: 'جهاز غير متصل', low: 'مبيعات أقل من المعتاد', gap: 'أيام بلا بيانات', cert: 'شهادة الفوترة' };

export function SyncView() {
  const [n, setN] = useState(0);
  const { d, error } = useData<SyncData>(`/admin/insights/sync?r=${n}`);
  return (
    <>
      <div className="toolbar">
        <button className="btn small" onClick={() => setN(n + 1)}>تحديث</button>
        {d && <span className="muted small">أجهزة الكاشير: {d.devices.total} · متصل الآن {d.devices.online} · عليها طلبات معلّقة {d.devices.pending} · يُحدَّث كل 5 دقائق</span>}
      </div>
      <ErrorBox error={error} />
      {!d && !error && <Loading />}
      {d && !d.alerts.length && <div className="card empty">لا مشكلات مزامنة: كل الأجهزة التي يُفترض أن تعمل الآن متصلة، ولا أيام ناقصة. ✓</div>}
      {d && d.alerts.length > 0 && (
        <div className="card">
          <table>
            <thead><tr><th>الأهمية</th><th>النوع</th><th>الفرع</th><th>الجهاز</th><th>التفاصيل</th></tr></thead>
            <tbody>
              {d.alerts.map((a, i) => (
                <tr key={i}><td>{sev(a.severity)}</td><td className="nowrap">{KIND[a.kind] ?? a.kind}</td><td>{a.branch}</td><td>{a.device ?? '—'}</td><td className="small">{a.text}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <How items={[
        'طلبات عالقة: جهاز أبلغ أن عليه طلبات لم تصل للخادم منذ أكثر من ساعتين.',
        'جهاز غير متصل: لم يتصل منذ أكثر من ساعة، والفرع باع في هذه الساعة في 3 من آخر 4 أسابيع على الأقل (نفس اليوم).',
        'مبيعات أقل من المعتاد: طلبات اليوم حتى الآن أقل من 30% من متوسط نفس اليوم وبنفس الوقت في الأسابيع الأربعة السابقة.',
        'أيام بلا بيانات: يوم خلال آخر 28 يومًا لا طلبات فيه، والفرع باع في نفس اليوم من الأسابيع السابقة. راجعه قبل إقفال الشهر: إغلاق فعلي أم بيانات لم تصل؟',
        'شهادة الفوترة: شهادة جهاز الكاشير لدى هيئة الزكاة تنتهي خلال 30 يومًا (عاجل قبل 7 أيام) أو انتهت. بعد انتهائها لا تصل فواتير الجهاز للهيئة حتى يُعاد ربطه برمز OTP جديد.',
      ]} />
    </>
  );
}

// ───────────── مراقبة الامتياز ─────────────
interface FrData {
  from: string; to: string; compared: { franchise: number; owned: number };
  baseline: { change: number | null; cash: number | null; voidRate: number | null; refundRate: number | null; discRate: number | null };
  findings: { severity: 'high' | 'medium'; branch: string; franchisee: string; signals: string[]; atRisk: number }[]; note: string | null;
}
export function FranchiseView() {
  const [days, setDays] = useState(28);
  const { d, error } = useData<FrData>(`/admin/insights/franchise?days=${days}`);
  return (
    <>
      <div className="toolbar">
        <Periods value={days} set={setDays} options={[14, 28, 56]} />
        {d && <span className="muted small">{d.from} ← {d.to} · {d.compared.franchise} فرع امتياز مقابل {d.compared.owned} فرعًا مملوكًا</span>}
      </div>
      <ErrorBox error={error} />
      {!d && !error && <Loading />}
      {d?.note && <p className="small warn-text">{d.note}</p>}
      {d && (
        <section className="kpis">
          <div className="kpi"><div className="kpi-label">تغيّر مبيعات المملوكة</div><div className="kpi-value">{d.baseline.change == null ? '—' : `${d.baseline.change >= 0 ? '+' : '−'}${pct(Math.abs(d.baseline.change))}`}</div><div className="kpi-sub">الوسيط عن الفترة السابقة</div></div>
          <div className="kpi"><div className="kpi-label">حصة النقد في المملوكة</div><div className="kpi-value">{pct(d.baseline.cash)}</div></div>
          <div className="kpi"><div className="kpi-label">الإلغاء / المرتجعات / الخصم</div><div className="kpi-value small">{pct(d.baseline.voidRate)} · {pct(d.baseline.refundRate)} · {pct(d.baseline.discRate)}</div></div>
        </section>
      )}
      {d && !d.findings.length && <div className="card empty">لا مؤشرات غير معتادة في فروع الامتياز خلال هذه الفترة. ✓</div>}
      {d && d.findings.length > 0 && (
        <div className="card">
          <table>
            <thead><tr><th>الأهمية</th><th>الفرع</th><th>شركة الامتياز</th><th>المؤشرات</th><th>أثر محتمل على الرسوم</th></tr></thead>
            <tbody>
              {d.findings.map((f, i) => (
                <tr key={i}>
                  <td>{sev(f.severity)}</td><td>{f.branch}</td><td>{f.franchisee}</td>
                  <td className="small"><ul style={{ margin: 0, paddingInlineStart: 16 }}>{f.signals.map((x, j) => <li key={j}>{x}</li>)}</ul></td>
                  <td className="nowrap">{f.atRisk ? sar(f.atRisk) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <How items={[
        'يُقارن كل فرع امتياز بالفروع المملوكة في نفس الفترة (الوسيط)، وبفترته السابقة.',
        'تراجع غير مبرر: مبيعاته أقل من اتجاه الفروع المملوكة بـ 20 نقطة أو أكثر، والفرق 5,000 ر.س فأكثر. الأثر على الرسوم = الفرق عن المتوقع × نسبة الرسوم.',
        'حصة النقد: انخفاض النقد المسجّل بوضوح عن الفروع المملوكة قد يعني مبيعات نقدية لم تُسجَّل في النظام.',
        'الإلغاء والمرتجعات والخصومات: ضعف نسبة الفروع المملوكة أو أكثر.',
        'هذه مؤشرات للمراجعة والزيارة الميدانية وليست دليلًا قاطعًا؛ قد يكون للتراجع سبب حقيقي (أعمال طرق، منافس جديد).',
      ]} />
    </>
  );
}

// ───────────── تآكل الهامش ─────────────
interface MgData {
  from: string; purchasesSeen: number;
  items: { itemId: string; name: string; unit: string; prev: number; cur: number; change: number }[];
  products: { productId: string; product: string; drivers: string[]; unitCostBefore: number; unitCostNow: number; costChange: number; unitPrice: number | null; marginBefore: number | null; marginNow: number | null; qty30: number; monthlyImpact: number; suggestedPrice: number | null }[];
}
export function MarginView() {
  const { d, error } = useData<MgData>('/admin/insights/margin');
  return (
    <>
      <ErrorBox error={error} />
      {!d && !error && <Loading />}
      {d && !d.purchasesSeen && <div className="card empty">لا فواتير شراء مرحّلة خلال آخر 120 يومًا، فلا يمكن رصد تغيّر أسعار الموردين.</div>}
      {d && d.purchasesSeen > 0 && !d.items.length && <div className="card empty">لم ترتفع أسعار أي مادة بـ 5% أو أكثر في آخر 30 يومًا مقارنة بالـ 90 يومًا قبلها. ✓</div>}
      {d && d.items.length > 0 && (
        <>
          <div className="card">
            <h3 style={{ marginTop: 0 }}>مواد ارتفع سعر شرائها</h3>
            <table>
              <thead><tr><th>المادة</th><th>سعر الوحدة سابقًا</th><th>سعر الوحدة الآن</th><th>الارتفاع</th></tr></thead>
              <tbody>
                {d.items.map((i) => (
                  <tr key={i.itemId}><td>{i.name}</td><td className="nowrap">{(i.prev / 100).toFixed(3)} ر.س / {i.unit}</td><td className="nowrap">{(i.cur / 100).toFixed(3)} ر.س / {i.unit}</td><td className="neg">+{pct(i.change)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="card mt">
            <h3 style={{ marginTop: 0 }}>أثرها على الأصناف</h3>
            <table>
              <thead><tr><th>الصنف</th><th>السبب</th><th>تكلفة الوحدة</th><th>سعر البيع (صافي)</th><th>الهامش</th><th>المبيعات (30 يومًا)</th><th>الأثر الشهري</th><th>سعر يعيد الهامش (شامل الضريبة)</th></tr></thead>
              <tbody>
                {d.products.map((p) => (
                  <tr key={p.productId}>
                    <td>{p.product}</td>
                    <td className="small">{p.drivers.join('، ')}</td>
                    <td className="nowrap">{sar(p.unitCostBefore)} ← {sar(p.unitCostNow)} <span className="neg small">+{pct(p.costChange)}</span></td>
                    <td className="nowrap">{p.unitPrice != null ? sar(p.unitPrice) : '—'}</td>
                    <td className="nowrap">{pct(p.marginBefore)} ← {pct(p.marginNow)}</td>
                    <td>{p.qty30.toLocaleString('en-US')}</td>
                    <td className="nowrap neg">{p.monthlyImpact ? sar(p.monthlyImpact) : '—'}</td>
                    <td className="nowrap">{p.suggestedPrice != null ? sar(p.suggestedPrice) : '—'}</td>
                  </tr>
                ))}
                {!d.products.length && <tr><td colSpan={8} className="empty">لا أصناف تأثرت تكلفتها بـ 2% أو أكثر</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
      <How items={[
        'سعر المادة: متوسط تكلفة الوحدة في فواتير الشراء المرحّلة (بعد الخصومات والمصاريف) خلال آخر 30 يومًا، مقارنة بالـ 90 يومًا قبلها.',
        'تكلفة الصنف قبل وبعد: من وصفته، بسعر المادة القديم ثم الجديد (والمواد التي لم تتغير بمتوسط المخزون الحالي).',
        'الأثر الشهري: زيادة تكلفة الوحدة × الكمية المباعة في آخر 30 يومًا.',
        'السعر المقترح يعيد هامش الصنف السابق، شاملًا الضريبة ومقربًا لأقرب نصف ريال. القرار لك: قد تفضّل امتصاص الزيادة أو تعديل الوصفة أو المورد.',
      ]} />
    </>
  );
}

// ───────────── مقارنة الفروع ─────────────
interface BmData {
  from: string; to: string; totalOpportunity: number;
  branches: { id: string; name: string; region: string | null; invoices: number; net: number; ticket: number; itemsPerOrder: number; attach: number; dtSeconds: number | null; peers: string; peerCount: number; peer: { ticket: number; items: number; attach: number; dtSeconds: number | null }; gaps: string[]; opportunity: number }[];
}
export function BenchmarkView() {
  const [days, setDays] = useState(28);
  const [all, setAll] = useState(false);
  const { d, error } = useData<BmData>(`/admin/insights/benchmark?days=${days}`);
  const rows = (d?.branches ?? []).filter((b) => all || b.gaps.length);
  const mins = (s: number | null) => (s == null ? '—' : `${(s / 60).toFixed(1)} د`);
  return (
    <>
      <div className="toolbar">
        <Periods value={days} set={setDays} options={[14, 28, 56]} />
        <label className="inline small"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> عرض كل الفروع</label>
        {d && <span className="muted small">{d.from} ← {d.to} · الفرصة الإجمالية {sar(d.totalOpportunity)}</span>}
      </div>
      <ErrorBox error={error} />
      {!d && !error && <Loading />}
      {d && !rows.length && <div className="card empty">{d.branches.length ? 'لا فروع أضعف بوضوح من مثيلاتها. ✓' : 'لا فروع ببيانات كافية (100 فاتورة على الأقل في الفترة).'}</div>}
      {d && rows.length > 0 && (
        <div className="card">
          <table>
            <thead><tr><th>الفرع</th><th>يُقارن مع</th><th>الفواتير</th><th>متوسط الفاتورة</th><th>أصناف/طلب</th><th>بإضافات</th><th>الدرايف ثرو</th><th>الفجوات</th><th>الفرصة</th></tr></thead>
            <tbody>
              {rows.map((b) => (
                <tr key={b.id}>
                  <td>{b.name}</td>
                  <td className="small faint">{b.peers} ({b.peerCount})</td>
                  <td>{b.invoices.toLocaleString('en-US')}</td>
                  <td className="nowrap">{sar(b.ticket)} <span className="faint small">/ {sar(b.peer.ticket)}</span></td>
                  <td className="nowrap">{b.itemsPerOrder.toFixed(2)} <span className="faint small">/ {b.peer.items.toFixed(2)}</span></td>
                  <td className="nowrap">{pct(b.attach)} <span className="faint small">/ {pct(b.peer.attach)}</span></td>
                  <td className="nowrap">{mins(b.dtSeconds)} <span className="faint small">/ {mins(b.peer.dtSeconds)}</span></td>
                  <td className="small">{b.gaps.join('؛ ') || '—'}</td>
                  <td className="nowrap">{b.opportunity ? sar(b.opportunity) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <How items={[
        'المثيلات: فروع نفس المنطقة إن كان فيها 4 فروع فأكثر، وإلا كل الفروع؛ ثم الفروع ذات الحجم المقارب (بين نصف وضعف الوسيط في عدد الفواتير اليومي).',
        'الرقم الرمادي بجانب كل قيمة هو وسيط المثيلات.',
        'الفرصة: لو وصل متوسط الفاتورة إلى وسيط المثيلات بنفس عدد الفواتير.',
        'تُستبعد الفروع التي لديها أقل من 100 فاتورة في الفترة.',
      ]} />
    </>
  );
}

// ───────────── ربحية القنوات ─────────────
interface ChData {
  from: string; to: string; providersWithoutCommission: string[];
  channels: { key: string; name: string; net: number; cost: number; commission: number; commissionBp: number; margin: number | null; coverage: number }[];
  weak: { channel: string; product: string; qty: number; unitPrice: number; unitCost: number; unitCommission: number; margin: number; profit: number }[];
}
export function ChannelsView() {
  const [days, setDays] = useState(30);
  const { d, error } = useData<ChData>(`/admin/insights/channels?days=${days}`);
  return (
    <>
      <div className="toolbar">
        <Periods value={days} set={setDays} options={[30, 60, 90]} />
        {d && <span className="muted small">{d.from} ← {d.to}</span>}
      </div>
      <ErrorBox error={error} />
      {!d && !error && <Loading />}
      {d && d.providersWithoutCommission.length > 0 && (
        <p className="small warn-text">لم تُحدَّد عمولة لـ: {d.providersWithoutCommission.join('، ')} — حدّدها من «الأسعار وقنوات التوصيل» لتظهر ربحيتها الفعلية.</p>
      )}
      {d && (
        <div className="card">
          <table>
            <thead><tr><th>القناة</th><th>صافي المبيعات</th><th>التكلفة</th><th>العمولة</th><th>الهامش بعد العمولة</th><th>تغطية الوصفات</th></tr></thead>
            <tbody>
              {d.channels.map((c) => (
                <tr key={c.key}>
                  <td>{c.name}</td>
                  <td className="nowrap">{sar(c.net)}</td>
                  <td className="nowrap">{sar(c.cost)}</td>
                  <td className="nowrap">{c.commission ? <>{sar(c.commission)} <span className="faint small">· عمولة {c.commissionBp / 100}٪</span></> : '—'}</td>
                  <td className={c.margin != null && c.margin < 0.3 ? 'neg' : ''}>{pct(c.margin)}</td>
                  <td className="faint">{pct(c.coverage)}</td>
                </tr>
              ))}
              {!d.channels.length && <tr><td colSpan={6} className="empty">لا مبيعات في الفترة</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {d && d.weak.length > 0 && (
        <div className="card mt">
          <h3 style={{ marginTop: 0 }}>أصناف ربحها ضعيف في قناة معيّنة (هامش أقل من 15% بعد العمولة)</h3>
          <table>
            <thead><tr><th>القناة</th><th>الصنف</th><th>الكمية</th><th>سعر الوحدة</th><th>التكلفة</th><th>العمولة</th><th>الهامش</th><th>الربح</th></tr></thead>
            <tbody>
              {d.weak.map((w, i) => (
                <tr key={i}>
                  <td>{w.channel}</td><td>{w.product}</td><td>{w.qty.toLocaleString('en-US')}</td><td className="nowrap">{sar(w.unitPrice)}</td>
                  <td className="nowrap">{sar(w.unitCost)}</td><td className="nowrap">{sar(w.unitCommission)}</td>
                  <td className="neg">{pct(w.margin)}</td><td className="nowrap">{sar(w.profit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <How items={[
        'القناة: نوع الطلب (درايف ثرو، سفري، محلي) أو تطبيق التوصيل بعينه.',
        'العمولة = صافي مبيعات القناة × نسبة عمولة التطبيق المسجّلة في «الأسعار وقنوات التوصيل».',
        'الهامش يُحسب على الأصناف التي لها وصفة بتكلفة فقط، و«تغطية الوصفات» نسبة مبيعاتها من مبيعات القناة.',
        'الحل المعتاد لصنف ضعيف في تطبيق توصيل: سعر خاص بالقناة أو نسبة زيادة للتطبيق (متاحان في «الأسعار وقنوات التوصيل»)، أو إخفاؤه من التطبيق.',
      ]} />
    </>
  );
}
