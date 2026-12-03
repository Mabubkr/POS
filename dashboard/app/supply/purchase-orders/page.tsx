'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../../components/Shell';
import { useFrame } from '../../../components/AppFrame';
import { api, Branch, canAny, post, sar } from '../../../lib/api';
import { InvItem, Supplier, today } from '../../../lib/inventory';
import { packLabel } from '../../../lib/supply';
import { lastDays, usePaged } from '../../../lib/paged';
import { MoreRows, WindowBar } from '../../../components/ListWindow';

type PoStatus = 'DRAFT' | 'SENT' | 'RECEIVED' | 'CLOSED' | 'CANCELLED';
const STATUS: Record<PoStatus, { label: string; cls: string }> = {
  DRAFT: { label: 'مسودة', cls: 'b-wait' },
  SENT: { label: 'بانتظار الاستلام', cls: 'b-info' },
  RECEIVED: { label: 'مستلم — بانتظار الفاتورة', cls: 'b-warn' },
  CLOSED: { label: 'مُفوتر', cls: 'b-ok' },
  CANCELLED: { label: 'ملغى', cls: '' },
};
interface PoRow { id: string; number: string; supplierName: string; deliveryDate: string; status: PoStatus; branches: number; receivedBranches: number; value: number }
interface PoLine {
  id: string; branchId: string; branchName: string; itemId: string; name: string; baseUnit: string; storageUnit: string | null; storageFactor: string;
  quantity: string; unitPrice: string; receivedQty: string | null; shortReason: string | null; expiryDate: string | null; invoiceLineId: string | null;
  purchaseUnit: string | null; purchaseFactor: string;
  receivedUnitPrice: string | null; priceStatus: PriceStatus | null; priceReason: string | null; priceDecisionNote: string | null;
}
type PriceStatus = 'APPLIED' | 'PENDING' | 'APPROVED' | 'REJECTED';
const PRICE_STATUS: Record<PriceStatus, { label: string; cls: string }> = {
  APPLIED: { label: 'طُبّق', cls: 'b-ok' },
  PENDING: { label: 'بانتظار الاعتماد', cls: 'b-warn' },
  APPROVED: { label: 'اعتُمد', cls: 'b-ok' },
  REJECTED: { label: 'رُفض — بقي سعر الأمر', cls: 'b-err' },
};
interface PendingPrice {
  lineId: string; orderId: string; orderNumber: string; supplierName: string; branchName: string; itemName: string;
  baseUnit: string; purchaseUnit: string | null; purchaseFactor: string; receivedQty: string; orderPrice: string; receivedPrice: string | null;
  impact: number; reason: string | null; receivedAt: string | null; receivedBy: string | null;
}
/** سعر الوحدة بالريال بوحدة الشراء إن وُجدت (كرتون…) وإلا الأساسية؛ السعر المخزّن هللة لكل وحدة أساسية */
function unitPriceLabel(halalaPerBase: string, baseUnit: string, purchaseUnit: string | null, purchaseFactor: string) {
  const f = purchaseUnit && Number(purchaseFactor) > 1 ? Number(purchaseFactor) : 1;
  const v = (Number(halalaPerBase) * f) / 100;
  return `${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })} ر.س / ${f > 1 ? purchaseUnit : baseUnit}`;
}
interface Po { id: string; number: string; supplierName: string; deliveryDate: string; adjustUntil: string | null; status: PoStatus; notes: string | null; canAdjust: boolean; lines: PoLine[] }

type Tab = 'OPEN' | 'RECEIVED' | 'CLOSED' | 'ALL';
const fmtDay = (d: string) => d.slice(0, 10);
const addDays = (d: string, n: number) => new Date(new Date(`${d.slice(0, 10)}T00:00:00Z`).getTime() + n * 86400_000).toISOString().slice(0, 10);

