'use client';

import { Fragment, useCallback, useEffect, useState } from 'react';
import { ErrorBox } from '../Shell';
import { PMe, ago, canDo, fmtDate, papi, ppost } from '../../lib/platform';

interface ErrorRow {
  id: string; source: string; message: string; detail: string | null; path: string | null; company: string | null;
  version: string | null; count: number; firstAt: string; lastAt: string; resolvedAt: string | null;
}
const SOURCES: [string, string][] = [['', 'كل المصادر'], ['SERVER', 'الخادم'], ['DASHBOARD', 'لوحة التحكم'], ['CASHIER', 'أجهزة الكاشير'], ['PLATFORM', 'لوحة المنصة']];
const label = (s: string) => SOURCES.find(([k]) => k === s)?.[1] ?? s;

export default function Errors({ me }: { me: PMe }) {
  const [rows, setRows] = useState<ErrorRow[]>([]);
  const [source, setSource] = useState('');
  const [state, setState] = useState<'open' | 'resolved' | 'all'>('open');
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(() => papi<ErrorRow[]>(`/errors?state=${state}&source=${source}&days=30`)
    .then((r) => { setRows(r); setLoaded(true); }).catch((e) => setError(e.message)), [state, source]);
  useEffect(() => { load(); }, [load]);

  const resolve = async (id: string) => {
    try { await ppost(`/errors/${id}/resolve`, {}); await load(); } catch (e) { setError((e as Error).message); }
  };

  return (
    <>
      <ErrorBox error={error} />
      <p className="muted" style={{ marginTop: 0 }}>
        الأخطاء غير المتوقعة تُسجَّل تلقائيًا من الخادم، ومن متصفحات مستخدمي لوحة التحكم، ومن تطبيق الكاشير. الخطأ المتكرر يظهر مرة واحدة بعدد مرات حدوثه،
        و«تمت المعالجة» يخفيه حتى يتكرر.
      </p>
      <div className="toolbar">
        <div className="seg">{SOURCES.map(([k, l]) => <button key={k} className={`btn small ${source === k ? 'on' : ''}`} onClick={() => setSource(k)}>{l}</button>)}</div>
        <div className="seg">
          {([['open', 'مفتوحة'], ['resolved', 'تمت معالجتها'], ['all', 'الكل']] as const).map(([k, l]) => <button key={k} className={`btn small ${state === k ? 'on' : ''}`} onClick={() => setState(k)}>{l}</button>)}
        </div>
      </div>
      <div className="card">
        <table>
          <thead><tr><th>الخطأ</th><th>المصدر</th><th>الشركة</th><th>المرات</th><th>آخر حدوث</th><th></th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <Fragment key={r.id}>
                <tr className={r.resolvedAt ? 'dim' : ''}>
                  <td>
                    <button className="link-btn" onClick={() => setOpen(open === r.id ? null : r.id)}>{r.message}</button>
                    {r.path && <div className="faint small" dir="ltr" style={{ textAlign: 'start' }}>{r.path}</div>}
                  </td>
                  <td className="small">{label(r.source)}</td>
                  <td className="small">{r.company ?? <span className="faint">—</span>}</td>
                  <td>{r.count}</td>
                  <td className="small nowrap">{ago(r.lastAt)}</td>
                  <td className="row-actions">
                    {!r.resolvedAt && canDo(me, 'errors.resolve') && <button className="btn small" onClick={() => resolve(r.id)}>تمت المعالجة</button>}
                  </td>
                </tr>
                {open === r.id && (
                  <tr className="detail-row"><td colSpan={6}>
                    <div className="small muted">أول حدوث {fmtDate(r.firstAt)} · آخر حدوث {fmtDate(r.lastAt)}{r.version ? ` · الإصدار ${r.version}` : ''}</div>
                    {r.detail && <pre className="stack" dir="ltr">{r.detail}</pre>}
                  </td></tr>
                )}
              </Fragment>
            ))}
            {loaded && !rows.length && <tr><td colSpan={6} className="empty">{state === 'open' ? 'لا أخطاء مفتوحة خلال 30 يومًا ✓' : 'لا شيء'}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
