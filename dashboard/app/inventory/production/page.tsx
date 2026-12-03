'use client';
import { BranchPicker } from '../../../components/SearchSelect';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../../components/Shell';
import { KpiTile } from '../../../components/charts';
import { api, Branch, del, post, sar } from '../../../lib/api';
import { InvItem, qtyLabel, today, unitCostLabel } from '../../../lib/inventory';
import { lastDays, usePaged } from '../../../lib/paged';
import { MoreRows, WindowBar } from '../../../components/ListWindow';

interface OrderLine { id: string; itemId: string; quantity: string; standardQty: string | null; value: number }
interface Order {
  id: string; number: string; branchId: string; date: string; status: 'DRAFT' | 'POSTED' | 'CANCELLED';
  outputItemId: string; plannedQty: string | null; outputQty: string | null; extraCost: number; totalValue: number;
  standardCost: number | null; reason: string | null; parentId: string | null;
  yieldPct: number | null; unitCost: string | null; variance: number | null; lines: OrderLine[];
}
interface Avail {
  lineId: string; itemId: string; name: string; baseUnit: string; type: 'RAW' | 'PREPARED'; canProduce: boolean;
  required: string; onHand: string; shortage: string; unitCost: string; estCost: number;
}
interface Report {
  totals: { orders: number; cost: number; variance: number; extraCost: number };
  byOutput: { itemId: string; name: string; baseUnit: string; orders: number; planned: string; actual: string; yieldPct: number | null; cost: number; unitCost: string | null; standard: number; variance: number }[];
  byInput: { itemId: string; name: string; baseUnit: string; standard: string; actual: string; diff: string; diffPct: number | null; value: number; diffValue: number }[];
  orders: Order[];
}

const n = (v: string | number | null | undefined) => Number(v ?? 0);
const fix = (v: number) => String(+v.toFixed(4));
const h = (sarText: string) => Math.round(Number(sarText || 0) * 100);
const monthStart = () => `${today().slice(0, 8)}01`;

function YieldBadge({ pct }: { pct: number | null }) {
  if (pct == null) return <span className="faint">—</span>;
  const cls = pct >= 98 ? 'b-ok' : pct >= 90 ? 'b-warn' : 'b-err';
  return <span className={`badge ${cls}`}>{pct.toFixed(1)}%</span>;
}
function VarianceCell({ v }: { v: number | null }) {
  if (v == null) return <span className="faint">—</span>;
  if (!v) return <span className="muted">0.00</span>;
  // موجب = تكلفة فعلية أعلى من القياسية (غير مرغوب)
  return <span className={v > 0 ? 'neg' : 'pos'}>{v > 0 ? '▲ ' : '▼ '}{sar(Math.abs(v))}</span>;
}

