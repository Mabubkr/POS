'use client';

import { useEffect, useState } from 'react';
import { api, Branch, sar } from '../../../lib/api';
import { qtyLabel } from '../../../lib/inventory';

type Sub = 'movement' | 'variance' | 'below' | 'waste' | 'unused';
const SUBS: [Sub, string][] = [
  ['movement', 'حركة الخامات'], ['variance', 'فروقات الجرد'], ['below', 'تحت حد إعادة الطلب'], ['waste', 'هدر الخامات'], ['unused', 'أصناف راكدة'],
];

/** تجميع أنواع الحركة في أعمدة مقروءة */
const GROUPS: { key: string; label: string; types: string[] }[] = [
  { key: 'purchase', label: 'مشتريات', types: ['PURCHASE', 'PURCHASE_RETURN'] },
  { key: 'supply', label: 'توريد وتحويل', types: ['TRANSFER_IN', 'TRANSFER_OUT', 'SUPPLY_SALE', 'SUPPLY_RECEIPT'] },
  { key: 'production', label: 'تصنيع (صافي)', types: ['PRODUCTION_IN', 'PRODUCTION_OUT'] },
  { key: 'sale', label: 'استهلاك البيع', types: ['SALE', 'SALE_REVERSAL'] },
  { key: 'waste', label: 'هدر', types: ['WASTE'] },
  { key: 'count', label: 'تسوية جرد', types: ['COUNT_ADJUST'] },
  { key: 'other', label: 'أخرى', types: ['OPENING', 'COST_VARIANCE'] },
];

interface Movement {
  from: string; to: string; totals: { openingValue: number; closingValue: number };
  rows: { itemId: string; item: string; baseUnit: string; openingQty: number; openingValue: number; closingQty: number; closingValue: number; types: Record<string, { qty: number; value: number }> }[];
}
interface Variance { shortage: number; surplus: number; rows: { itemId: string; item: string; baseUnit: string; branch: string; qty: number; value: number; counts: number; last: string }[] }
interface Below { totalShortfallValue: number; rows: { itemId: string; item: string; baseUnit: string; branch: string; quantity: number; min: number; source: 'par' | 'item'; shortfall: number; shortfallValue: number }[] }
interface Waste { wasteValue: number; consumedValue: number; wastePct: number; rows: { itemId: string; item: string; baseUnit: string; qty: number; value: number; entries: number }[]; reasons: { reason: string; value: number; entries: number }[] }
interface Unused { totalValue: number; rows: { itemId: string; item: string; baseUnit: string; branch: string; quantity: number; value: number; lastOut: string | null; idleDays: number | null }[] }

const sign = (n: number) => (n > 0 ? '+' : '');
const cls = (n: number) => (n < 0 ? 'neg' : n > 0 ? 'pos' : '');

