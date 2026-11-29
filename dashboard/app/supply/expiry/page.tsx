'use client';

import { useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox } from '../../../components/Shell';
import { api, Branch, sar } from '../../../lib/api';
import { packLabel } from '../../../lib/supply';
import { arDays } from '../../../lib/arabic';

interface Row {
  itemId: string; name: string; baseUnit: string; storageUnit: string | null; storageFactor: string;
  expiryDate: string; qty: string; value: number; daysLeft: number;
}
interface Report { rows: Row[]; expiredValue: number; soonValue: number; unknownLots: number }

/**
 * الصلاحية: الدفعات المنتهية والقريبة من الانتهاء في موقع. الرصيد يُنسب لأحدث الواردات،
 * وما خرج يُعدّ من الأقرب انتهاءً، فالقائمة تقديرية بدقة الصرف بالأقرب انتهاءً.
 */
export default function ExpiryPage() {
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branchId, setBranchId] = useState('');
  const [days, setDays] = useState('7');
  const [rep, setRep] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Branch[]>('/admin/branches').then((b) => {
      const open = b.filter((x) => x.status !== 'CLOSED');
      // المستودعات أولًا: هي أكثر من يحتاج التقرير
      open.sort((x, y) => Number((x.locationType ?? 'STORE') === 'STORE') - Number((y.locationType ?? 'STORE') === 'STORE'));
      setBranches(open);
      setBranchId((cur) => cur || open[0]?.id || '');
    }).catch((e) => setError((e as Error).message));
  }, []);

  const load = useCallback(async () => {
    if (!branchId) return;
    setError(null);
    try {
      setRep(await api<Report>(`/admin/supply/expiring/${branchId}?days=${Number(days) || 0}`));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [branchId, days]);
  useEffect(() => { load(); }, [load]);

  const name = branches.find((b) => b.id === branchId)?.name ?? '';
  return (
    <Shell title="الصلاحية والدفعات" exportInfo={`${name} — خلال ${arDays(Number(days))}`}>
      <div className="row-inline">
        <label>الموقع
          <select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
        <label>ينتهي خلال
          <select value={days} onChange={(e) => setDays(e.target.value)}>
            {['3', '7', '14', '30', '60'].map((d) => <option key={d} value={d}>{arDays(Number(d))}</option>)}
          </select>
        </label>
      </div>
      <ErrorBox error={error} />
      {rep && (
        <section className="kpis">
          <div className={`kpi ${rep.expiredValue ? 'warn' : ''}`}><div className="kpi-label">منتهٍ في الرصيد</div><div className="kpi-value">{sar(rep.expiredValue)}</div></div>
          <div className="kpi"><div className="kpi-label">ينتهي خلال {arDays(Number(days))}</div><div className="kpi-value">{sar(rep.soonValue)}</div></div>
        </section>
      )}
      <div className="card">
        <table data-keep-order>
          <thead><tr><th>الصنف</th><th>تاريخ الانتهاء</th><th>المتبقي</th><th>الكمية</th><th>القيمة</th></tr></thead>
          <tbody>
            {(rep?.rows ?? []).map((r) => (
              <tr key={`${r.itemId}-${r.expiryDate}`}>
                <td>{r.name}</td>
                <td dir="ltr" className="mono">{r.expiryDate}</td>
                <td>{r.daysLeft < 0 ? <span className="badge b-err">منتهٍ منذ {arDays(-r.daysLeft)}</span>
                  : r.daysLeft === 0 ? <span className="badge b-err">ينتهي اليوم</span>
                    : <span className={`badge ${r.daysLeft <= 3 ? 'b-warn' : ''}`}>{arDays(r.daysLeft)}</span>}</td>
                <td className="small">{packLabel(r.qty, r.baseUnit, r.storageUnit, r.storageFactor)}</td>
                <td>{sar(r.value)}</td>
              </tr>
            ))}
            {rep && !rep.rows.length && <tr><td colSpan={5} className="muted">لا دفعات تنتهي خلال {arDays(Number(days))}</td></tr>}
            {!rep && !error && <tr><td colSpan={5} className="muted">جارٍ التحميل…</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="muted small">
        تاريخ الدفعة من الاستلام (أو صلاحية الصنف من يوم الاستلام إن لم يُكتب). الصرف من المستودع يقترح الأقرب انتهاءً ويورّث تاريخه للفرع.
        {rep?.unknownLots ? ` ${rep.unknownLots} دفعة بلا صلاحية معروفة لا تظهر هنا: حدّد مدة صلاحية أصنافها.` : ''}
      </p>
    </Shell>
  );
}
