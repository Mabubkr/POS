'use client';

import { Fragment, useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox } from '../../../components/Shell';
import { api, sar } from '../../../lib/api';
import { today } from '../../../lib/inventory';
import { packLabel } from '../../../lib/supply';

interface Line {
  itemId: string; name: string; baseUnit: string; storageUnit: string | null; storageFactor: string;
  consumed: string; supplied: string; opening: string; gap: string; gapValue: number | null; coverage: number | null;
}
interface Row { branchId: string; branchName: string; franchiseeName: string; gapValue: number; gapItems: number; lines: Line[] }

const daysAgo = (n: number) => new Date(Date.now() + 3 * 3600_000 - n * 86400_000).toISOString().slice(0, 10);

/**
 * التزام الامتياز بالشراء من المنشأة: ما استهلكه الفرع نظريًا من مبيعات كاشيره (المبيعات × الوصفات)
 * مقابل رصيده في أول الفترة وما استلمه من المنشأة. الفرق شراء من خارجها.
 */
export default function CompliancePage() {
  const [from, setFrom] = useState(daysAgo(30));
  const [to, setTo] = useState(today());
  const [rows, setRows] = useState<Row[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await api<{ branches: Row[] }>(`/admin/supply/compliance?from=${from}&to=${to}`);
      setRows(r.branches);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [from, to]);
  useEffect(() => { load(); }, [load]);

  const total = (rows ?? []).reduce((s, r) => s + r.gapValue, 0);

  return (
    <Shell title="التزام الامتياز بالتوريد" exportInfo={`الفترة ${from} — ${to}`}>
      <div className="row-inline">
        <label>من<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>إلى<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      <p className="muted small">
        للمواد الإلزامية فقط: الاستهلاك النظري من مبيعات كاشير الفرع، مقابل رصيده أول الفترة وما استلمه من المنشأة.
        الزيادة تعني شراءً من خارج المنشأة، وتُقيَّم بسعر التوريد الساري.
      </p>
      <ErrorBox error={error} />
      {rows && rows.length > 0 && (
        <section className="kpis">
          <div className="kpi"><div className="kpi-label">فروع فيها فجوة</div><div className="kpi-value">{rows.filter((r) => r.gapItems).length}<small>من {rows.length}</small></div></div>
          <div className={`kpi ${total ? 'warn' : ''}`}><div className="kpi-label">قيمة التوريد المفقود (تقديري)</div><div className="kpi-value">{sar(total)}</div></div>
        </section>
      )}
      <div className="card">
        <table>
          <thead><tr><th>الفرع</th><th>شركة الامتياز</th><th>مواد فيها فجوة</th><th>القيمة التقديرية</th></tr></thead>
          <tbody>
            {(rows ?? []).map((r) => (
              <Fragment key={r.branchId}>
                <tr className="clickable" onClick={() => setOpen(open === r.branchId ? null : r.branchId)} aria-expanded={open === r.branchId}>
                  <td>{r.branchName}</td>
                  <td className="small">{r.franchiseeName}</td>
                  <td>{r.gapItems ? <span className="badge b-warn">{r.gapItems}</span> : <span className="badge b-ok">ملتزم</span>}</td>
                  <td>{r.gapValue ? sar(r.gapValue) : '—'}</td>
                </tr>
                {open === r.branchId && (
                  <tr>
                    <td colSpan={4}>
                      <table>
                        <thead><tr><th>المادة</th><th>الاستهلاك النظري</th><th>الرصيد أول الفترة</th><th>المستلم من المنشأة</th><th>الفجوة</th><th>التغطية</th></tr></thead>
                        <tbody>
                          {r.lines.map((l) => {
                            const p = (q: string) => packLabel(q, l.baseUnit, l.storageUnit, l.storageFactor);
                            return (
                              <tr key={l.itemId}>
                                <td>{l.name}</td><td className="small">{p(l.consumed)}</td><td className="small">{p(l.opening)}</td>
                                <td className="small">{p(l.supplied)}</td>
                                <td className={Number(l.gap) > 0 ? 'neg small' : 'small'}>{Number(l.gap) > 0 ? p(l.gap) : '—'}{l.gapValue ? <div>{sar(l.gapValue)}</div> : null}</td>
                                <td>{l.coverage == null ? '—' : `${l.coverage}%`}</td>
                              </tr>
                            );
                          })}
                          {!r.lines.length && <tr><td colSpan={6} className="muted">لا استهلاك ولا توريد في الفترة</td></tr>}
                        </tbody>
                      </table>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
            {rows && !rows.length && <tr><td colSpan={4} className="muted">لا فروع امتياز، أو لا مواد إلزامية</td></tr>}
            {!rows && !error && <tr><td colSpan={4} className="muted">جارٍ التحميل…</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="muted small">التقرير تقديري، ودقته من دقة وصفات المنيو: وصفة تزيد كمياتها عن الفعلي تُظهر فجوة غير حقيقية.</p>
    </Shell>
  );
}
