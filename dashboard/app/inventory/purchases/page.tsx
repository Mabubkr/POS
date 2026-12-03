'use client';
import { BranchPicker } from '../../../components/SearchSelect';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../../components/Shell';
import { api, Branch, canAny, del, getSession, post, put, sar } from '../../../lib/api';
import PurchaseImport from '../../../components/PurchaseImport';
import { lastDays, usePaged } from '../../../lib/paged';
import { MoreRows, WindowBar } from '../../../components/ListWindow';
import {
  InvItem, PurchaseInvoice, STATUS_LABEL, Supplier, halalasToSar, qtyLabel, sarToHalalas, today, unitCostLabel,
} from '../../../lib/inventory';

interface LineForm { itemId: string; unit: 'BASE' | 'PURCHASE'; quantity: string; price: string; discount: string; taxRateBp: number; expiry?: string }
interface Form {
  id?: string; supplierId: string; branchId: string; supplierInvoiceNo: string; date: string; notes: string;
  discount: string; charges: string; chargesVat: string; lines: LineForm[];
}
interface ReturnRow {
  id: string; number: string; date: string; status: string; total: number; subtotal: number; vatAmount: number;
  inventoryCredit: number; variance: number; reason: string | null;
  supplier: { name: string }; invoice: { number: string };
}
interface Returnable {
  invoice: { id: string; number: string; supplier: string };
  lines: { invoiceLineId: string; itemName: string; baseUnit: string; purchasedBaseQty: string; returnedBaseQty: string; remainingBaseQty: string; unitCost: string; onHand: string }[];
}

const h = (sarStr: string) => Math.round(Number(sarToHalalas(sarStr || '0')));

/** معاينة الحساب في المتصفح — الحساب المعتمد يتم في الخادم عند الحفظ */
function preview(f: Form, items: InvItem[]) {
  const nets = f.lines.map((l) => Math.round(Number(l.quantity || 0) * Number(sarToHalalas(l.price || '0'))) - h(l.discount));
  const subtotal = nets.reduce((a, b) => a + b, 0);
  const disc = h(f.discount), charges = h(f.charges);
  const lines = f.lines.map((l, i) => {
    const item = items.find((x) => x.id === l.itemId);
    const factor = l.unit === 'PURCHASE' && item?.purchaseUnit ? Number(item.purchaseFactor) : 1;
    const baseQty = Number(l.quantity || 0) * factor;
    const share = subtotal ? nets[i] / subtotal : 0;
    const landed = nets[i] - disc * share + charges * share;
    const vat = Math.round(((nets[i] - disc * share) * l.taxRateBp) / 10000);
    return { net: nets[i], landed, vat, baseQty, unitCost: baseQty ? landed / baseQty : 0, baseUnit: item?.baseUnit ?? '', total: nets[i] + vat };
  });
  const vat = lines.reduce((a, l) => a + l.vat, 0) + h(f.chargesVat);
  return { lines, subtotal, vat, total: subtotal - disc + charges + vat };
}

