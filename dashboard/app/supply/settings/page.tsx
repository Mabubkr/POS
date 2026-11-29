'use client';

import { useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../../components/Shell';
import { api, Branch, Franchisee, post, put } from '../../../lib/api';
import { InvItem, today } from '../../../lib/inventory';
import { SupplyFlow } from '../../../lib/supply';

type Tab = 'flow' | 'par' | 'prices' | 'vehicles';

/** إعدادات التوريد: مراحل الاعتماد، ومستويات كل فرع، وقوائم أسعار توريد الامتياز */
export default function SupplySettingsPage() {
  const [tab, setTab] = useState<Tab>('par');
  return (
    <Shell title="إعدادات التوريد">
      <div className="tabs">
        <button className={`tab ${tab === 'par' ? 'on' : ''}`} onClick={() => setTab('par')}>مستويات الفروع</button>
        <button className={`tab ${tab === 'prices' ? 'on' : ''}`} onClick={() => setTab('prices')}>أسعار توريد الامتياز</button>
        <button className={`tab ${tab === 'flow' ? 'on' : ''}`} onClick={() => setTab('flow')}>مراحل الاعتماد</button>
        <button className={`tab ${tab === 'vehicles' ? 'on' : ''}`} onClick={() => setTab('vehicles')}>سيارات التوزيع</button>
      </div>
      {tab === 'flow' && <FlowTab />}
      {tab === 'par' && <ParTab />}
      {tab === 'prices' && <PricesTab />}
      {tab === 'vehicles' && <VehiclesTab />}
    </Shell>
  );
}

function FlowTab() {
  const [f, setF] = useState<SupplyFlow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => { api<SupplyFlow>('/admin/supply/flow').then(setF).catch((e) => setError((e as Error).message)); }, []);
  if (!f) return <ErrorBox error={error} />;

  const row = (key: 'owned' | 'franchise', label: string, hint: string) => (
    <tr>
      <td><strong>{label}</strong><div className="muted small">{hint}</div></td>
      <td><label className="check"><input type="checkbox" checked={f[key].review} onChange={(e) => setF({ ...f, [key]: { ...f[key], review: e.target.checked } })} /> مراجعة المبيعات</label></td>
      <td><label className="check"><input type="checkbox" checked={f[key].approve} onChange={(e) => setF({ ...f, [key]: { ...f[key], approve: e.target.checked } })} /> اعتماد المالية</label></td>
      <td>
        <input dir="ltr" className="narrow" inputMode="numeric" aria-label={`أيام التغطية ${label}`} value={f.coverDays[key]}
          onChange={(e) => setF({ ...f, coverDays: { ...f.coverDays, [key]: Number(e.target.value.replace(/\D/g, '')) || 1 } })} /> يوم
      </td>
    </tr>
  );

  return (
    <div className="card">
      <p className="muted small">كل طلب يمر بالصرف من المستودع ثم الاستلام في الفرع. اختر ما يسبقهما لكل نوع فرع.</p>
      <table>
        <thead><tr><th>الفرع</th><th>المرحلة الأولى</th><th>المرحلة الثانية</th><th>تغطية الطلب المقترح</th></tr></thead>
        <tbody>
          {row('owned', 'الفروع المملوكة', 'تحويل داخلي بالتكلفة')}
          {row('franchise', 'فروع الامتياز', 'بيع بفاتورة توريد')}
        </tbody>
      </table>
      <p className="muted small">أيام التغطية تُستعمل للفرع الذي لا مستويات توريد له: الاستهلاك اليومي × الأيام، ناقص الرصيد.</p>

      <h3 className="mt">سعر الاستلام من المورّد في الفرع</h3>
      <p className="muted small">
        عند استلام أمر شراء على الكاشير يرى الموظف سعر الأمر، ويستطيع كتابة السعر الفعلي (مثل خصم على الفاتورة) مع السبب.
        السعر المعتمد يدخل في تكلفة المخزون ومتوسطها، ويُستعمل في فاتورة المورّد.
      </p>
      <div className="fields">
        {([
          ['OFF', 'لا يُعدَّل', 'يُستلم دائمًا بسعر الأمر'],
          ['DIRECT', 'يُعتمد فورًا', 'السعر الذي يكتبه الفرع يدخل المخزون مباشرة'],
          ['APPROVAL', 'يحتاج اعتمادًا', 'يدخل المخزون بسعر الأمر حتى يعتمد المسؤول السعر الجديد من صفحة أوامر الشراء'],
        ] as const).map(([k, label, hint]) => (
          <label key={k} className="inline check">
            <input type="radio" name="receivePrice" checked={f.receivePrice.mode === k}
              onChange={() => setF({ ...f, receivePrice: { ...f.receivePrice, mode: k } })} />
            <span><strong>{label}</strong> <span className="muted small">— {hint}</span></span>
          </label>
        ))}
        {f.receivePrice.mode === 'APPROVAL' && (
          <label className="inline">
            يُعتمد فورًا إن كان الفرق حتى
            <input dir="ltr" className="narrow" inputMode="numeric" aria-label="نسبة التسامح" value={f.receivePrice.tolerancePct}
              onChange={(e) => {
                const v = Number(e.target.value.replace(/\D/g, '') || '0');
                setF({ ...f, receivePrice: { ...f.receivePrice, tolerancePct: Math.min(100, v) } });
              }} />
            ٪ من سعر الأمر، وما زاد يحتاج اعتمادًا (صفر يعني أن كل فرق يحتاج اعتمادًا)
          </label>
        )}
      </div>

      <h3 className="mt">المشتريات النقدية من الفرع (بقالة)</h3>
      <p className="muted small">
        موظف الفرع يشتري من الدرج أصنافًا مثل النعناع والحليب ويسجّلها في الكاشير بالكمية والمبلغ وصورة الإيصال.
        تدخل المخزون بسعرها (تؤثر في متوسط التكلفة وتقرير المشتريات)، ويخرج المبلغ من نقد الوردية.
      </p>
      <div className="fields">
        <label className="inline check">
          <input type="checkbox" checked={f.pettyPurchase.enabled} onChange={(e) => setF({ ...f, pettyPurchase: { ...f.pettyPurchase, enabled: e.target.checked } })} />
          تظهر في الكاشير
        </label>
        <label className="inline">
          تدخل المخزون فورًا حتى
          <input dir="ltr" className="narrow" inputMode="numeric" aria-label="حد الاعتماد التلقائي" value={Math.round(f.pettyPurchase.autoLimit / 100)}
            onChange={(e) => setF({ ...f, pettyPurchase: { ...f.pettyPurchase, autoLimit: Math.min(100000, Number(e.target.value.replace(/\D/g, '') || '0')) * 100 } })} />
          ر.س للعملية، وما فوقها يراجعه المحاسب من صفحة «المشتريات النقدية» (صفر يعني أن كلها تُراجع)
        </label>
        <label className="inline check">
          <input type="checkbox" checked={f.pettyPurchase.requireReceipt} onChange={(e) => setF({ ...f, pettyPurchase: { ...f.pettyPurchase, requireReceipt: e.target.checked } })} />
          صورة الإيصال شرط: بلا صورة تنتظر حتى تُرفق
        </label>
      </div>

      <h3 className="mt">نقص استلام فرع الامتياز (الإشعار الدائن)</h3>
      <p className="muted small">
        فاتورة التوريد تصدر لشركة الامتياز عند الصرف بالكمية المصروفة. إذا استلم الفرع أقل، فالإشعار الدائن يخصم قيمة الناقص (مع ضريبتها) من الفاتورة،
        فتصبح ذمة شركة الامتياز بقدر ما استلمته فعلًا. ويمكن للمالية أيضًا إصدار إشعار يدوي لتخفيض سعر من صفحة الطلب.
      </p>
      <div className="fields">
        {([
          ['OFF', 'لا إشعار تلقائي', 'يبقى النقص ملاحظة على الطلب، والفاتورة بكاملها على شركة الامتياز'],
          ['AUTO', 'إشعار فوري', 'يُخصم الناقص من الفاتورة لحظة الاستلام'],
          ['APPROVAL', 'إشعار باعتماد المالية', 'يُنشأ الإشعار وينتظر اعتماد المالية قبل أن يُخصم'],
        ] as const).map(([k, label, hint]) => (
          <label key={k} className="inline check">
            <input type="radio" name="franchiseShort" checked={f.franchiseShort.mode === k}
              onChange={() => setF({ ...f, franchiseShort: { ...f.franchiseShort, mode: k } })} />
            <span><strong>{label}</strong> <span className="muted small">— {hint}</span></span>
          </label>
        ))}
        {f.franchiseShort.mode === 'APPROVAL' && (
          <label className="inline">
            يُخصم فورًا إن كان النقص حتى
            <input dir="ltr" className="narrow" inputMode="numeric" aria-label="نسبة تسامح النقص" value={f.franchiseShort.tolerancePct}
              onChange={(e) => setF({ ...f, franchiseShort: { ...f.franchiseShort, tolerancePct: Math.min(100, Number(e.target.value.replace(/\D/g, '') || '0')) } })} />
            ٪ من قيمة الفاتورة، وما زاد يحتاج اعتمادًا (صفر يعني أن كل نقص يحتاج اعتمادًا)
          </label>
        )}
      </div>
      <ErrorBox error={error} />
      <div className="row-inline">
        <button className="btn primary" onClick={async () => {
          setError(null); setSaved(false);
          try { setF(await put<SupplyFlow>('/admin/supply/flow', f)); setSaved(true); } catch (e) { setError((e as Error).message); }
        }}>حفظ</button>
        {saved && <span className="muted small">حُفظ ✓</span>}
      </div>
    </div>
  );
}

