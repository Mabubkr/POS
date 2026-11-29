'use client';

import { useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../../components/Shell';
import { api, post, put, sar } from '../../../lib/api';
import { InvItem, Supplier, sarToHalalas, today } from '../../../lib/inventory';
import { arDays } from '../../../lib/arabic';

type Form = Omit<Supplier, 'id' | 'balance' | 'paymentTermsDays'> & { id?: string; paymentTermsDays: string };
interface Statement {
  supplier: Supplier;
  balance: number;
  lines: { date: string; type: string; number: string; ref: string | null; debit: number; credit: number; balance: number }[];
}
const TYPE: Record<string, string> = { INVOICE: 'فاتورة مشتريات', RETURN: 'مرتجع', PAYMENT: 'سداد' };
const empty: Form = { name: '', vatNumber: '', crNumber: '', phone: '', email: '', address: '', paymentTermsDays: '0', isActive: true };

export default function SuppliersPage() {
  const [list, setList] = useState<Supplier[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [stmt, setStmt] = useState<Statement | null>(null);
  const [link, setLink] = useState<{ supplierId: string; name: string; items: InvItem[]; sel: Record<string, string>; q: string } | null>(null);
  const [pay, setPay] = useState<{ supplierId: string; name: string; amount: string; method: 'CASH' | 'BANK'; date: string; reference: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<Supplier[]>('/admin/inventory/suppliers').then(setList).catch((e) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const run = async (fn: () => Promise<unknown>, done: () => void) => {
    setError(null);
    try {
      await fn();
      done();
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const save = () => form && run(() => {
    const b = {
      name: form.name, vatNumber: form.vatNumber || undefined, crNumber: form.crNumber || undefined, phone: form.phone || undefined,
      email: form.email || undefined, address: form.address || undefined, paymentTermsDays: parseInt(form.paymentTermsDays) || 0, isActive: form.isActive,
    };
    return form.id ? put(`/admin/inventory/suppliers/${form.id}`, b) : post('/admin/inventory/suppliers', b);
  }, () => setForm(null));

  const scoped = list.some((x) => x.balance === null);
  const total = list.reduce((s, x) => s + (x.balance ?? 0), 0);
  const field = (k: keyof Form, label: string, ltr = false) => form && (
    <label>{label}<input dir={ltr ? 'ltr' : undefined} value={String(form[k] ?? '')} onChange={(e) => setForm({ ...form, [k]: e.target.value })} /></label>
  );

  return (
    <Shell title="الموردون" actions={<button className="btn primary" onClick={() => setForm({ ...empty })}>+ مورد</button>}>
      <ErrorBox error={form || pay ? null : error} />
      <div className="card">
        <table>
          <thead><tr><th>المورد</th><th>الرقم الضريبي</th><th>الجوال</th><th>مدة السداد</th><th>الرصيد المستحق</th><th></th></tr></thead>
          <tbody>
            {list.map((s) => (
              <tr key={s.id} className={s.isActive ? '' : 'dim'}>
                <td><strong>{s.name}</strong></td>
                <td dir="ltr" className="small">{s.vatNumber}</td>
                <td dir="ltr" className="small">{s.phone}</td>
                <td className="small">{s.paymentTermsDays ? arDays(s.paymentTermsDays) : 'نقدًا'}</td>
                <td className={(s.balance ?? 0) > 0 ? '' : 'muted'}>{s.balance === null ? '—' : sar(s.balance)}</td>
                <td className="row-actions">
                  <button className="btn small" onClick={() => run(async () => {
                    const [items, links] = await Promise.all([
                      api<InvItem[]>('/admin/inventory/items'),
                      api<{ supplierId: string; itemId: string; supplierSku: string | null }[]>('/admin/inventory/supplier-items'),
                    ]);
                    const sel: Record<string, string> = {};
                    links.filter((x) => x.supplierId === s.id).forEach((x) => { sel[x.itemId] = x.supplierSku ?? ''; });
                    setLink({ supplierId: s.id, name: s.name, items: items.filter((i) => i.isActive && i.type !== 'PREPARED'), sel, q: '' });
                  }, () => undefined)}>الأصناف</button>
                  {!scoped && <button className="btn small" onClick={() => run(async () => setStmt(await api<Statement>(`/admin/inventory/suppliers/${s.id}/statement`)), () => undefined)}>كشف حساب</button>}
                  <button className="btn small" onClick={() => setPay({ supplierId: s.id, name: s.name, amount: '', method: 'BANK', date: today(), reference: '' })}>سداد</button>
                  <button className="btn ghost small" onClick={() => setForm({ ...s, vatNumber: s.vatNumber ?? '', crNumber: s.crNumber ?? '', phone: s.phone ?? '', email: s.email ?? '', address: s.address ?? '', paymentTermsDays: String(s.paymentTermsDays) })}>تعديل</button>
                </td>
              </tr>
            ))}
            {!list.length && <tr><td colSpan={6} className="muted">لا يوجد موردون</td></tr>}
          </tbody>
          {!!list.length && !scoped && <tfoot><tr><td colSpan={4}><strong>إجمالي المستحق للموردين</strong></td><td><strong>{sar(total)}</strong></td><td /></tr></tfoot>}
        </table>
      </div>

      {form && (
        <Modal title={form.id ? 'تعديل مورد' : 'مورد جديد'} onClose={() => setForm(null)}
          footer={<><ErrorBox error={error} /><button className="btn" onClick={() => setForm(null)}>إلغاء</button><button className="btn primary" onClick={save}>حفظ</button></>}>
          <div className="fields">
            {field('name', 'الاسم *')}
            <div className="row-2">{field('vatNumber', 'الرقم الضريبي', true)}{field('crNumber', 'السجل التجاري', true)}</div>
            <div className="row-2">{field('phone', 'الجوال', true)}{field('email', 'البريد', true)}</div>
            {field('address', 'العنوان')}
            <div className="row-2">
              {field('paymentTermsDays', 'مدة السداد (أيام)', true)}
              <label className="inline check"><input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} /> نشط</label>
            </div>
          </div>
        </Modal>
      )}

      {link && (
        <Modal title={`أصناف المورد: ${link.name}`} onClose={() => setLink(null)}
          footer={<>
            <ErrorBox error={error} />
            <span className="muted small">{Object.keys(link.sel).length} صنف</span>
            <button className="btn" onClick={() => setLink(null)}>إلغاء</button>
            <button className="btn primary" onClick={() => run(() => put(`/admin/inventory/suppliers/${link.supplierId}/items`, {
              items: Object.entries(link.sel).map(([itemId, sku]) => ({ itemId, supplierSku: sku || undefined })),
            }), () => setLink(null))}>حفظ</button>
          </>}>
          <div className="toolbar">
            <input placeholder="بحث في الأصناف" value={link.q} onChange={(e) => setLink({ ...link, q: e.target.value })} style={{ flex: 1 }} />
          </div>
          <table>
            <thead><tr><th></th><th>الصنف</th><th>كود المورد</th></tr></thead>
            <tbody>
              {link.items.filter((i) => !link.q || i.name.includes(link.q)).map((i) => {
                const on = link.sel[i.id] !== undefined;
                return (
                  <tr key={i.id} className={on ? '' : 'dim'}>
                    <td><input type="checkbox" checked={on} onChange={(e) => {
                      const sel = { ...link.sel };
                      if (e.target.checked) sel[i.id] = ''; else delete sel[i.id];
                      setLink({ ...link, sel });
                    }} /></td>
                    <td>{i.name}</td>
                    <td>{on && <input dir="ltr" value={link.sel[i.id]} onChange={(e) => setLink({ ...link, sel: { ...link.sel, [i.id]: e.target.value } })} />}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Modal>
      )}

      {pay && (
        <Modal title={`سداد للمورد ${pay.name}`} onClose={() => setPay(null)}
          footer={<>
            <ErrorBox error={error} />
            <button className="btn" onClick={() => setPay(null)}>إلغاء</button>
            <button className="btn primary" disabled={!(Number(pay.amount) > 0)} onClick={() => run(() => post('/admin/inventory/supplier-payments', {
              supplierId: pay.supplierId, amount: Math.round(Number(sarToHalalas(pay.amount))), method: pay.method, date: pay.date, reference: pay.reference || undefined,
            }), () => setPay(null))}>تسجيل السداد</button>
          </>}>
          <div className="fields">
            <div className="row-2">
              <label>المبلغ (ر.س)<input dir="ltr" inputMode="decimal" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></label>
              <label>الطريقة
                <select value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value as 'CASH' | 'BANK' })}>
                  <option value="BANK">تحويل بنكي</option><option value="CASH">نقدًا</option>
                </select>
              </label>
            </div>
            <div className="row-2">
              <label>التاريخ<input type="date" value={pay.date} onChange={(e) => setPay({ ...pay, date: e.target.value })} /></label>
              <label>المرجع<input dir="ltr" value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} /></label>
            </div>
          </div>
        </Modal>
      )}

      {stmt && (
        <Modal size="wide" exportName={`كشف حساب ${stmt.supplier.name}`} title={`كشف حساب: ${stmt.supplier.name}`} onClose={() => setStmt(null)} footer={<button className="btn" onClick={() => setStmt(null)}>إغلاق</button>}>
          <table data-keep-order>
            <thead><tr><th>التاريخ</th><th>البيان</th><th>الرقم</th><th>مدين</th><th>دائن</th><th>الرصيد</th></tr></thead>
            <tbody>
              {stmt.lines.map((l, i) => (
                <tr key={i}>
                  <td className="small">{l.date.slice(0, 10)}</td>
                  <td>{TYPE[l.type]}{l.ref && <span className="muted small"> ({l.ref})</span>}</td>
                  <td dir="ltr"><code>{l.number}</code></td>
                  <td>{l.debit ? sar(l.debit) : ''}</td>
                  <td>{l.credit ? sar(l.credit) : ''}</td>
                  <td>{sar(l.balance)}</td>
                </tr>
              ))}
              {!stmt.lines.length && <tr><td colSpan={6} className="muted">لا توجد حركات</td></tr>}
            </tbody>
            <tfoot><tr><td colSpan={5}><strong>الرصيد المستحق</strong></td><td><strong>{sar(stmt.balance)}</strong></td></tr></tfoot>
          </table>
        </Modal>
      )}
    </Shell>
  );
}