export default function ProductionPage() {
  const [tab, setTab] = useState<'orders' | 'report'>('orders');
  const [status, setStatus] = useState<'' | 'DRAFT' | 'POSTED'>('');
  const [items, setItems] = useState<InvItem[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [plan, setPlan] = useState<{ branchId: string; date: string; outputItemId: string; plannedQty: string; reason: string } | null>(null);
  const [complete, setComplete] = useState<Order | null>(null);
  const [view, setView] = useState<Order | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // الأوامر بالفترة والفرع وعلى دفعات؛ «قيد التنفيذ» تُعرض كلها مهما قدمت
  const [win, setWin] = useState(lastDays(30));
  const list = usePaged<Order>(`/admin/inventory/production/orders${status ? `?status=${status}` : ''}`, status === 'DRAFT' ? { branchId: win.branchId } : win);
  const orders = list.rows;
  const load = list.reload;
  const loadRefs = useCallback(async () => {
    try {
      const [i, b] = await Promise.all([api<InvItem[]>('/admin/inventory/items'), api<Branch[]>('/admin/branches')]);
      setItems(i); setBranches(b);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { loadRefs(); }, [loadRefs]);

  const item = (id: string) => items.find((i) => i.id === id);
  const bname = (id: string) => branches.find((b) => b.id === id)?.name ?? '';
  const producible = items.filter((i) => i.isActive && i.type === 'PREPARED');
  const drafts = orders.filter((o) => o.status === 'DRAFT').length;

  async function createPlan() {
    if (!plan) return;
    setBusy(true);
    setError(null);
    try {
      const o = await post<Order>('/admin/inventory/production/orders', { ...plan, reason: plan.reason || undefined });
      setPlan(null);
      await load();
      setComplete(o);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell title="التصنيع"
      actions={<button className="btn primary" disabled={!producible.length || !branches.length}
        onClick={() => setPlan({ branchId: branches[0]?.id ?? '', date: today(), outputItemId: '', plannedQty: '', reason: '' })}>+ أمر تصنيع</button>}>
      <div className="tabs" role="tablist">
        <button className={`tab ${tab === 'orders' ? 'on' : ''}`} onClick={() => setTab('orders')}>أوامر التصنيع{drafts ? ` (${drafts} قيد التنفيذ)` : ''}</button>
        <button className={`tab ${tab === 'report' ? 'on' : ''}`} onClick={() => setTab('report')}>تقرير الإنتاج والانحرافات</button>
      </div>
      <ErrorBox error={plan || complete ? null : error ?? list.error} />
      {!producible.length && (
        <div className="warn-box">لا توجد أصناف مُحضّرة. أضف صنفًا من نوع "صنف مُحضّر" مع وصفة تصنيعه من صفحة أصناف المخزون.</div>
      )}

      {tab === 'orders' && (
        <>
          <div className="toolbar">
            <div className="seg">
              {([['', 'الكل'], ['DRAFT', 'قيد التنفيذ'], ['POSTED', 'مكتملة']] as const).map(([v, l]) => (
                <button key={v} className={`btn small ${status === v ? 'on' : ''}`} onClick={() => setStatus(v)}>{l}</button>
              ))}
            </div>
            <WindowBar win={win} onChange={setWin} branches={branches} noDates={status === 'DRAFT'} />
            <span className="faint small">الدورة: تخطيط ← فحص توفر المكونات ← الإنتاج ← إدخال الاستهلاك والناتج الفعلي ← الترحيل بالتكلفة الفعلية</span>
          </div>
          <div className="card">
            <table>
              <thead><tr><th>الأمر</th><th>الصنف المنتج</th><th>الناتج: فعلي / مخطط</th><th>الإنتاجية</th><th>التكلفة</th><th>الانحراف عن القياسي</th><th>الحالة</th><th></th></tr></thead>
              <tbody>
                {orders.map((o) => {
                  const it = item(o.outputItemId);
                  const parent = o.parentId ? orders.find((x) => x.id === o.parentId) : null;
                  return (
                    <tr key={o.id}>
                      <td><code dir="ltr">{o.number}</code><div className="faint small nowrap">{o.date.slice(0, 10)} · {bname(o.branchId)}</div></td>
                      <td><strong>{it?.name}</strong>{parent && <div className="faint small">مكوّن لأمر {parent.number}</div>}{o.reason && !parent && <div className="faint small">{o.reason}</div>}</td>
                      <td className="small nowrap">{o.status === 'POSTED' ? <><strong>{qtyLabel(o.outputQty ?? 0, it?.baseUnit ?? '')}</strong> / </> : ''}{qtyLabel(o.plannedQty ?? 0, it?.baseUnit ?? '')}</td>
                      <td><YieldBadge pct={o.yieldPct} /></td>
                      <td className="nowrap">{o.status === 'POSTED' ? sar(o.totalValue) : '—'}{o.unitCost && <div className="faint small">{unitCostLabel(o.unitCost, it?.baseUnit ?? '')}</div>}</td>
                      <td><VarianceCell v={o.variance} /></td>
                      <td><span className={`badge ${o.status === 'POSTED' ? 'b-ok' : 'b-wait'}`}>{o.status === 'POSTED' ? 'مكتمل' : 'قيد التنفيذ'}</span></td>
                      <td className="row-actions">
                        {o.status === 'DRAFT' ? (
                          <>
                            <button className="btn small primary" onClick={() => setComplete(o)}>تنفيذ وإكمال</button>
                            <button className="btn ghost small" onClick={() => confirm('حذف أمر التصنيع؟') && del(`/admin/inventory/production/orders/${o.id}`).then(load).catch((e) => setError(e.message))}>حذف</button>
                          </>
                        ) : <button className="btn small" onClick={() => setView(o)}>عرض</button>}
                      </td>
                    </tr>
                  );
                })}
                {!orders.length && <tr><td colSpan={8} className="empty">لا توجد أوامر تصنيع في هذه الفترة — ابدأ بزر "+ أمر تصنيع"</td></tr>}
              </tbody>
            </table>
            <MoreRows shown={orders.length} hasMore={list.hasMore} loading={list.loading} onMore={list.more} />
          </div>
        </>
      )}

      {tab === 'report' && <ReportTab branches={branches} />}

      {/* ───── تخطيط أمر جديد ───── */}
      {plan && (() => {
        const it = item(plan.outputItemId);
        const r = it?.productionRecipe;
        const scale = r && n(r.outputQty) ? n(plan.plannedQty) / n(r.outputQty) : 0;
        const lines = r ? r.lines.map((l) => {
          const x = item(l.itemId)!;
          const req = n(l.quantity) * scale;
          const onHand = n(x?.levels.find((lv) => lv.branchId === plan.branchId)?.quantity);
          return { x, req, onHand, short: Math.max(0, req - onHand), cost: req * n(x?.avgCost) };
        }) : [];
        const est = lines.reduce((s, l) => s + l.cost, 0);
        return (
          <Modal size="wide" title="تخطيط أمر تصنيع" onClose={() => setPlan(null)}
            footer={<>
              <ErrorBox error={error} />
              <button className="btn" onClick={() => setPlan(null)}>إلغاء</button>
              <button className="btn primary" disabled={busy || !r || !(n(plan.plannedQty) > 0)} onClick={createPlan}>إنشاء الأمر</button>
            </>}>
            <div className="row-4">
              <label>الصنف المُنتج *
                <select value={plan.outputItemId} onChange={(e) => setPlan({ ...plan, outputItemId: e.target.value, plannedQty: plan.plannedQty || item(e.target.value)?.productionRecipe?.outputQty || '' })}>
                  <option value="">— اختر —</option>
                  {producible.map((i) => <option key={i.id} value={i.id} disabled={!i.productionRecipe}>{i.name}{i.productionRecipe ? '' : ' (بدون وصفة)'}</option>)}
                </select>
              </label>
              <label>الكمية المخططة {it ? `(${it.baseUnit})` : ''}
                <input dir="ltr" inputMode="decimal" value={plan.plannedQty} onChange={(e) => setPlan({ ...plan, plannedQty: e.target.value })} />
              </label>
              <label>المطبخ / الفرع
                <BranchPicker branches={branches} value={plan.branchId} onChange={(v) => setPlan({ ...plan, branchId: v })} />
              </label>
              <label>تاريخ الإنتاج<input type="date" value={plan.date} onChange={(e) => setPlan({ ...plan, date: e.target.value })} /></label>
            </div>
            <label className="mt">ملاحظات<input value={plan.reason} placeholder="مثل: إنتاج الصباح، طلبية فرع العليا" onChange={(e) => setPlan({ ...plan, reason: e.target.value })} /></label>
            {r && (
              <>
                <h3>المكونات القياسية حسب الوصفة {r && <span className="faint small">(الوصفة: {qtyLabel(r.outputQty, it!.baseUnit)} ← {lines.length} مكوّن)</span>}</h3>
                <table className="lines-table">
                  <thead><tr><th>المكوّن</th><th>المطلوب</th><th>المتوفر في الفرع</th><th>النقص</th><th>التكلفة التقديرية</th></tr></thead>
                  <tbody>
                    {lines.map((l) => (
                      <tr key={l.x.id}>
                        <td>{l.x.name}{l.x.type === 'PREPARED' && <span className="badge b-wait">مُحضّر</span>}</td>
                        <td>{qtyLabel(fix(l.req), l.x.baseUnit)}</td>
                        <td className={l.short ? 'neg' : ''}>{qtyLabel(fix(l.onHand), l.x.baseUnit)}</td>
                        <td>{l.short ? <span className="badge b-err">{qtyLabel(fix(l.short), l.x.baseUnit)}</span> : <span className="badge b-ok">متوفر</span>}</td>
                        <td>{sar(Math.round(l.cost))}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot><tr><td>التكلفة التقديرية</td><td /><td /><td /><td>{sar(Math.round(est))}</td></tr></tfoot>
                </table>
                {n(plan.plannedQty) > 0 && <p className="muted small">تكلفة الوحدة التقديرية: {unitCostLabel(est / n(plan.plannedQty), it!.baseUnit)}. المكونات المحضّرة الناقصة يمكن إنشاء أوامر تصنيع لها من شاشة التنفيذ.</p>}
              </>
            )}
          </Modal>
        );
      })()}

      {complete && (
        <CompleteModal order={complete} items={items} branchName={bname(complete.branchId)}
          onClose={() => setComplete(null)}
          onSubOrder={async () => { await load(); }}
          onDone={async (o) => { setComplete(null); await load(); setView(o); }} />
      )}

      {view && <ViewModal order={view} items={items} branchName={bname(view.branchId)} onClose={() => setView(null)} />}
    </Shell>
  );
}

// ═════════════ التنفيذ والإكمال ═════════════

function CompleteModal({ order, items, branchName, onClose, onDone, onSubOrder }: {
  order: Order; items: InvItem[]; branchName: string; onClose: () => void; onDone: (o: Order) => void; onSubOrder: () => Promise<void>;
}) {
  const out = items.find((i) => i.id === order.outputItemId);
  const [avail, setAvail] = useState<Avail[] | null>(null);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [extra, setExtra] = useState<{ itemId: string; quantity: string }[]>([]);
  const [outputQty, setOutputQty] = useState(order.plannedQty ?? '');
  const [extraCost, setExtraCost] = useState(order.extraCost ? String(order.extraCost / 100) : '');
  const [reason, setReason] = useState(order.reason ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const loadAvail = useCallback(async () => {
    try {
      const a = await api<Avail[]>(`/admin/inventory/production/orders/${order.id}/availability`);
      setAvail(a);
      setQty((q) => Object.fromEntries(a.map((x) => [x.itemId, q[x.itemId] ?? String(+n(x.required).toFixed(4))])));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [order.id]);
  useEffect(() => { loadAvail(); }, [loadAvail]);

  const std = (itemId: string) => n(order.lines.find((l) => l.itemId === itemId)?.standardQty);
  const ratio = order.plannedQty && n(order.plannedQty) ? n(outputQty) / n(order.plannedQty) : 1;
  const rows = (avail ?? []).map((a) => {
    const actual = n(qty[a.itemId]);
    const stdForActual = std(a.itemId) * ratio;
    return { ...a, actual, stdForActual, diff: actual - stdForActual, cost: actual * n(a.unitCost), over: actual > n(a.onHand) };
  });
  const extraRows = extra.map((e) => {
    const it = items.find((i) => i.id === e.itemId);
    const onHand = n(it?.levels.find((l) => l.branchId === order.branchId)?.quantity);
    return { ...e, it, cost: n(e.quantity) * n(it?.avgCost), over: n(e.quantity) > onHand };
  });
  const estCost = rows.reduce((s, r) => s + r.cost, 0) + extraRows.reduce((s, r) => s + r.cost, 0) + h(extraCost);
  const stdCost = rows.reduce((s, r) => s + r.stdForActual * n(r.unitCost), 0) + h(extraCost);
  const yieldPct = order.plannedQty && n(order.plannedQty) ? (n(outputQty) / n(order.plannedQty)) * 100 : null;
  const shortages = [...rows.filter((r) => r.over), ...extraRows.filter((r) => r.over)].length;

  async function subOrder(itemId: string) {
    setBusy(true);
    setError(null);
    try {
      const o = await post<Order>(`/admin/inventory/production/orders/${order.id}/sub-order/${itemId}`, {});
      setMsg(`أُنشئ أمر التصنيع ${o.number} للمكوّن — نفّذه وأكمله أولًا ثم عد لهذا الأمر.`);
      await onSubOrder();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const o = await post<Order>(`/admin/inventory/production/orders/${order.id}/complete`, {
        outputQty, extraCost: h(extraCost), reason: reason || undefined,
        lines: [
          ...rows.map((r) => ({ itemId: r.itemId, quantity: String(r.actual || 0) })),
          ...extra.filter((e) => e.itemId && n(e.quantity) > 0),
        ],
      });
      onDone(o);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal size="wide" exportName={`أمر تصنيع ${order.number}`} title={`تنفيذ أمر التصنيع ${order.number} — ${out?.name ?? ''}`} onClose={onClose}
      footer={<>
        <ErrorBox error={error} />
        <button className="btn" onClick={onClose}>إغلاق (يبقى قيد التنفيذ)</button>
        <button className="btn primary" disabled={busy || !avail || !(n(outputQty) > 0)}
          onClick={() => confirm(`إكمال الأمر وترحيله؟\nسيُخصم الاستهلاك الفعلي من مخزون ${branchName} ويُضاف ${qtyLabel(outputQty, out?.baseUnit ?? '')} من ${out?.name}.`) && submit()}>
          إكمال وترحيل
        </button>
      </>}>
      {msg && <div className="ok-box">{msg}</div>}
      {shortages > 0 && <div className="warn-box">⚠ {shortages} مكوّن الكمية المستهلكة منه أكبر من رصيد الفرع — سيصبح رصيده سالبًا. أدخل المشتريات أو صنّع المكونات الناقصة أولًا إن أمكن.</div>}

      <div className="row-4">
        <label>الكمية الفعلية المنتجة ({out?.baseUnit}) *
          <input dir="ltr" inputMode="decimal" value={outputQty} onChange={(e) => setOutputQty(e.target.value)} />
        </label>
        <label>المخطط<input disabled value={qtyLabel(order.plannedQty ?? 0, out?.baseUnit ?? '')} /></label>
        <label>تكاليف إضافية — عمالة، غاز، تغليف (ر.س)
          <input dir="ltr" inputMode="decimal" value={extraCost} onChange={(e) => setExtraCost(e.target.value)} />
        </label>
        <label>ملاحظات<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      </div>

      <h3>الاستهلاك الفعلي للمكونات <span className="faint small">— القياسي مُعدّل حسب الكمية الفعلية المنتجة</span></h3>
      {!avail ? <div className="empty">جارٍ فحص التوفر…</div> : (
        <table className="lines-table">
          <thead><tr><th>المكوّن</th><th>القياسي</th><th>المتوفر</th><th>المستهلك فعليًا</th><th>الفرق</th><th>تكلفة الوحدة</th><th>التكلفة</th><th></th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.itemId}>
                <td>{r.name}{r.type === 'PREPARED' && <span className="badge b-wait">مُحضّر</span>}</td>
                <td className="calc">{qtyLabel(fix(r.stdForActual), r.baseUnit)}</td>
                <td className={`calc ${r.over ? 'neg' : ''}`}>{qtyLabel(fix(n(r.onHand)), r.baseUnit)}</td>
                <td className="nowrap"><input dir="ltr" className="narrow" inputMode="decimal" value={qty[r.itemId] ?? ''} onChange={(e) => setQty({ ...qty, [r.itemId]: e.target.value })} /> {r.baseUnit}</td>
                <td className={`calc ${Math.abs(r.diff) < 1e-6 ? '' : r.diff > 0 ? 'neg' : 'pos'}`}>
                  {Math.abs(r.diff) < 1e-6 ? '—' : `${r.diff > 0 ? '+' : ''}${fix(r.diff)}${r.stdForActual ? ` (${((r.diff / r.stdForActual) * 100).toFixed(1)}%)` : ''}`}
                </td>
                <td className="calc small">{unitCostLabel(r.unitCost, r.baseUnit)}</td>
                <td className="calc"><strong>{sar(Math.round(r.cost))}</strong></td>
                <td>{r.over && r.canProduce && <button className="btn small" disabled={busy} onClick={() => subOrder(r.itemId)}>تصنيع النقص</button>}</td>
              </tr>
            ))}
            {extraRows.map((e, i) => (
              <tr key={`x${i}`}>
                <td>
                  <select className="item-select" value={e.itemId} onChange={(ev) => setExtra(extra.map((x, j) => (j === i ? { ...x, itemId: ev.target.value } : x)))}>
                    <option value="">— مكوّن إضافي —</option>
                    {items.filter((x) => x.isActive && x.id !== order.outputItemId && !rows.some((r) => r.itemId === x.id)).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </select>
                </td>
                <td className="calc faint">خارج الوصفة</td>
                <td className={`calc ${e.over ? 'neg' : ''}`}>{e.it ? qtyLabel(fix(n(e.it.levels.find((l) => l.branchId === order.branchId)?.quantity)), e.it.baseUnit) : ''}</td>
                <td className="nowrap"><input dir="ltr" className="narrow" inputMode="decimal" value={e.quantity} onChange={(ev) => setExtra(extra.map((x, j) => (j === i ? { ...x, quantity: ev.target.value } : x)))} /> {e.it?.baseUnit}</td>
                <td className="calc neg">{e.quantity ? `+${e.quantity}` : ''}</td>
                <td className="calc small">{e.it ? unitCostLabel(e.it.avgCost, e.it.baseUnit) : ''}</td>
                <td className="calc"><strong>{sar(Math.round(e.cost))}</strong></td>
                <td><button className="btn ghost small" aria-label="حذف" onClick={() => setExtra(extra.filter((_, j) => j !== i))}>✕</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <button className="btn small add-line" onClick={() => setExtra([...extra, { itemId: '', quantity: '' }])}>+ مكوّن خارج الوصفة</button>

      <section className="kpis mt">
        <KpiTile label="التكلفة الفعلية التقديرية" value={sar(Math.round(estCost))} />
        <KpiTile label="تكلفة الوحدة" value={n(outputQty) > 0 ? unitCostLabel(estCost / n(outputQty), out?.baseUnit ?? '') : '—'} />
        <KpiTile label="الإنتاجية (الفعلي ÷ المخطط)" value={yieldPct != null ? `${yieldPct.toFixed(1)}%` : '—'} warn={yieldPct != null && yieldPct < 95} />
        <KpiTile label="الانحراف عن التكلفة القياسية" value={sar(Math.round(estCost - stdCost))} warn={estCost - stdCost > 0} hint="موجب = استهلاك أعلى من الوصفة" />
      </section>
      <p className="faint small">الأرقام تقديرية بمتوسط التكلفة الحالي؛ التكلفة المعتمدة تُحسب عند الترحيل. الانحراف الموجب يعني استهلاكًا أعلى من الوصفة لنفس الناتج.</p>
    </Modal>
  );
}

function ViewModal({ order, items, branchName, onClose }: { order: Order; items: InvItem[]; branchName: string; onClose: () => void }) {
  const out = items.find((i) => i.id === order.outputItemId);
  const ratio = order.plannedQty && n(order.plannedQty) ? n(order.outputQty) / n(order.plannedQty) : 1;
  return (
    <Modal size="wide" exportName={`أمر تصنيع ${order.number}`} title={`أمر التصنيع ${order.number} — ${out?.name ?? ''}`} onClose={onClose}
      footer={<button className="btn" onClick={onClose}>إغلاق</button>}>
      <section className="kpis">
        <KpiTile label="الناتج الفعلي" value={qtyLabel(order.outputQty ?? 0, out?.baseUnit ?? '')} unit={`من ${qtyLabel(order.plannedQty ?? 0, out?.baseUnit ?? '')}`} />
        <KpiTile label="الإنتاجية" value={order.yieldPct != null ? `${order.yieldPct.toFixed(1)}%` : '—'} warn={(order.yieldPct ?? 100) < 95} />
        <KpiTile label="التكلفة الفعلية" value={sar(order.totalValue)} unit={order.unitCost ? unitCostLabel(order.unitCost, out?.baseUnit ?? '') : undefined} />
        <KpiTile label="الانحراف عن القياسي" value={order.variance != null ? sar(order.variance) : '—'} warn={(order.variance ?? 0) > 0} />
      </section>
      <p className="muted small mt">{branchName} · {order.date.slice(0, 10)}{order.reason ? ` · ${order.reason}` : ''}{order.extraCost ? ` · تكاليف إضافية ${sar(order.extraCost)}` : ''}</p>
      <table className="lines-table" data-export-title="المكونات">
        <thead><tr><th>المكوّن</th><th>القياسي للناتج الفعلي</th><th>المستهلك فعليًا</th><th>الفرق</th><th>التكلفة</th></tr></thead>
        <tbody>
          {order.lines.map((l) => {
            const it = items.find((i) => i.id === l.itemId);
            const std = l.standardQty ? n(l.standardQty) * ratio : null;
            const diff = std != null ? n(l.quantity) - std : n(l.quantity);
            return (
              <tr key={l.id}>
                <td>{it?.name}</td>
                <td>{std != null ? qtyLabel(fix(std), it?.baseUnit ?? '') : <span className="faint">خارج الوصفة</span>}</td>
                <td>{qtyLabel(l.quantity, it?.baseUnit ?? '')}</td>
                <td className={Math.abs(diff) < 1e-6 ? 'muted' : diff > 0 ? 'neg' : 'pos'}>{Math.abs(diff) < 1e-6 ? '—' : `${diff > 0 ? '+' : ''}${fix(diff)}`}</td>
                <td>{sar(l.value)}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot><tr><td>الإجمالي (مع التكاليف الإضافية)</td><td /><td /><td /><td>{sar(order.totalValue)}</td></tr></tfoot>
      </table>
    </Modal>
  );
}

// ═════════════ التقرير ═════════════

function ReportTab({ branches }: { branches: Branch[] }) {
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [branchId, setBranchId] = useState('');
  const [rep, setRep] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setError(null);
    const q = new URLSearchParams({ from, to, ...(branchId ? { branchId } : {}) });
    api<Report>(`/admin/inventory/reports/production?${q}`).then(setRep).catch((e) => setError(e.message));
  }, [from, to, branchId]);
  const worst = useMemo(() => rep?.byInput.filter((x) => x.diffValue > 0).slice(0, 5) ?? [], [rep]);

  return (
    <>
      <div className="toolbar">
        <label className="inline">من <input type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
        <label className="inline">إلى <input type="date" value={to} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
        <BranchPicker branches={branches} value={branchId} onChange={(v) => setBranchId(v)} allLabel="كل الفروع" />
      </div>
      <ErrorBox error={error} />
      {rep && (
        <>
          <section className="kpis">
            <KpiTile label="أوامر مكتملة" value={rep.totals.orders.toLocaleString('en-US')} />
            <KpiTile label="تكلفة الإنتاج" value={sar(rep.totals.cost)} />
            <KpiTile label="الانحراف عن القياسي" value={sar(rep.totals.variance)} warn={rep.totals.variance > 0} hint="موجب = استهلاك أعلى من الوصفات" />
            <KpiTile label="التكاليف الإضافية" value={sar(rep.totals.extraCost)} />
          </section>
          {worst.length > 0 && (
            <div className="warn-box mt">
              أعلى المكونات تجاوزًا للوصفات: {worst.map((w) => `${w.name} (+${sar(w.diffValue)})`).join(' · ')}
            </div>
          )}
          <div className="card mt">
            <h2>حسب الصنف المنتج</h2>
            <table>
              <thead><tr><th>الصنف</th><th>الأوامر</th><th>المخطط</th><th>الفعلي</th><th>الإنتاجية</th><th>التكلفة</th><th>تكلفة الوحدة</th><th>القياسي</th><th>الانحراف</th></tr></thead>
              <tbody>
                {rep.byOutput.map((o) => (
                  <tr key={o.itemId}>
                    <td><strong>{o.name}</strong></td><td>{o.orders}</td>
                    <td>{qtyLabel(o.planned, o.baseUnit)}</td><td>{qtyLabel(o.actual, o.baseUnit)}</td>
                    <td><YieldBadge pct={o.yieldPct} /></td>
                    <td>{sar(o.cost)}</td><td className="small">{o.unitCost ? unitCostLabel(o.unitCost, o.baseUnit) : '—'}</td>
                    <td>{sar(o.standard)}</td><td><VarianceCell v={o.variance} /></td>
                  </tr>
                ))}
                {!rep.byOutput.length && <tr><td colSpan={9} className="empty">لا توجد أوامر مكتملة في الفترة</td></tr>}
              </tbody>
              {rep.byOutput.length > 1 && <tfoot><tr><td>الإجمالي</td><td>{rep.totals.orders}</td><td /><td /><td /><td>{sar(rep.totals.cost)}</td><td /><td>{sar(rep.totals.cost - rep.totals.variance)}</td><td><VarianceCell v={rep.totals.variance} /></td></tr></tfoot>}
            </table>
          </div>
          <div className="card mt">
            <h2>استهلاك المكونات: القياسي مقابل الفعلي</h2>
            <table>
              <thead><tr><th>المكوّن</th><th>القياسي</th><th>الفعلي</th><th>الفرق</th><th>نسبة الفرق</th><th>قيمة الاستهلاك</th><th>قيمة الفرق</th></tr></thead>
              <tbody>
                {rep.byInput.map((x) => (
                  <tr key={x.itemId}>
                    <td>{x.name}</td><td>{qtyLabel(x.standard, x.baseUnit)}</td><td>{qtyLabel(x.actual, x.baseUnit)}</td>
                    <td className={n(x.diff) > 0 ? 'neg' : n(x.diff) < 0 ? 'pos' : 'muted'}>{n(x.diff) ? `${n(x.diff) > 0 ? '+' : ''}${fix(n(x.diff))}` : '—'}</td>
                    <td className="muted">{x.diffPct != null ? `${x.diffPct.toFixed(1)}%` : 'خارج الوصفة'}</td>
                    <td>{sar(x.value)}</td><td><VarianceCell v={x.diffValue} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="card mt">
            <h2>الأوامر المكتملة</h2>
            <table>
              <thead><tr><th>الرقم</th><th>التاريخ</th><th>المخطط</th><th>الفعلي</th><th>الإنتاجية</th><th>التكلفة</th><th>الانحراف</th></tr></thead>
              <tbody>
                {rep.orders.map((o) => {
                  const unit = rep.byOutput.find((b) => b.itemId === o.outputItemId)?.baseUnit ?? '';
                  return (
                    <tr key={o.id}><td dir="ltr"><code>{o.number}</code> <span className="small">{rep.byOutput.find((b) => b.itemId === o.outputItemId)?.name}</span></td><td className="small">{o.date.slice(0, 10)}</td>
                      <td>{qtyLabel(o.plannedQty ?? 0, unit)}</td><td>{qtyLabel(o.outputQty ?? 0, unit)}</td><td><YieldBadge pct={o.yieldPct} /></td>
                      <td>{sar(o.totalValue)}</td><td><VarianceCell v={o.variance} /></td></tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