interface ParRow { id: string; name: string; baseUnit: string; storageUnit: string | null; storageFactor: string; minQty: string | null; maxQty: string | null }

function ParTab() {
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branchId, setBranchId] = useState('');
  const [rows, setRows] = useState<ParRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api<Branch[]>('/admin/branches').then((b) => {
      const stores = b.filter((x) => (x.locationType ?? 'STORE') === 'STORE' && x.status !== 'CLOSED');
      setBranches(stores);
      setBranchId(stores[0]?.id ?? '');
    }).catch((e) => setError((e as Error).message));
  }, []);
  useEffect(() => {
    if (branchId) api<ParRow[]>(`/admin/supply/par-levels/${branchId}`).then(setRows).catch((e) => setError((e as Error).message));
  }, [branchId]);

  const set = (id: string, p: Partial<ParRow>) => { setSaved(false); setRows(rows.map((r) => (r.id === id ? { ...r, ...p } : r))); };
  const num = (v: string) => v.replace(/[^\d.]/g, '');

  // ضبط جماعي: يُطبَّق على فروع مختارة بدل الدخول إلى كل فرع
  const [targets, setTargets] = useState<string[]>([]);
  const [overwrite, setOverwrite] = useState(false);
  const [fillMin, setFillMin] = useState('');
  const [fillMax, setFillMax] = useState('');
  const [minDays, setMinDays] = useState('2');
  const [maxDays, setMaxDays] = useState('5');
  const [note, setNote] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const others = branches.filter((b) => b.id !== branchId);
  const toggle = (id: string) => setTargets((t) => (t.includes(id) ? t.filter((x) => x !== id) : [...t, id]));
  const filled = rows.filter((r) => r.minQty && r.maxQty);
  const reload = () => api<ParRow[]>(`/admin/supply/par-levels/${branchId}`).then(setRows);

  /** يملأ الأصناف التي لا مستوى لها في الشاشة بقيمة واحدة (يبقى الحفظ بيد المستخدم) */
  const fillEmpty = () => {
    if (!fillMin || !fillMax || Number(fillMax) < Number(fillMin)) { setError('اكتب حدًا أدنى وحدًا أعلى لا يقل عن الأدنى'); return; }
    setError(null); setSaved(false);
    setRows(rows.map((r) => (r.minQty && r.maxQty ? r : { ...r, minQty: fillMin, maxQty: fillMax })));
  };
  const run = async (fn: () => Promise<string>) => {
    setError(null); setNote(null); setWorking(true);
    try { setNote(await fn()); await reload(); } catch (e) { setError((e as Error).message); } finally { setWorking(false); }
  };
  const copyTo = () => run(async () => {
    const r = await post<{ branches: number; written: number }>('/admin/supply/par-levels/bulk', {
      branchIds: targets, overwrite,
      rows: filled.map((x) => ({ itemId: x.id, minQty: x.minQty, maxQty: x.maxQty })),
    });
    return `نُسخ ${filled.length} صنف إلى ${r.branches} فرع (${r.written} مستوى جديدًا أو محدَّثًا)`;
  });
  const fromUsage = () => run(async () => {
    const r = await post<{ branches: number; written: number; noUse: number }>('/admin/supply/par-levels/auto', {
      branchIds: targets, overwrite, minDays: Number(minDays), maxDays: Number(maxDays),
    });
    return `حُسبت المستويات لـ ${r.branches} فرع (${r.written} مستوى). ${r.noUse} صنف بلا استهلاك في آخر 28 يومًا تُرك كما هو`;
  });

  return (
    <div className="card">
      <div className="row-2">
        <label>الفرع
          <select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
        <p className="muted small">إذا نزل الرصيد مع ما في الطريق عن الحد الأدنى، يُقترح طلب يكمّله للحد الأعلى. الكميات بالوحدة الأساسية.</p>
      </div>
      <div className="table-scroll">
        <table>
          <thead><tr><th>الصنف</th><th>الحد الأدنى</th><th>الحد الأعلى</th><th>وحدة التخزين</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{r.name}</td>
                <td className="nowrap"><input dir="ltr" className="narrow" inputMode="decimal" aria-label={`الحد الأدنى ${r.name}`} value={r.minQty ?? ''} onChange={(e) => set(r.id, { minQty: num(e.target.value) })} /> {r.baseUnit}</td>
                <td className="nowrap"><input dir="ltr" className="narrow" inputMode="decimal" aria-label={`الحد الأعلى ${r.name}`} value={r.maxQty ?? ''} onChange={(e) => set(r.id, { maxQty: num(e.target.value) })} /> {r.baseUnit}</td>
                <td className="muted small">{r.storageUnit ? `${r.storageUnit} = ${Number(r.storageFactor)} ${r.baseUnit}` : '—'}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={4} className="muted">لا أصناف تُورَّد من المستودع</td></tr>}
          </tbody>
        </table>
      </div>
      <ErrorBox error={error} />
      <div className="row-inline">
        <button className="btn primary" disabled={!branchId} onClick={async () => {
          setError(null);
          try {
            setRows(await put<ParRow[]>(`/admin/supply/par-levels/${branchId}`, { rows: rows.map((r) => ({ itemId: r.id, minQty: r.minQty || null, maxQty: r.maxQty || null })) }));
            setSaved(true);
          } catch (e) { setError((e as Error).message); }
        }}>حفظ المستويات</button>
        {saved && <span className="muted small">حُفظ ✓</span>}
      </div>

      <hr />
      <h3>ضبط جماعي (بدل فرع فرع)</h3>
      <p className="muted small">
        الخطوة 1: املأ هذا الفرع (يدويًا، أو قيمة واحدة للفارغ، ثم «حفظ»). الخطوة 2: اختر فروعًا أخرى وطبّق عليها دفعة واحدة، أو دع النظام يحسب لكل فرع حسب استهلاكه الفعلي.
      </p>
      <div className="row-inline">
        <span className="small">قيمة واحدة للأصناف الفارغة:</span>
        <input dir="ltr" className="narrow" inputMode="decimal" placeholder="أدنى" aria-label="أدنى للفارغ" value={fillMin} onChange={(e) => setFillMin(num(e.target.value))} />
        <input dir="ltr" className="narrow" inputMode="decimal" placeholder="أعلى" aria-label="أعلى للفارغ" value={fillMax} onChange={(e) => setFillMax(num(e.target.value))} />
        <button className="btn" onClick={fillEmpty}>املأ الفارغ</button>
      </div>
      <fieldset className="row-inline" style={{ border: 0, padding: 0, flexWrap: 'wrap' }}>
        <legend className="small">طبّق على الفروع:</legend>
        {others.map((b) => (
          <label key={b.id} className="small nowrap">
            <input type="checkbox" checked={targets.includes(b.id)} onChange={() => toggle(b.id)} /> {b.name}
          </label>
        ))}
        {others.length > 1 && (
          <button className="btn" type="button" onClick={() => setTargets(targets.length === others.length ? [] : others.map((b) => b.id))}>
            {targets.length === others.length ? 'إلغاء الكل' : 'اختيار الكل'}
          </button>
        )}
        {!others.length && <span className="muted small">لا فروع أخرى</span>}
      </fieldset>
      <label className="small"><input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} /> استبدال ما ضُبط يدويًا في تلك الفروع (وإلا يُملأ الفراغ فقط)</label>
      <div className="row-inline">
        <button className="btn" disabled={working || !targets.length || !filled.length} onClick={copyTo}>
          نسخ مستويات هذا الفرع ({filled.length} صنف) إلى {targets.length} فرع
        </button>
      </div>
      <div className="row-inline">
        <span className="small">أو احسبها من الاستهلاك: الأدنى =</span>
        <input dir="ltr" className="narrow" inputMode="decimal" aria-label="أيام الحد الأدنى" value={minDays} onChange={(e) => setMinDays(num(e.target.value))} />
        <span className="small">يوم، الأعلى =</span>
        <input dir="ltr" className="narrow" inputMode="decimal" aria-label="أيام الحد الأعلى" value={maxDays} onChange={(e) => setMaxDays(num(e.target.value))} />
        <span className="small">يوم من استهلاك كل فرع</span>
        <button className="btn" disabled={working || !targets.length} onClick={fromUsage}>احسب وطبّق على {targets.length} فرع</button>
      </div>
      {note && <p className="small" role="status">{note}</p>}
    </div>
  );
}