export default function Analytics({ branches, from, to, dates, setError }: {
  branches: Branch[]; from: string; to: string; dates: React.ReactNode; setError: (m: string | null) => void;
}) {
  const [sub, setSub] = useState<Sub>('movement');
  const [branchId, setBranchId] = useState(''); // فارغ = كل الفروع
  const [days, setDays] = useState('30');
  const [mv, setMv] = useState<Movement | null>(null);
  const [va, setVa] = useState<Variance | null>(null);
  const [be, setBe] = useState<Below | null>(null);
  const [wa, setWa] = useState<Waste | null>(null);
  const [un, setUn] = useState<Unused | null>(null);

  useEffect(() => {
    setError(null);
    const q = (o: Record<string, string>) => new URLSearchParams(Object.fromEntries(Object.entries(o).filter(([, v]) => v))).toString();
    const fail = (e: Error) => setError(e.message);
    const base = '/admin/inventory/reports';
    if (sub === 'movement') api<Movement>(`${base}/movement-summary?${q({ from, to, branchId })}`).then(setMv).catch(fail);
    if (sub === 'variance') api<Variance>(`${base}/count-variance?${q({ from, to, branchId })}`).then(setVa).catch(fail);
    if (sub === 'below') api<Below>(`${base}/below-reorder?${q({ branchId })}`).then(setBe).catch(fail);
    if (sub === 'waste') api<Waste>(`${base}/waste?${q({ from, to, branchId })}`).then(setWa).catch(fail);
    if (sub === 'unused') api<Unused>(`${base}/unused?${q({ days, branchId })}`).then(setUn).catch(fail);
  }, [sub, branchId, from, to, days, setError]);

  const needsDates = sub === 'movement' || sub === 'variance' || sub === 'waste';
  return (
    <>
      <div className="tabs sub">
        {SUBS.map(([k, l]) => <button key={k} className={`tab ${sub === k ? 'on' : ''}`} onClick={() => setSub(k)}>{l}</button>)}
      </div>
      <div className="toolbar">
        <select value={branchId} onChange={(e) => setBranchId(e.target.value)} aria-label="الفرع">
          <option value="">كل الفروع</option>
          {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        {needsDates && dates}
        {sub === 'unused' && (
          <label className="inline">بلا خروج منذ
            <select value={days} onChange={(e) => setDays(e.target.value)}>
              {['14', '30', '60', '90', '180'].map((d) => <option key={d} value={d}>{d} يومًا</option>)}
            </select>
          </label>
        )}
      </div>

      {sub === 'movement' && mv && (
        <div className="card">
          <p className="muted small">رصيد أول المدة + حركات كل نوع = رصيد آخر المدة (بالكميات). القيم بالتكلفة المتوسطة وقت كل حركة.</p>
          <div className="table-scroll">
            <table>
              <thead><tr>
                <th>الصنف</th><th>رصيد أول المدة</th>
                {GROUPS.map((g) => <th key={g.key}>{g.label}</th>)}
                <th>رصيد آخر المدة</th><th>قيمته</th>
              </tr></thead>
              <tbody>
                {mv.rows.map((r) => (
                  <tr key={r.itemId}>
                    <td><strong>{r.item}</strong></td>
                    <td>{qtyLabel(r.openingQty, r.baseUnit)}</td>
                    {GROUPS.map((g) => {
                      const qty = g.types.reduce((s, t) => s + (r.types[t]?.qty ?? 0), 0);
                      return <td key={g.key} className={cls(qty)}>{qty ? `${sign(qty)}${qtyLabel(Math.round(qty * 1000) / 1000, r.baseUnit)}` : '—'}</td>;
                    })}
                    <td>{qtyLabel(r.closingQty, r.baseUnit)}</td>
                    <td>{sar(r.closingValue)}</td>
                  </tr>
                ))}
                {!mv.rows.length && <tr><td colSpan={GROUPS.length + 4} className="muted">لا توجد حركات في هذه الفترة</td></tr>}
                {mv.rows.length > 0 && (
                  <tr><td><strong>الإجمالي</strong></td><td colSpan={GROUPS.length + 1}>{sar(mv.totals.openingValue)} (قيمة أول المدة)</td><td></td><td><strong>{sar(mv.totals.closingValue)}</strong></td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {sub === 'variance' && va && (
        <div className="card">
          <p className="small">نقص: <strong className="neg">{sar(Math.abs(va.shortage))}</strong> · زيادة: <strong className="pos">{sar(va.surplus)}</strong></p>
          <table>
            <thead><tr><th>الصنف</th><th>الفرع</th><th>الفرق بالكمية</th><th>القيمة</th><th>عدد الجرود</th><th>آخر جرد</th></tr></thead>
            <tbody>
              {va.rows.map((r) => (
                <tr key={r.itemId + r.branch}>
                  <td><strong>{r.item}</strong></td><td>{r.branch}</td>
                  <td className={cls(r.qty)}>{sign(r.qty)}{qtyLabel(r.qty, r.baseUnit)}</td>
                  <td className={cls(r.value)}>{sar(r.value)}</td><td>{r.counts}</td>
                  <td className="small">{new Date(r.last).toLocaleDateString('en-GB')}</td>
                </tr>
              ))}
              {!va.rows.length && <tr><td colSpan={6} className="muted">لا توجد فروقات جرد في هذه الفترة</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {sub === 'below' && be && (
        <div className="card">
          <p className="muted small">الحد المعتمد: مستوى الفرع (أدنى/أعلى) إن وُجد، وإلا حد إعادة الطلب في بطاقة الصنف. النقص = الفرق للوصول إلى الحد الأعلى (أو الحد نفسه).</p>
          <p className="small">قيمة النقص الإجمالية: <strong>{sar(be.totalShortfallValue)}</strong></p>
          <table>
            <thead><tr><th>الصنف</th><th>الفرع</th><th>الرصيد</th><th>الحد الأدنى</th><th>المصدر</th><th>النقص</th><th>قيمته</th></tr></thead>
            <tbody>
              {be.rows.map((r) => (
                <tr key={r.itemId + r.branch}>
                  <td><strong>{r.item}</strong></td><td>{r.branch}</td>
                  <td className="neg">{qtyLabel(r.quantity, r.baseUnit)}</td><td>{qtyLabel(r.min, r.baseUnit)}</td>
                  <td className="small">{r.source === 'par' ? 'مستوى الفرع' : 'حد الصنف'}</td>
                  <td>{qtyLabel(r.shortfall, r.baseUnit)}</td><td>{sar(r.shortfallValue)}</td>
                </tr>
              ))}
              {!be.rows.length && <tr><td colSpan={7} className="muted">لا توجد أصناف تحت الحد</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {sub === 'waste' && wa && (
        <div className="card">
          <p className="small">
            قيمة الهدر: <strong className="neg">{sar(wa.wasteValue)}</strong> · نسبته من (الاستهلاك + الهدر): <strong>{wa.wastePct}%</strong> · استهلاك البيع: {sar(wa.consumedValue)}
          </p>
          <table>
            <thead><tr><th>الصنف</th><th>الكمية المهدرة</th><th>القيمة</th><th>عدد الحالات</th></tr></thead>
            <tbody>
              {wa.rows.map((r) => (
                <tr key={r.itemId}><td><strong>{r.item}</strong></td><td>{qtyLabel(r.qty, r.baseUnit)}</td><td>{sar(r.value)}</td><td>{r.entries}</td></tr>
              ))}
              {!wa.rows.length && <tr><td colSpan={4} className="muted">لا هدر مسجّل في هذه الفترة</td></tr>}
            </tbody>
          </table>
          {wa.reasons.length > 0 && (
            <>
              <h3 className="mt">أكثر الأسباب</h3>
              <table>
                <thead><tr><th>السبب</th><th>القيمة</th><th>عدد الحالات</th></tr></thead>
                <tbody>{wa.reasons.map((r) => <tr key={r.reason}><td>{r.reason}</td><td>{sar(Math.abs(r.value))}</td><td>{r.entries}</td></tr>)}</tbody>
              </table>
            </>
          )}
        </div>
      )}

      {sub === 'unused' && un && (
        <div className="card">
          <p className="muted small">أصناف لها رصيد ولم يخرج منها شيء (بيع، هدر، تصنيع، تحويل) خلال المدة المختارة. هذا مال محبوس في المخزن.</p>
          <p className="small">قيمة الرصيد الراكد: <strong>{sar(un.totalValue)}</strong></p>
          <table>
            <thead><tr><th>الصنف</th><th>الفرع</th><th>الرصيد</th><th>القيمة</th><th>آخر خروج</th><th>أيام الركود</th></tr></thead>
            <tbody>
              {un.rows.map((r) => (
                <tr key={r.itemId + r.branch}>
                  <td><strong>{r.item}</strong></td><td>{r.branch}</td><td>{qtyLabel(r.quantity, r.baseUnit)}</td><td>{sar(r.value)}</td>
                  <td className="small">{r.lastOut ? new Date(r.lastOut).toLocaleDateString('en-GB') : 'لم يخرج أبدًا'}</td>
                  <td>{r.idleDays ?? '—'}</td>
                </tr>
              ))}
              {!un.rows.length && <tr><td colSpan={6} className="muted">لا توجد أصناف راكدة</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