export default function PurchasesPage() {
  const [tab, setTab] = useState<'invoices' | 'returns'>('invoices');
  // الفواتير والمرتجعات بالفترة والفرع وعلى دفعات (مئات الفروع)
  const [win, setWin] = useState(lastDays(30));
  const inv = usePaged<PurchaseInvoice>('/admin/inventory/purchase-invoices', win);
  const rets = usePaged<ReturnRow>('/admin/inventory/purchase-returns', win);
  const invoices = inv.rows, returns = rets.rows;
  const [items, setItems] = useState<InvItem[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [view, setView] = useState<PurchaseInvoice | null>(null);
  const [ret, setRet] = useState<Returnable | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);

  const load = useCallback(async () => {
    try {
      const [it, s, b, sl] = await Promise.all([
        api<InvItem[]>('/admin/inventory/items'),
        api<Supplier[]>('/admin/inventory/suppliers'),
        api<Branch[]>('/admin/branches'),
        api<{ supplierId: string; itemId: string }[]>('/admin/inventory/supplier-items').catch(() => []),
      ]);
      setSupplierLinks(sl);
      setItems(it); setSuppliers(s); setBranches(b);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const [supplierLinks, setSupplierLinks] = useState<{ supplierId: string; itemId: string }[]>([]);
  const mine = useMemo(() => new Set(supplierLinks.filter((x) => x.supplierId === form?.supplierId).map((x) => x.itemId)), [supplierLinks, form?.supplierId]);
  const name = (list: { id: string; name: string }[], id: string) => list.find((x) => x.id === id)?.name ?? '';
  const pv = useMemo(() => (form ? preview(form, items) : null), [form, items]);

  const run = async (fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      after?.();
      await Promise.all([load(), inv.reload(), rets.reload()]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const newInvoice = () => setForm({
    supplierId: suppliers.find((s) => s.isActive)?.id ?? '', branchId: branches[0]?.id ?? '', supplierInvoiceNo: '',
    date: today(), notes: '', discount: '', charges: '', chargesVat: '', lines: [{ itemId: '', unit: 'PURCHASE', quantity: '', price: '', discount: '', taxRateBp: 1500 }],
  });

  async function openInvoice(id: string, edit: boolean) {
    setError(null);
    try {
      const inv = await api<PurchaseInvoice>(`/admin/inventory/purchase-invoices/${id}`);
      if (edit) {
        setForm({
          id: inv.id, supplierId: inv.supplierId, branchId: inv.branchId, supplierInvoiceNo: inv.supplierInvoiceNo ?? '',
          date: inv.date.slice(0, 10), notes: inv.notes ?? '',
          discount: inv.discount ? halalasToSar(inv.discount) : '', charges: inv.otherCharges ? halalasToSar(inv.otherCharges) : '',
          chargesVat: inv.chargesVat ? halalasToSar(inv.chargesVat) : '',
          lines: inv.lines!.map((l) => {
            const item = items.find((x) => x.id === l.itemId);
            const isPurchase = !!item?.purchaseUnit && l.unit === item.purchaseUnit;
            return { itemId: l.itemId, unit: isPurchase ? 'PURCHASE' : 'BASE', quantity: String(Number(l.quantity)), price: (Number(l.unitPrice) / 100).toString(), discount: l.lineDiscount ? halalasToSar(l.lineDiscount) : '', taxRateBp: l.taxRateBp, expiry: (l as { expiryDate?: string | null }).expiryDate?.slice(0, 10) ?? '' };
          }),
        });
      } else setView(inv);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function body(f: Form) {
    return {
      supplierId: f.supplierId, branchId: f.branchId, supplierInvoiceNo: f.supplierInvoiceNo || undefined,
      date: f.date, notes: f.notes || undefined,
      discount: h(f.discount), otherCharges: h(f.charges), chargesVat: h(f.chargesVat),
      lines: f.lines.filter((l) => l.itemId && Number(l.quantity) > 0).map((l) => ({
        itemId: l.itemId, unit: l.unit, quantity: l.quantity, unitPrice: sarToHalalas(l.price || '0'), lineDiscount: h(l.discount), taxRateBp: l.taxRateBp, expiryDate: l.expiry || undefined,
      })),
    };
  }

  const saveDraft = (andPost: boolean) => form && run(async () => {
    const saved = form.id
      ? await put<PurchaseInvoice>(`/admin/inventory/purchase-invoices/${form.id}`, body(form))
      : await post<PurchaseInvoice>('/admin/inventory/purchase-invoices', body(form));
    if (andPost) await post(`/admin/inventory/purchase-invoices/${saved.id}/post`, {});
  }, () => setForm(null));

  const setLine = (i: number, patch: Partial<LineForm>) => form && setForm({ ...form, lines: form.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });

  return (
    <Shell title="المشتريات" actions={<>
      <button className="btn" disabled={!suppliers.length || !items.length} onClick={() => setImporting(true)}>استيراد من Excel</button>
      <button className="btn primary" disabled={!suppliers.length || !items.length} onClick={newInvoice}>+ فاتورة مشتريات</button>
    </>}>
      {(!suppliers.length || !items.length) && <p className="muted">أضف الموردين وأصناف المخزون أولًا.</p>}
      <div className="tabs">
        <button className={`tab ${tab === 'invoices' ? 'on' : ''}`} onClick={() => setTab('invoices')}>فواتير المشتريات</button>
        <button className={`tab ${tab === 'returns' ? 'on' : ''}`} onClick={() => setTab('returns')}>مرتجعات المشتريات</button>
      </div>
      <ErrorBox error={form || view || ret ? null : error ?? inv.error ?? rets.error} />
      <WindowBar win={win} onChange={setWin} branches={branches} />

      {tab === 'invoices' && (
        <div className="card">
          <table>
            <thead><tr><th>الرقم</th><th>المورد</th><th>رقم فاتورة المورد</th><th>الفرع</th><th>التاريخ</th><th>الإجمالي</th><th>الحالة</th><th></th></tr></thead>
            <tbody>
              {invoices.map((i) => (
                <tr key={i.id}>
                  <td dir="ltr"><code>{i.number}</code></td>
                  <td>{i.supplier.name}</td>
                  <td dir="ltr" className="small">{i.supplierInvoiceNo}</td>
                  <td className="small">{name(branches, i.branchId)}</td>
                  <td className="small">{i.date.slice(0, 10)}</td>
                  <td>{sar(i.total)}</td>
                  <td><span className={`badge ${i.status === 'POSTED' ? 'b-ok' : 'b-wait'}`}>{STATUS_LABEL[i.status]}</span>
                    {!!i._count?.returns && <span className="muted small"> · {i._count.returns} مرتجع</span>}</td>
                  <td className="row-actions">
                    {i.status === 'DRAFT' ? (
                      <>
                        <button className="btn small" onClick={() => openInvoice(i.id, true)}>تعديل</button>
                        <button className="btn ghost small" onClick={() => confirm('حذف المسودة؟') && run(() => del(`/admin/inventory/purchase-invoices/${i.id}`))}>حذف</button>
                      </>
                    ) : (
                      <>
                        <button className="btn small" onClick={() => openInvoice(i.id, false)}>عرض</button>
                        <button className="btn ghost small" onClick={() => run(async () => setRet(await api<Returnable>(`/admin/inventory/purchase-invoices/${i.id}/returnable`)))}>مرتجع</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {!invoices.length && <tr><td colSpan={8} className="muted">لا توجد فواتير في هذه الفترة</td></tr>}
            </tbody>
          </table>
          <MoreRows shown={invoices.length} hasMore={inv.hasMore} loading={inv.loading} onMore={inv.more} />
        </div>
      )}

      {tab === 'returns' && (
        <div className="card">
          <table>
            <thead><tr><th>الرقم</th><th>الفاتورة الأصلية</th><th>المورد</th><th>التاريخ</th><th>المسترد من المورد</th><th>المخصوم من المخزون</th><th>فرق مرحّل</th><th>الحالة</th><th></th></tr></thead>
            <tbody>
              {returns.map((r) => (
                <tr key={r.id}>
                  <td dir="ltr"><code>{r.number}</code></td>
                  <td dir="ltr"><code>{r.invoice.number}</code></td>
                  <td>{r.supplier.name}</td>
                  <td className="small">{r.date.slice(0, 10)}</td>
                  <td>{r.status === 'POSTED' ? sar(r.total) : '—'}</td>
                  <td>{r.status === 'POSTED' ? sar(r.inventoryCredit) : '—'}</td>
                  <td>{r.status === 'POSTED' ? sar(r.variance) : '—'}</td>
                  <td><span className={`badge ${r.status === 'POSTED' ? 'b-ok' : 'b-wait'}`}>{STATUS_LABEL[r.status]}</span></td>
                  <td className="row-actions">
                    {r.status === 'DRAFT' && (
                      <>
                        <button className="btn small primary" disabled={busy} onClick={() => confirm('ترحيل المرتجع؟ سيُخصم من المخزون ويُقيّد على المورد.') && run(() => post(`/admin/inventory/purchase-returns/${r.id}/post`, {}))}>ترحيل</button>
                        <button className="btn ghost small" onClick={() => run(() => del(`/admin/inventory/purchase-returns/${r.id}`))}>حذف</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {!returns.length && <tr><td colSpan={9} className="muted">لا توجد مرتجعات في هذه الفترة</td></tr>}
            </tbody>
          </table>
          <MoreRows shown={returns.length} hasMore={rets.hasMore} loading={rets.loading} onMore={rets.more} />
          <p className="muted small">
            المرتجع يُحسب بسعر وتكلفة سطر الفاتورة الأصلية. "فرق مرحّل" = المخصوم من المخزون − ما يرده المورد
            (مثل نصيب الشحن غير المسترد)، ويُقيّد في حساب فروق أسعار المخزون.
          </p>
        </div>
      )}

      {/* ───── محرر الفاتورة ───── */}
      {form && pv && (
        <Modal size="wide" title={form.id ? 'تعديل فاتورة مشتريات' : 'فاتورة مشتريات جديدة'} onClose={() => setForm(null)}
          footer={<>
            <ErrorBox error={error} />
            <button className="btn" onClick={() => setForm(null)}>إلغاء</button>
            <button className="btn" disabled={busy} onClick={() => saveDraft(false)}>حفظ كمسودة</button>
            <button className="btn primary" disabled={busy}
              onClick={() => confirm('ترحيل الفاتورة؟ ستدخل الأصناف المخزون وتُقيّد على المورد ولا يمكن تعديلها بعد ذلك.') && saveDraft(true)}>
              حفظ وترحيل
            </button>
          </>}>
          <div className="row-4">
              <label>المورد *
                <select value={form.supplierId} onChange={(e) => setForm({ ...form, supplierId: e.target.value })}>
                  {suppliers.filter((s) => s.isActive || s.id === form.supplierId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </label>
              <label>الفرع المستلم *
                <BranchPicker branches={branches} value={form.branchId} onChange={(v) => setForm({ ...form, branchId: v })} />
              </label>
              <label>رقم فاتورة المورد<input dir="ltr" value={form.supplierInvoiceNo} onChange={(e) => setForm({ ...form, supplierInvoiceNo: e.target.value })} /></label>
              <label>التاريخ<input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></label>
          </div>

          <h3>الأصناف (الأسعار قبل الضريبة)</h3>
          <div className="table-scroll">
            <table className="lines-table">
              <thead><tr><th>الصنف</th><th>الوحدة</th><th>الكمية</th><th>سعر الوحدة</th><th>خصم السطر</th><th>الصافي</th><th>الضريبة</th><th>الإجمالي</th><th>تكلفة الوحدة الأساسية</th><th></th></tr></thead>
              <tbody>
                {form.lines.map((l, i) => {
                  const item = items.find((x) => x.id === l.itemId);
                  return (
                    <tr key={i}>
                      <td>
                        <select className="item-select" value={l.itemId} onChange={(e) => {
                          const it = items.find((x) => x.id === e.target.value);
                          setLine(i, { itemId: e.target.value, unit: it?.purchaseUnit ? 'PURCHASE' : 'BASE' });
                        }}>
                          <option value="">— اختر —</option>
                          {(() => {
                            const all = items.filter((x) => x.isActive && x.type !== 'PREPARED');
                            if (!mine.size) return all.map((x) => <option key={x.id} value={x.id}>{x.name}</option>);
                            return (<>
                              <optgroup label="أصناف المورد">{all.filter((x) => mine.has(x.id)).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>
                              <optgroup label="باقي الأصناف">{all.filter((x) => !mine.has(x.id)).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>
                            </>);
                          })()}
                        </select>
                      </td>
                      <td>
                        <select className="unit-sel" value={l.unit} onChange={(e) => setLine(i, { unit: e.target.value as LineForm['unit'] })} disabled={!item?.purchaseUnit}>
                          {item?.purchaseUnit && <option value="PURCHASE">{item.purchaseUnit} ({Number(item.purchaseFactor)} {item.baseUnit})</option>}
                          <option value="BASE">{item?.baseUnit ?? '—'}</option>
                        </select>
                      </td>
                      <td>
                        <input dir="ltr" className="narrow" inputMode="decimal" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} />
                        {item?.shelfLifeDays ? (
                          <input type="date" className="narrow small" aria-label={`انتهاء ${item.name}`} title="تاريخ انتهاء الدفعة (اختياري؛ وإلا من صلاحية الصنف)"
                            value={l.expiry ?? ''} onChange={(e) => setLine(i, { expiry: e.target.value })} />
                        ) : null}
                      </td>
                      <td><input dir="ltr" className="narrow" inputMode="decimal" value={l.price} placeholder="ر.س" onChange={(e) => setLine(i, { price: e.target.value })} /></td>
                      <td><input dir="ltr" className="narrow" inputMode="decimal" value={l.discount} placeholder="ر.س" onChange={(e) => setLine(i, { discount: e.target.value })} /></td>
                      <td className="calc">{sar(pv.lines[i].net)}</td>
                      <td className="nowrap">
                        <select className="vat-select" value={l.taxRateBp} onChange={(e) => setLine(i, { taxRateBp: Number(e.target.value) })}>
                          <option value={1500}>15%</option>
                          <option value={0}>0% / معفى</option>
                        </select>
                        <div className="small">{sar(pv.lines[i].vat)}</div>
                      </td>
                      <td className="calc"><strong>{sar(pv.lines[i].total)}</strong></td>
                      <td className="calc small">{pv.lines[i].baseQty ? unitCostLabel(pv.lines[i].unitCost, pv.lines[i].baseUnit) : '—'}</td>
                      <td><button className="btn ghost small" aria-label="حذف" onClick={() => setForm({ ...form, lines: form.lines.filter((_, j) => j !== i) })}>✕</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <button className="btn small add-line" onClick={() => setForm({ ...form, lines: [...form.lines, { itemId: '', unit: 'PURCHASE', quantity: '', price: '', discount: '', taxRateBp: 1500 }] })}>+ سطر</button>

          <div className="row-2 mt">
            <div className="fields">
              <label>ملاحظات<input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
              <label>خصم على الفاتورة (ر.س، قبل الضريبة)<input dir="ltr" inputMode="decimal" value={form.discount} onChange={(e) => setForm({ ...form, discount: e.target.value })} /></label>
              <label>مصاريف إضافية تُحمّل على التكلفة — شحن، تحميل (ر.س، قبل الضريبة)<input dir="ltr" inputMode="decimal" value={form.charges} onChange={(e) => setForm({ ...form, charges: e.target.value })} /></label>
              <label>ضريبة المصاريف الإضافية (ر.س)<input dir="ltr" inputMode="decimal" value={form.chargesVat} onChange={(e) => setForm({ ...form, chargesVat: e.target.value })} /></label>
            </div>
            <div className="totals-box">
              <div><span>مجموع الأسطر</span><span>{sar(pv.subtotal)}</span></div>
              <div><span>الخصم</span><span>{sar(-h(form.discount))}</span></div>
              <div><span>المصاريف الإضافية</span><span>{sar(h(form.charges))}</span></div>
              <div><span>ضريبة المدخلات</span><span>{sar(pv.vat)}</span></div>
              <div className="grand"><span>المستحق للمورد</span><span>{sar(pv.total)}</span></div>
              <p className="muted small">الخصم والمصاريف تُوزّع على الأسطر بنسبة قيمتها وتدخل في تكلفة الصنف. الضريبة لا تدخل في التكلفة.</p>
            </div>
          </div>
        </Modal>
      )}

      {/* ───── عرض فاتورة مرحّلة ───── */}
      {view && (
        <Modal size="wide" exportName={`فاتورة مشتريات ${view.number}`} title={`فاتورة ${view.number} — ${view.supplier.name}`} onClose={() => setView(null)}
          footer={<button className="btn" onClick={() => setView(null)}>إغلاق</button>}>
          <div className="table-scroll">
            <table>
              <thead><tr><th>الصنف</th><th>الكمية</th><th>الصافي</th><th>نصيب الخصم</th><th>الضريبة</th><th>نصيب المصاريف</th><th>التكلفة الداخلة</th><th>تكلفة الوحدة</th><th>مُرتجع</th></tr></thead>
              <tbody>
                {view.lines!.map((l) => {
                  const it = items.find((x) => x.id === l.itemId);
                  return (
                    <tr key={l.id}>
                      <td>{it?.name}</td>
                      <td className="small">{qtyLabel(l.quantity, l.unit)}<div className="muted">{qtyLabel(l.baseQty, it?.baseUnit ?? '')}</div></td>
                      <td>{sar(l.lineNet)}</td>
                      <td>{sar(-l.allocDiscount)}</td>
                      <td className="small">{sar(l.vatAmount)}<div className="muted">{l.taxRateBp / 100}%</div></td>
                      <td>{sar(l.allocCharges)}</td>
                      <td><strong>{sar(l.landedCost)}</strong></td>
                      <td className="small">{unitCostLabel(l.unitCost, it?.baseUnit ?? '')}</td>
                      <td className="small">{Number(l.returnedBaseQty) ? qtyLabel(l.returnedBaseQty, it?.baseUnit ?? '') : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="totals-box mt">
            <div><span>مجموع الأسطر</span><span>{sar(view.subtotal)}</span></div>
            <div><span>الخصم</span><span>{sar(-view.discount)}</span></div>
            <div><span>المصاريف الإضافية</span><span>{sar(view.otherCharges)}</span></div>
            <div><span>ضريبة المدخلات</span><span>{sar(view.vatAmount)}</span></div>
            <div className="grand"><span>المستحق للمورد</span><span>{sar(view.total)}</span></div>
          </div>
          {!!view.returns?.length && (
            <>
              <h3>المرتجعات</h3>
              <ul className="list">{view.returns.map((r) => <li key={r.id}><code>{r.number}</code><span>{STATUS_LABEL[r.status]} · {sar(r.total)}</span></li>)}</ul>
            </>
          )}
        </Modal>
      )}

      {importing && (
        <PurchaseImport items={items} suppliers={suppliers} branches={branches} existing={invoices}
          canPost={canAny(getSession(), ['inventory.post'])} onClose={() => setImporting(false)} onDone={() => { load(); inv.reload(); }} />
      )}
      {ret && <ReturnModal data={ret} onClose={() => setRet(null)} onDone={() => { setRet(null); setTab('returns'); load(); rets.reload(); inv.reload(); }} />}
    </Shell>
  );
}

function ReturnModal({ data, onClose, onDone }: { data: Returnable; onClose: () => void; onDone: () => void }) {
  const [qty, setQty] = useState<Record<string, string>>({});
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const lines = data.lines.map((l) => ({ ...l, q: Number(qty[l.invoiceLineId] || 0) }));
  const invalid = lines.find((l) => l.q < 0 || l.q > Number(l.remainingBaseQty) || l.q > Number(l.onHand));
  const estimate = lines.reduce((s, l) => s + l.q * Number(l.unitCost), 0);

  async function submit(andPost: boolean) {
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ id: string }>(`/admin/inventory/purchase-invoices/${data.invoice.id}/returns`, {
        date, reason: reason || undefined,
        lines: lines.filter((l) => l.q > 0).map((l) => ({ invoiceLineId: l.invoiceLineId, baseQty: qty[l.invoiceLineId] })),
      });
      if (andPost) await post(`/admin/inventory/purchase-returns/${r.id}/post`, {});
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal size="wide" title={`مرتجع من الفاتورة ${data.invoice.number} — ${data.invoice.supplier}`} onClose={onClose}
      footer={<>
        <ErrorBox error={error ?? (invalid ? `الكمية في "${invalid.itemName}" أكبر من المتبقي في الفاتورة أو من الرصيد` : null)} />
        <button className="btn" onClick={onClose}>إلغاء</button>
        <button className="btn" disabled={busy || !!invalid || !estimate} onClick={() => submit(false)}>حفظ كمسودة</button>
        <button className="btn primary" disabled={busy || !!invalid || !estimate} onClick={() => submit(true)}>حفظ وترحيل</button>
      </>}>
      <div className="row-2">
        <label>التاريخ<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <label>السبب<input value={reason} placeholder="تالف، منتهي، خطأ في التوريد…" onChange={(e) => setReason(e.target.value)} /></label>
      </div>
      <table className="mt lines-table">
        <thead><tr><th>الصنف</th><th>المشترى</th><th>أُرجع سابقًا</th><th>الرصيد بالفرع</th><th>تكلفة الوحدة (من الفاتورة)</th><th>الكمية المرتجعة</th></tr></thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.invoiceLineId}>
              <td>{l.itemName}</td>
              <td className="small">{qtyLabel(l.purchasedBaseQty, l.baseUnit)}</td>
              <td className="small">{qtyLabel(l.returnedBaseQty, l.baseUnit)}</td>
              <td className="small">{qtyLabel(l.onHand, l.baseUnit)}</td>
              <td className="small">{unitCostLabel(l.unitCost, l.baseUnit)}</td>
              <td className="nowrap">
                <input dir="ltr" className="narrow" inputMode="decimal" value={qty[l.invoiceLineId] ?? ''}
                  placeholder={`حتى ${Number(l.remainingBaseQty)}`}
                  onChange={(e) => setQty({ ...qty, [l.invoiceLineId]: e.target.value })} /> {l.baseUnit}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted small">
        التكلفة التقديرية للمرتجع: {sar(Math.round(estimate))}. يرد المورد سعر الفاتورة بعد الخصومات + ضريبته؛
        والمصاريف الإضافية المحمّلة (كالشحن) لا تُسترد وتُرحّل لحساب الفروق.
      </p>
    </Modal>
  );
}