interface PriceList { id: string; name: string; franchiseeId: string | null; validFrom: string; isActive: boolean; _count?: { prices: number }; prices?: { itemId: string; unitPrice: string }[] }
interface ListForm { id?: string; name: string; franchiseeId: string; validFrom: string; isActive: boolean; prices: Record<string, string> }

/** السعر يُدخل بالريال لكل وحدة تخزين (كرتون)، ويُحفظ بالهللة لكل وحدة أساسية */
const packOf = (i: InvItem) => (i.storageUnit ? { unit: i.storageUnit, factor: Number(i.storageFactor) || 1 } : { unit: i.baseUnit, factor: 1 });

function PricesTab() {
  const [lists, setLists] = useState<PriceList[]>([]);
  const [items, setItems] = useState<InvItem[]>([]);
  const [franchisees, setFranchisees] = useState<Franchisee[]>([]);
  const [form, setForm] = useState<ListForm | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [l, i, f] = await Promise.all([
        api<PriceList[]>('/admin/supply/price-lists'), api<InvItem[]>('/admin/inventory/items'), api<Franchisee[]>('/admin/franchisees'),
      ]);
      setLists(l); setItems(i.filter((x) => x.isActive && x.supplyMode !== 'SUPPLIER')); setFranchisees(f);
    } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const open = async (l?: PriceList) => {
    setError(null);
    if (!l) return setForm({ name: '', franchiseeId: '', validFrom: today(), isActive: true, prices: {} });
    const full = await api<PriceList>(`/admin/supply/price-lists/${l.id}`);
    setForm({
      id: l.id, name: full.name, franchiseeId: full.franchiseeId ?? '', validFrom: full.validFrom.slice(0, 10), isActive: full.isActive,
      prices: Object.fromEntries((full.prices ?? []).map((p) => {
        const it = items.find((i) => i.id === p.itemId);
        return [p.itemId, it ? String(+((Number(p.unitPrice) * packOf(it).factor) / 100).toFixed(4)) : ''];
      })),
    });
  };

  async function save() {
    if (!form) return;
    setBusy(true); setError(null);
    try {
      const body = {
        name: form.name, franchiseeId: form.franchiseeId || null, validFrom: form.validFrom, isActive: form.isActive,
        prices: Object.entries(form.prices).filter(([, v]) => Number(v) > 0).map(([itemId, v]) => {
          const it = items.find((i) => i.id === itemId)!;
          return { itemId, unitPrice: ((Number(v) * 100) / packOf(it).factor).toFixed(6) };
        }),
      };
      if (form.id) await put(`/admin/supply/price-lists/${form.id}`, body);
      else await post('/admin/supply/price-lists', body);
      setForm(null);
      await load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const fname = (id: string | null) => (id ? franchisees.find((f) => f.id === id)?.name ?? '' : 'كل شركات الامتياز');

  return (
    <>
      <div className="row-between">
        <p className="muted small">السعر الساري للطلب: قائمة شركة الامتياز إن وُجدت، وإلا القائمة العامة؛ الأحدث تاريخ سريان. يُثبَّت السعر في الفاتورة عند الصرف.</p>
        <button className="btn primary" onClick={() => open()}>+ قائمة أسعار</button>
      </div>
      <ErrorBox error={form ? null : error} />
      <div className="card">
        <table>
          <thead><tr><th>القائمة</th><th>تسري على</th><th>من تاريخ</th><th>الأصناف</th><th>الحالة</th></tr></thead>
          <tbody>
            {lists.map((l) => (
              <tr key={l.id} className="clickable" onClick={() => open(l)}>
                <td>{l.name}</td><td>{fname(l.franchiseeId)}</td><td className="small">{l.validFrom.slice(0, 10)}</td>
                <td>{l._count?.prices ?? 0}</td>
                <td><span className={`badge ${l.isActive ? 'b-ok' : ''}`}>{l.isActive ? 'سارية' : 'موقوفة'}</span></td>
              </tr>
            ))}
            {!lists.length && <tr><td colSpan={5} className="muted">لا قوائم أسعار. طلبات الامتياز تحتاج سعرًا لكل صنف قبل مراجعتها.</td></tr>}
          </tbody>
        </table>
      </div>

      {form && (
        <Modal size="wide" title={form.id ? 'قائمة أسعار التوريد' : 'قائمة أسعار جديدة'} onClose={() => setForm(null)}
          footer={<>
            <ErrorBox error={error} />
            <button className="btn" onClick={() => setForm(null)}>إلغاء</button>
            <button className="btn primary" disabled={busy || !form.name.trim()} onClick={save}>حفظ</button>
          </>}>
          <div className="fields">
            <div className="row-2">
              <label>الاسم<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
              <label>تسري على
                <select value={form.franchiseeId} onChange={(e) => setForm({ ...form, franchiseeId: e.target.value })}>
                  <option value="">كل شركات الامتياز (عامة)</option>
                  {franchisees.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </label>
            </div>
            <div className="row-2">
              <label>تسري من<input type="date" value={form.validFrom} onChange={(e) => setForm({ ...form, validFrom: e.target.value })} /></label>
              <label className="inline check"><input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} /> سارية</label>
            </div>
          </div>
          <div className="table-scroll">
            <table>
              <thead><tr><th>الصنف</th><th>السعر قبل الضريبة (ر.س)</th></tr></thead>
              <tbody>
                {items.map((i) => {
                  const p = packOf(i);
                  return (
                    <tr key={i.id}>
                      <td>{i.name}</td>
                      <td className="nowrap">
                        <input dir="ltr" className="narrow" inputMode="decimal" aria-label={`سعر ${i.name}`} value={form.prices[i.id] ?? ''}
                          onChange={(e) => setForm({ ...form, prices: { ...form.prices, [i.id]: e.target.value.replace(/[^\d.]/g, '') } })} /> لكل {p.unit}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Modal>
      )}
    </>
  );
}

interface Vehicle { id: string; name: string; plate: string | null; isActive: boolean }

/** سيارات التوزيع: سيارة المنشأة أو ناقل خارجي باسمه، تُختار عند تخطيط الرحلة */
function VehiclesTab() {
  const [rows, setRows] = useState<Vehicle[]>([]);
  const [edit, setEdit] = useState<{ id?: string; name: string; plate: string; isActive: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<Vehicle[]>('/admin/supply/vehicles').then(setRows).catch((e) => setError((e as Error).message)), []);
  useEffect(() => { load(); }, [load]);

  async function save() {
    if (!edit) return;
    setError(null);
    try {
      const body = { name: edit.name, plate: edit.plate || undefined, isActive: edit.isActive };
      if (edit.id) await put(`/admin/supply/vehicles/${edit.id}`, body);
      else await post('/admin/supply/vehicles', body);
      setEdit(null);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="card">
      <div className="row-inline" style={{ justifyContent: 'space-between' }}>
        <p className="muted small" style={{ margin: 0 }}>السيارة تُختار في الرحلة اليومية. شركة نقل خارجية تُضاف باسمها كسيارة.</p>
        <button className="btn primary" onClick={() => { setError(null); setEdit({ name: '', plate: '', isActive: true }); }}>+ سيارة</button>
      </div>
      <ErrorBox error={edit ? null : error} />
      <table>
        <thead><tr><th>السيارة</th><th>اللوحة</th><th>الحالة</th><th></th></tr></thead>
        <tbody>
          {rows.map((v) => (
            <tr key={v.id} className={v.isActive ? '' : 'dim'}>
              <td>{v.name}</td>
              <td className="mono">{v.plate ?? '—'}</td>
              <td>{v.isActive ? <span className="badge b-ok">تعمل</span> : <span className="badge">موقوفة</span>}</td>
              <td><button className="btn small" onClick={() => { setError(null); setEdit({ id: v.id, name: v.name, plate: v.plate ?? '', isActive: v.isActive }); }}>تعديل</button></td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={4} className="muted">لا سيارات بعد</td></tr>}
        </tbody>
      </table>
      {edit && (
        <Modal title={edit.id ? 'تعديل سيارة' : 'سيارة جديدة'} onClose={() => setEdit(null)} footer={<>
          <button className="btn" onClick={() => setEdit(null)}>إلغاء</button>
          <button className="btn primary" onClick={save}>حفظ</button>
        </>}>
          <div className="fields">
            <label>الاسم *<input value={edit.name} placeholder="سيارة التوزيع 1" onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
            <label>اللوحة<input value={edit.plate} onChange={(e) => setEdit({ ...edit, plate: e.target.value })} /></label>
            <label className="check"><input type="checkbox" checked={edit.isActive} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} /> تعمل</label>
            <ErrorBox error={error} />
          </div>
        </Modal>
      )}
    </div>
  );
}
