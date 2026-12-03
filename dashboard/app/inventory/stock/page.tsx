'use client';
import { BranchPicker } from '../../../components/SearchSelect';

import { useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../../components/Shell';
import { api, Branch, del, post, sar } from '../../../lib/api';
import { InvItem, STATUS_LABEL, qtyLabel, sarToHalalas, today } from '../../../lib/inventory';
import { lastDays, usePaged } from '../../../lib/paged';
import { MoreRows, WindowBar } from '../../../components/ListWindow';

type DocType = 'OPENING' | 'WASTE' | 'COUNT' | 'TRANSFER' | 'PRODUCTION';
interface Doc {
  id: string; type: DocType; number: string; branchId: string; toBranchId: string | null; date: string; status: string;
  outputItemId: string | null; outputQty: string | null; extraCost: number; totalValue: number; reason: string | null;
  lines: { id: string; itemId: string; quantity: string; systemQty: string | null; value: number }[];
}
interface LineF { itemId: string; quantity: string; unitCost: string }
interface Form {
  type: DocType; branchId: string; toBranchId: string; date: string; reason: string;
  outputItemId: string; outputQty: string; extraCost: string; lines: LineF[];
}

const TYPES: { v: DocType; label: string; hint: string }[] = [
  { v: 'OPENING', label: 'رصيد افتتاحي', hint: 'إدخال الكميات الموجودة عند بدء النظام بتكلفتها' },
  { v: 'COUNT', label: 'جرد', hint: 'إدخال الكميات المعدودة؛ الفرق يُسوّى بمتوسط التكلفة' },
  { v: 'WASTE', label: 'هالك', hint: 'تالف أو منتهي الصلاحية — يُخصم بمتوسط التكلفة' },
  { v: 'TRANSFER', label: 'تحويل بين الفروع', hint: 'يخرج من فرع بمتوسط تكلفته ويدخل الآخر بنفس القيمة' },
];

export default function StockPage() {
  const [type, setType] = useState<DocType>('COUNT');
  // المستندات بالفترة والفرع وعلى دفعات: جرد وهالك مئات الفروع يوميًا يتجاوز أي حد ثابت
  const [win, setWin] = useState(lastDays(30));
  const list = usePaged<Doc>(`/admin/inventory/documents?type=${type}`, win);
  const docs = list.rows;
  const [items, setItems] = useState<InvItem[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [i, b] = await Promise.all([
        api<InvItem[]>('/admin/inventory/items'),
        api<Branch[]>('/admin/branches'),
      ]);
      setItems(i); setBranches(b);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const item = (id: string) => items.find((i) => i.id === id);
  const bname = (id: string | null) => branches.find((b) => b.id === id)?.name ?? '';
  const meta = TYPES.find((t) => t.v === type)!;

  const run = async (fn: () => Promise<unknown>, done?: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      done?.();
      await list.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const start = () => setForm({
    type, branchId: branches[0]?.id ?? '', toBranchId: branches[1]?.id ?? '', date: today(), reason: '',
    outputItemId: '', outputQty: '', extraCost: '', lines: [{ itemId: '', quantity: '', unitCost: '' }],
  });

  /** الجرد: تعبئة كل أصناف الفرع النشطة بأرصدتها الحالية للتعديل */
  const fillCount = (f: Form) => setForm({
    ...f,
    lines: items.filter((i) => i.isActive).map((i) => ({
      itemId: i.id, quantity: String(Number(i.levels.find((l) => l.branchId === f.branchId)?.quantity ?? 0)), unitCost: '',
    })),
  });

  /** أمر التصنيع: تعبئة المكونات من وصفة الصنف بحسب الكمية المطلوبة */
  const fillProduction = (f: Form, outputItemId: string, outputQty: string) => {
    const r = item(outputItemId)?.productionRecipe;
    const scale = r && Number(r.outputQty) ? Number(outputQty || 0) / Number(r.outputQty) : 0;
    setForm({
      ...f, outputItemId, outputQty,
      lines: r ? r.lines.map((l) => ({ itemId: l.itemId, quantity: String(+(Number(l.quantity) * scale).toFixed(4)), unitCost: '' })) : f.lines,
    });
  };

  const submit = (andPost: boolean) => form && run(async () => {
    const d = await post<Doc>('/admin/inventory/documents', {
      type: form.type, branchId: form.branchId, toBranchId: form.type === 'TRANSFER' ? form.toBranchId : undefined,
      date: form.date, reason: form.reason || undefined,
      outputItemId: form.type === 'PRODUCTION' ? form.outputItemId : undefined,
      outputQty: form.type === 'PRODUCTION' ? form.outputQty : undefined,
      extraCost: form.type === 'PRODUCTION' ? Math.round(Number(sarToHalalas(form.extraCost || '0'))) : undefined,
      lines: form.lines.filter((l) => l.itemId && l.quantity !== '').map((l) => ({
        itemId: l.itemId, quantity: l.quantity,
        unitCost: form.type === 'OPENING' ? sarToHalalas(l.unitCost || '0') : undefined,
      })),
    });
    if (andPost) await post(`/admin/inventory/documents/${d.id}/post`, {});
  }, () => setForm(null));

  const setLine = (i: number, p: Partial<LineF>) => form && setForm({ ...form, lines: form.lines.map((l, j) => (j === i ? { ...l, ...p } : l)) });

  return (
    <Shell title="حركات المخزون" actions={<button className="btn primary" disabled={!items.length} onClick={start}>+ {meta.label}</button>}>
      <div className="tabs">
        {TYPES.map((t) => <button key={t.v} className={`tab ${t.v === type ? 'on' : ''}`} onClick={() => setType(t.v)}>{t.label}</button>)}
      </div>
      <p className="muted small">{meta.hint}</p>
      <ErrorBox error={form ? null : error ?? list.error} />
      <WindowBar win={win} onChange={setWin} branches={branches} />

      <div className="card">
        <table>
          <thead><tr><th>الرقم</th><th>التاريخ</th><th>الفرع</th><th>البيان</th><th>القيمة</th><th>الحالة</th><th></th></tr></thead>
          <tbody>
            {docs.map((d) => (
              <tr key={d.id}>
                <td dir="ltr"><code>{d.number}</code></td>
                <td className="small">{d.date.slice(0, 10)}</td>
                <td className="small">{bname(d.branchId)}{d.toBranchId && ` ← ${bname(d.toBranchId)}`}</td>
                <td className="small">
                  {d.type === 'PRODUCTION' && d.outputItemId ? `إنتاج ${qtyLabel(d.outputQty ?? 0, item(d.outputItemId)?.baseUnit ?? '')} ${item(d.outputItemId)?.name ?? ''}` : `${d.lines.length} صنف`}
                  {d.reason && <div className="muted">{d.reason}</div>}
                </td>
                <td>{d.status === 'POSTED' ? sar(d.totalValue) : '—'}</td>
                <td><span className={`badge ${d.status === 'POSTED' ? 'b-ok' : 'b-wait'}`}>{STATUS_LABEL[d.status]}</span></td>
                <td className="row-actions">
                  {d.status === 'DRAFT' && (
                    <>
                      <button className="btn small primary" disabled={busy} onClick={() => confirm('ترحيل المستند؟') && run(() => post(`/admin/inventory/documents/${d.id}/post`, {}))}>ترحيل</button>
                      <button className="btn ghost small" onClick={() => run(() => del(`/admin/inventory/documents/${d.id}`))}>حذف</button>
                    </>
                  )}
                </td>
              </tr>
            ))}
            {!docs.length && <tr><td colSpan={7} className="muted">لا توجد مستندات في هذه الفترة</td></tr>}
          </tbody>
        </table>
        <MoreRows shown={docs.length} hasMore={list.hasMore} loading={list.loading} onMore={list.more} />
      </div>

      {form && (
        <Modal size="wide" title={meta.label} onClose={() => setForm(null)}
          footer={<>
            <ErrorBox error={error} />
            <button className="btn" onClick={() => setForm(null)}>إلغاء</button>
            <button className="btn" disabled={busy} onClick={() => submit(false)}>حفظ كمسودة</button>
            <button className="btn primary" disabled={busy} onClick={() => confirm('ترحيل المستند؟ لا يمكن تعديله بعد ذلك.') && submit(true)}>حفظ وترحيل</button>
          </>}>
          <div className="fields">
            <div className="row-2">
              <label>{form.type === 'TRANSFER' ? 'من فرع' : 'الفرع'}
                <BranchPicker branches={branches} value={form.branchId} onChange={(v) => setForm({ ...form, branchId: v })} />
              </label>
              {form.type === 'TRANSFER' ? (
                <label>إلى فرع
                  <BranchPicker branches={branches.filter((b) => b.id !== form.branchId)} value={form.toBranchId} onChange={(v) => setForm({ ...form, toBranchId: v })} />
                </label>
              ) : (
                <label>التاريخ<input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></label>
              )}
            </div>
            {form.type === 'PRODUCTION' && (
              <div className="row-2">
                <label>الصنف المُنتج
                  <select value={form.outputItemId} onChange={(e) => fillProduction(form, e.target.value, form.outputQty)}>
                    <option value="">— اختر —</option>
                    {items.filter((i) => i.type === 'PREPARED').map((i) => <option key={i.id} value={i.id}>{i.name}{i.productionRecipe ? '' : ' (بدون وصفة)'}</option>)}
                  </select>
                </label>
                <label>الكمية المُنتجة ({item(form.outputItemId)?.baseUnit ?? ''})
                  <input dir="ltr" inputMode="decimal" value={form.outputQty} onChange={(e) => fillProduction(form, form.outputItemId, e.target.value)} />
                </label>
              </div>
            )}
            <div className="row-2">
              <label>{form.type === 'WASTE' ? 'السبب' : 'ملاحظات'}<input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></label>
              {form.type === 'PRODUCTION' && (
                <label>تكاليف إضافية تُحمّل على الناتج (ر.س)<input dir="ltr" inputMode="decimal" value={form.extraCost} onChange={(e) => setForm({ ...form, extraCost: e.target.value })} /></label>
              )}
            </div>
          </div>

          <div className="preview-head">
            <h3>{form.type === 'PRODUCTION' ? 'المكونات المستهلكة (الفعلية)' : form.type === 'COUNT' ? 'الكميات المعدودة' : 'الأصناف'}</h3>
            {form.type === 'COUNT' && <button className="btn small" onClick={() => fillCount(form)}>تعبئة كل الأصناف بأرصدة النظام</button>}
          </div>
          <div className="table-scroll">
            <table>
              <thead><tr><th>الصنف</th>{form.type === 'COUNT' && <th>رصيد النظام</th>}<th>{form.type === 'COUNT' ? 'المعدود' : 'الكمية'}</th>{form.type === 'OPENING' && <th>تكلفة الوحدة (ر.س)</th>}<th></th></tr></thead>
              <tbody>
                {form.lines.map((l, i) => {
                  const it = item(l.itemId);
                  const sys = Number(it?.levels.find((x) => x.branchId === form.branchId)?.quantity ?? 0);
                  return (
                    <tr key={i}>
                      <td>
                        <select value={l.itemId} onChange={(e) => setLine(i, { itemId: e.target.value })}>
                          <option value="">— اختر —</option>
                          {items.filter((x) => x.isActive && (form.type !== 'PRODUCTION' || x.id !== form.outputItemId)).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                        </select>
                      </td>
                      {form.type === 'COUNT' && <td className="small">{it ? qtyLabel(sys, it.baseUnit) : ''}</td>}
                      <td className="nowrap">
                        <input dir="ltr" className="narrow" inputMode="decimal" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} /> {it?.baseUnit}
                        {form.type === 'COUNT' && it && l.quantity !== '' && Number(l.quantity) !== sys && (
                          <span className={`small ${Number(l.quantity) < sys ? 'neg' : 'pos'}`}> ({Number(l.quantity) - sys > 0 ? '+' : ''}{+(Number(l.quantity) - sys).toFixed(3)})</span>
                        )}
                      </td>
                      {form.type === 'OPENING' && (
                        <td><input dir="ltr" className="narrow" inputMode="decimal" value={l.unitCost} placeholder={`لكل ${it?.baseUnit ?? 'وحدة'}`} onChange={(e) => setLine(i, { unitCost: e.target.value })} /></td>
                      )}
                      <td><button className="btn ghost small" aria-label="حذف" onClick={() => setForm({ ...form, lines: form.lines.filter((_, j) => j !== i) })}>✕</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <button className="btn small" onClick={() => setForm({ ...form, lines: [...form.lines, { itemId: '', quantity: '', unitCost: '' }] })}>+ صنف</button>
          {form.type === 'OPENING' && <p className="muted small">مثال: الدجاج بالجرام وتكلفة الكيلو 22 ر.س ← تكلفة الوحدة 0.022</p>}
        </Modal>
      )}
    </Shell>
  );
}
