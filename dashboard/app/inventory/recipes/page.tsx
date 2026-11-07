'use client';

import { useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../../components/Shell';
import LinesEditor from '../../../components/LinesEditor';
import { api, put, sar } from '../../../lib/api';
import { InvItem } from '../../../lib/inventory';

interface Recipe {
  productId: string;
  name: string;
  price: number;
  netPrice: number;
  cost: number;
  costPercent: number | null;
  lines: { itemId: string; name: string; baseUnit: string; quantity: string; unitCost: string; cost: number }[];
}

export default function RecipesPage() {
  const [list, setList] = useState<Recipe[]>([]);
  const [items, setItems] = useState<InvItem[]>([]);
  const [edit, setEdit] = useState<{ productId: string; name: string; lines: { itemId: string; quantity: string }[] } | null>(null);
  const [filter, setFilter] = useState<'all' | 'missing'>('all');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [r, i] = await Promise.all([api<Recipe[]>('/admin/inventory/recipes'), api<InvItem[]>('/admin/inventory/items')]);
      setList(r);
      setItems(i);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function save() {
    if (!edit) return;
    setError(null);
    try {
      await put(`/admin/inventory/recipes/${edit.productId}`, { lines: edit.lines.filter((l) => l.itemId && Number(l.quantity) > 0) });
      setEdit(null);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const rows = list.filter((r) => filter === 'all' || !r.lines.length);
  const tone = (p: number | null) => (p == null ? '' : p > 40 ? 'b-err' : p > 32 ? 'b-warn' : 'b-ok');

  return (
    <Shell title="وصفات المنيو">
      <p className="muted">
        الوصفة تحدد المكونات التي تُخصم من مخزون الفرع تلقائيًا مع كل صنف مُباع، وتحسب تكلفة الطبق ونسبتها من سعر البيع
        (بمتوسط التكلفة الحالي).
      </p>
      <div className="toolbar">
        <div className="seg">
          <button className={`btn small ${filter === 'all' ? 'on' : ''}`} onClick={() => setFilter('all')}>الكل ({list.length})</button>
          <button className={`btn small ${filter === 'missing' ? 'on' : ''}`} onClick={() => setFilter('missing')}>بدون وصفة ({list.filter((r) => !r.lines.length).length})</button>
        </div>
      </div>
      <ErrorBox error={edit ? null : error} />
      <div className="card">
        <table>
          <thead><tr><th>الصنف</th><th>سعر البيع (قبل الضريبة)</th><th>المكونات</th><th>تكلفة الطبق</th><th>نسبة التكلفة</th><th></th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.productId}>
                <td><strong>{r.name}</strong></td>
                <td>{sar(r.netPrice)}</td>
                <td className="small">{r.lines.map((l) => l.name).join('، ') || <span className="muted">—</span>}</td>
                <td>{r.lines.length ? sar(r.cost) : '—'}</td>
                <td>{r.lines.length && r.costPercent != null ? <span className={`badge ${tone(r.costPercent)}`}>{r.costPercent}%</span> : '—'}</td>
                <td><button className="btn small" onClick={() => setEdit({ productId: r.productId, name: r.name, lines: r.lines.map((l) => ({ itemId: l.itemId, quantity: String(Number(l.quantity)) })) })}>
                  {r.lines.length ? 'تعديل' : 'إضافة وصفة'}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {edit && (
        <Modal size="wide" title={`وصفة: ${edit.name}`} onClose={() => setEdit(null)}
          footer={<><ErrorBox error={error} /><button className="btn" onClick={() => setEdit(null)}>إلغاء</button><button className="btn primary" onClick={save}>حفظ</button></>}>
          <p className="muted small">الكميات لكل طبق واحد، بالوحدة الأساسية لكل صنف.</p>
          <LinesEditor items={items.filter((i) => i.isActive)} lines={edit.lines} onChange={(lines) => setEdit({ ...edit, lines })}
            unitOf={(id) => items.find((i) => i.id === id)?.baseUnit ?? ''} label="الكمية لكل طبق" />
        </Modal>
      )}
    </Shell>
  );
}
