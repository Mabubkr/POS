'use client';

import { InvItem } from '../lib/inventory';

/** محرر أسطر: صنف + كمية بالوحدة الأساسية */
export default function LinesEditor({ items, lines, onChange, unitOf, label = 'الكمية' }: {
  items: InvItem[];
  lines: { itemId: string; quantity: string }[];
  onChange: (l: { itemId: string; quantity: string }[]) => void;
  unitOf: (id: string) => string;
  label?: string;
}) {
  const set = (i: number, patch: Partial<{ itemId: string; quantity: string }>) =>
    onChange(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  return (
    <>
      <table className="lines-table">
        <thead><tr><th>الصنف</th><th>{label}</th><th></th></tr></thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td>
                <select className="item-select" value={l.itemId} onChange={(e) => set(i, { itemId: e.target.value })}>
                  <option value="">— اختر —</option>
                  {items.map((it) => <option key={it.id} value={it.id}>{it.name}</option>)}
                </select>
              </td>
              <td className="nowrap">
                <input dir="ltr" className="narrow" inputMode="decimal" value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value })} /> {unitOf(l.itemId)}
              </td>
              <td><button className="btn ghost small" aria-label="حذف" onClick={() => onChange(lines.filter((_, j) => j !== i))}>✕</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="btn small" onClick={() => onChange([...lines, { itemId: '', quantity: '' }])}>+ مكوّن</button>
    </>
  );
}