/** أوامر الشراء للفروع: المورّد يوصّل مباشرة لكل فرع (البيض والحليب الطازج)، والفروع تستلم على الآيباد */
export default function PurchaseOrdersPage() {
  const { session } = useFrame();
  const buyer = canAny(session, ['inventory.purchases']);
  const approver = canAny(session, ['inventory.purchases', 'supply.approve']);
  const [prices, setPrices] = useState<PendingPrice[]>([]);
  const [tab, setTab] = useState<Tab>('OPEN');
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  // المفتوحة كلها؛ المستلمة والمغلقة والكل بالفترة (تاريخ التوصيل) والفرع وعلى دفعات
  const [win, setWin] = useState(lastDays(30));
  const [branches, setBranches] = useState<Branch[]>([]);
  useEffect(() => { api<Branch[]>('/admin/branches').then(setBranches).catch(() => {}); }, []);
  const list = usePaged<PoRow>(`/admin/supply/purchase-orders${tab === 'ALL' ? '' : `?status=${tab}`}`, tab === 'OPEN' ? { branchId: win.branchId } : win);
  const rows = list.rows;

  const loadPrices = useCallback(async () => {
    try {
      if (approver) setPrices(await api<PendingPrice[]>('/admin/supply/receive-prices/pending'));
    } catch (e) { setError((e as Error).message); }
  }, [approver]);
  useEffect(() => { loadPrices(); }, [loadPrices]);
  const load = () => { list.reload(); loadPrices(); };

  async function decide(p: PendingPrice, approve: boolean) {
    const note = approve ? '' : prompt(`سبب رفض سعر ${p.itemName}؟ (يبقى سعر الأمر)`) ?? null;
    if (note === null) return;
    setBusy(true); setError(null);
    try { await post(`/admin/supply/purchase-orders/${p.orderId}/lines/${p.lineId}/price`, { approve, note: note || undefined }); await load(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const shown = rows;

  return (
    <Shell title="أوامر الشراء للفروع" actions={buyer && <button className="btn primary" onClick={() => setCreating(true)}>+ أمر شراء</button>}>
      <div className="tabs">
        {([['OPEN', 'المفتوحة'], ['RECEIVED', 'بانتظار الفاتورة'], ['CLOSED', 'المُفوترة'], ['ALL', 'الكل']] as [Tab, string][]).map(([k, l]) => (
          <button key={k} className={`tab ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>
      <p className="muted small">للمواد التي يوصّلها المورّد للفروع مباشرة. كل فرع يرى أسطره في الكاشير، يعدّل كميته قبل الموعد، ويستلم ما وصل.</p>
      <ErrorBox error={openId || creating ? null : error} />
      {prices.length > 0 && (
        <div className="card">
          <div className="card-head"><h2>أسعار استلام بانتظار الاعتماد ({prices.length})</h2></div>
          <p className="muted small">استلمها الفرع بسعر غير سعر الأمر، ودخلت المخزون بسعر الأمر حتى تُعتمد. الاعتماد يعدّل قيمة المخزون ومتوسط التكلفة، ويُستعمل في فاتورة المورد.</p>
          <div className="table-scroll">
            <table>
              <thead><tr><th>الأمر</th><th>الفرع</th><th>الصنف</th><th>المستلم</th><th>سعر الأمر</th><th>سعر الاستلام</th><th>الفرق</th><th>أثر الاعتماد</th><th>السبب</th><th></th></tr></thead>
              <tbody>
                {prices.map((p) => {
                  const pct = Number(p.orderPrice) ? ((Number(p.receivedPrice) - Number(p.orderPrice)) / Number(p.orderPrice)) * 100 : 0;
                  return (
                    <tr key={p.lineId}>
                      <td dir="ltr"><code>{p.orderNumber}</code><div className="muted small">{p.supplierName}</div></td>
                      <td>{p.branchName}{p.receivedBy && <div className="muted small">{p.receivedBy}</div>}</td>
                      <td>{p.itemName}</td>
                      <td className="small">{packLabel(p.receivedQty, p.baseUnit, p.purchaseUnit, p.purchaseFactor)}</td>
                      <td className="small">{unitPriceLabel(p.orderPrice, p.baseUnit, p.purchaseUnit, p.purchaseFactor)}</td>
                      <td className="small"><strong>{p.receivedPrice ? unitPriceLabel(p.receivedPrice, p.baseUnit, p.purchaseUnit, p.purchaseFactor) : '—'}</strong></td>
                      <td className={pct < 0 ? 'pos' : 'neg'} dir="ltr">{pct > 0 ? '+' : ''}{pct.toFixed(1)}%</td>
                      <td className="small">{sar(p.impact)}</td>
                      <td className="small">{p.reason}</td>
                      <td>
                        <div className="row-inline">
                          <button className="btn small primary" disabled={busy} onClick={() => decide(p, true)}>اعتماد</button>
                          <button className="btn small" disabled={busy} onClick={() => decide(p, false)}>رفض</button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <WindowBar win={win} onChange={setWin} branches={branches.filter((b) => (b.locationType ?? 'STORE') === 'STORE')} noDates={tab === 'OPEN'} />
      <div className="card">
        <table>
          <thead><tr><th>الرقم</th><th>المورد</th><th>التوصيل</th><th>الفروع المستلمة</th><th>القيمة قبل الضريبة</th><th>الحالة</th></tr></thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id} className="clickable" onClick={() => setOpenId(r.id)}>
                <td dir="ltr"><code>{r.number}</code></td>
                <td>{r.supplierName}</td>
                <td className="small">{fmtDay(r.deliveryDate)}</td>
                <td>{r.receivedBranches} / {r.branches}</td>
                <td>{sar(r.value)}</td>
                <td><span className={`badge ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</span></td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={6} className="muted">لا أوامر هنا</td></tr>}
          </tbody>
        </table>
        <MoreRows shown={shown.length} hasMore={list.hasMore} loading={list.loading} onMore={list.more} />
      </div>
      {creating && <NewOrder onClose={() => setCreating(false)} onDone={(id) => { setCreating(false); load(); setOpenId(id); }} />}
      {openId && <OrderView id={openId} buyer={buyer} onClose={() => setOpenId(null)} onChanged={load} />}
    </Shell>
  );
}

/** أمر جديد: الأصناف صفوف والفروع أعمدة، والكمية بالوحدة الأساسية */
function NewOrder({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [items, setItems] = useState<InvItem[]>([]);
  const [stores, setStores] = useState<Branch[]>([]);
  const [supplierId, setSupplierId] = useState('');
  const [date, setDate] = useState(addDays(today(), 1));
  const [cutoff, setCutoff] = useState('');
  const [notes, setNotes] = useState('');
  const [rows, setRows] = useState<{ itemId: string; price: string; qty: Record<string, string> }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all([api<Supplier[]>('/admin/inventory/suppliers'), api<InvItem[]>('/admin/inventory/items'), api<Branch[]>('/admin/branches')])
      .then(([s, i, b]) => {
        setSuppliers(s.filter((x) => x.isActive));
        setSupplierId(s.find((x) => x.isActive)?.id ?? '');
        const active = i.filter((x) => x.isActive);
        setItems(active);
        setStores(b.filter((x) => (x.locationType ?? 'STORE') === 'STORE' && x.status !== 'CLOSED'));
        const direct = active.filter((x) => x.supplyMode === 'SUPPLIER');
        setRows(direct.map((x) => ({ itemId: x.id, price: '', qty: {} })));
      })
      .catch((e) => setError((e as Error).message));
  }, []);

  const item = (id: string) => items.find((i) => i.id === id);
  const pack = (i?: InvItem) => (i?.purchaseUnit ? { unit: i.purchaseUnit, factor: Number(i.purchaseFactor) || 1 } : { unit: i?.baseUnit ?? '', factor: 1 });
  const free = useMemo(() => items.filter((i) => !rows.some((r) => r.itemId === i.id)), [items, rows]);

  async function save(send: boolean) {
    setBusy(true); setError(null);
    try {
      const lines = rows.flatMap((r) => stores.filter((b) => Number(r.qty[b.id] || 0) > 0).map((b) => ({
        branchId: b.id, itemId: r.itemId, quantity: r.qty[b.id],
        unitPrice: r.price ? ((Number(r.price) * 100) / pack(item(r.itemId)).factor).toFixed(6) : undefined,
      })));
      const o = await post<Po>('/admin/supply/purchase-orders', {
        supplierId, deliveryDate: date, adjustUntil: cutoff ? new Date(cutoff).toISOString() : null, notes, lines, send,
      });
      onDone(o.id);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <Modal size="wide" title="أمر شراء للفروع" onClose={onClose}
      footer={<>
        <ErrorBox error={error} />
        <button className="btn" onClick={onClose}>إلغاء</button>
        <button className="btn" disabled={busy || !supplierId} onClick={() => save(false)}>حفظ كمسودة</button>
        <button className="btn primary" disabled={busy || !supplierId} onClick={() => save(true)}>إرسال</button>
      </>}>
      <div className="fields">
        <div className="row-2">
          <label>المورد
            <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <label>تاريخ التوصيل<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        </div>
        <div className="row-2">
          <label>آخر موعد لتعديل الفروع<input type="datetime-local" value={cutoff} onChange={(e) => setCutoff(e.target.value)} />
            <span className="muted small">فارغ = حتى الاستلام</span>
          </label>
          <label>ملاحظات للمورد<input value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
        </div>
      </div>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>الصنف</th><th>السعر قبل الضريبة (ر.س)</th>
              {stores.map((b) => <th key={b.id}>{b.name}</th>)}
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, k) => {
              const it = item(r.itemId);
              return (
                <tr key={r.itemId}>
                  <td>{it?.name}<div className="muted small">بالـ{it?.baseUnit}</div></td>
                  <td className="nowrap">
                    <input dir="ltr" className="narrow" inputMode="decimal" aria-label={`سعر ${it?.name}`} value={r.price} placeholder="آخر سعر"
                      onChange={(e) => setRows(rows.map((x, j) => (j === k ? { ...x, price: e.target.value.replace(/[^\d.]/g, '') } : x)))} /> لكل {pack(it).unit}
                  </td>
                  {stores.map((b) => (
                    <td key={b.id}>
                      <input dir="ltr" className="narrow" inputMode="decimal" aria-label={`${it?.name} ${b.name}`} value={r.qty[b.id] ?? ''}
                        onChange={(e) => setRows(rows.map((x, j) => (j === k ? { ...x, qty: { ...x.qty, [b.id]: e.target.value.replace(/[^\d.]/g, '') } } : x)))} />
                    </td>
                  ))}
                  <td><button className="btn ghost small" aria-label="حذف" onClick={() => setRows(rows.filter((_, j) => j !== k))}>✕</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <label className="inline">إضافة صنف
        <select value="" onChange={(e) => e.target.value && setRows([...rows, { itemId: e.target.value, price: '', qty: {} }])}>
          <option value="">— اختر —</option>
          {free.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
        </select>
      </label>
      <p className="muted small">الأصناف المعرّفة «من المورّد مباشرة للفروع» تظهر تلقائيًا. السعر الفارغ يؤخذ من آخر فاتورة لهذا المورد.</p>
    </Modal>
  );
}

function OrderView({ id, buyer, onClose, onChanged }: { id: string; buyer: boolean; onClose: () => void; onChanged: () => void }) {
  const [o, setO] = useState<Po | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [repeatDays, setRepeatDays] = useState('6');
  const [inv, setInv] = useState<{ no: string; date: string } | null>(null);
  const [made, setMade] = useState<string | null>(null);
  const [invoices, setInvoices] = useState<{ id: string; number: string }[]>([]);

  const load = useCallback(() => api<Po>(`/admin/supply/purchase-orders/${id}`).then(setO).catch((e) => setError((e as Error).message)), [id]);
  useEffect(() => { load(); }, [load]);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true); setError(null);
    try { await fn(); await load(); onChanged(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  if (!o) return <Modal title="أمر شراء" onClose={onClose}><ErrorBox error={error} />{!error && <p className="muted">جارٍ التحميل…</p>}</Modal>;
  const byBranch = [...new Set(o.lines.map((l) => l.branchId))];
  const pending = o.lines.some((l) => l.receivedQty != null && Number(l.receivedQty) > 0 && !l.invoiceLineId);

  return (
    <Modal size="wide" title={`أمر شراء ${o.number}`} onClose={onClose}
      footer={<>
        <ErrorBox error={error} />
        {buyer && ['DRAFT', 'SENT'].includes(o.status) && !o.lines.some((l) => l.receivedQty != null) && (
          <button className="btn ghost" disabled={busy} onClick={() => confirm('إلغاء أمر الشراء؟') && act(() => post(`/admin/supply/purchase-orders/${id}/cancel`, {}))}>إلغاء الأمر</button>
        )}
        {buyer && o.status === 'DRAFT' && <button className="btn primary" disabled={busy} onClick={() => act(() => post(`/admin/supply/purchase-orders/${id}/send`, {}))}>إرسال</button>}
        {buyer && pending && !inv && <button className="btn primary" onClick={() => setInv({ no: '', date: today() })}>فاتورة المورد من المستلم</button>}
      </>}>
      <div className="row-between">
        <div><strong>{o.supplierName}</strong><div className="muted small">التوصيل {fmtDay(o.deliveryDate)}{o.adjustUntil && ` · تعديل الفروع حتى ${new Date(o.adjustUntil).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'short', timeStyle: 'short' })}`}</div></div>
        <span className={`badge ${STATUS[o.status].cls}`}>{STATUS[o.status].label}</span>
      </div>
      {o.notes && <p className="small">{o.notes}</p>}
      <div className="table-scroll">
        <table>
          <thead><tr><th>الفرع</th><th>الصنف</th><th>المطلوب</th><th>المستلم</th><th>السعر</th><th>الصلاحية</th></tr></thead>
          <tbody>
            {byBranch.flatMap((b) => o.lines.filter((l) => l.branchId === b).map((l, k) => {
              const p = (q: string | null) => packLabel(q, l.baseUnit, l.storageUnit, l.storageFactor);
              return (
                <tr key={l.id}>
                  <td>{k === 0 ? l.branchName : ''}</td>
                  <td>{l.name}</td>
                  <td className="small">{p(l.quantity)}</td>
                  <td className="small">{l.receivedQty == null ? <span className="muted">لم يُستلم</span> : p(l.receivedQty)}{l.shortReason && <div className="neg">{l.shortReason}</div>}</td>
                  <td className="small">
                    {unitPriceLabel(l.unitPrice, l.baseUnit, l.purchaseUnit, l.purchaseFactor)}
                    {l.receivedUnitPrice && l.priceStatus && (
                      <div>
                        استلام: <strong>{unitPriceLabel(l.receivedUnitPrice, l.baseUnit, l.purchaseUnit, l.purchaseFactor)}</strong>{' '}
                        <span className={`badge ${PRICE_STATUS[l.priceStatus].cls}`}>{PRICE_STATUS[l.priceStatus].label}</span>
                        {l.priceReason && <div className="muted">{l.priceReason}</div>}
                        {l.priceDecisionNote && <div className="muted">ملاحظة القرار: {l.priceDecisionNote}</div>}
                      </div>
                    )}
                  </td>
                  <td className="small">{l.expiryDate ? fmtDay(l.expiryDate) : '—'}</td>
                </tr>
              );
            }))}
          </tbody>
        </table>
      </div>

      {buyer && o.status !== 'DRAFT' && o.status !== 'CANCELLED' && (
        <div className="row-inline">
          <label className="inline">تكرار الأمر للأيام التالية
            <input dir="ltr" className="narrow" inputMode="numeric" aria-label="عدد الأيام" value={repeatDays} onChange={(e) => setRepeatDays(e.target.value.replace(/\D/g, ''))} />
          </label>
          <button className="btn small" disabled={busy || !Number(repeatDays)} onClick={() => act(async () => {
            const n = Math.min(31, Number(repeatDays));
            const r = await post<{ created: string[] }>(`/admin/supply/purchase-orders/${id}/repeat`, { dates: Array.from({ length: n }, (_, i) => addDays(o.deliveryDate, i + 1)) });
            setMade(`أُنشئت ${r.created.length} أوامر مرسلة: ${r.created[0]} … ${r.created[r.created.length - 1]}`);
          })}>تكرار</button>
          {made && <span className="muted small">{made}</span>}
        </div>
      )}

      {inv && (
        <div className="fields">
          <div className="row-2">
            <label>رقم فاتورة المورد<input value={inv.no} onChange={(e) => setInv({ ...inv, no: e.target.value })} /></label>
            <label>التاريخ<input type="date" value={inv.date} onChange={(e) => setInv({ ...inv, date: e.target.value })} /></label>
          </div>
          <div className="row-inline">
            <button className="btn" onClick={() => setInv(null)}>تراجع</button>
            <button className="btn primary" disabled={busy} onClick={() => act(async () => {
              const r = await post<{ invoices: { id: string; number: string }[] }>(`/admin/supply/purchase-orders/${id}/invoice`, { supplierInvoiceNo: inv.no || undefined, date: inv.date });
              setInvoices(r.invoices); setInv(null);
            })}>إنشاء مسودات الفواتير</button>
          </div>
          <p className="muted small">مسودة لكل فرع بالكميات المستلمة وسعر الاستلام المعتمد (وإلا سعر الأمر). طابقها بفاتورة المورد ثم رحّلها من «الفواتير والمرتجعات»؛ لا يدخل المخزون مرة ثانية.</p>
        </div>
      )}
      {invoices.length > 0 && (
        <div className="ok-box">أُنشئت مسودات: {invoices.map((x) => x.number).join('، ')}. <Link href="/inventory/purchases">افتح الفواتير والمرتجعات</Link></div>
      )}
    </Modal>
  );
}
