'use client';

import { useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import { api, post } from '../../lib/api';

interface Customer { id: string; name: string | null; phone: string; loyaltyPoints: number; createdAt: string }
interface Entry { id: string; kind: string; points: number; note: string | null; orderId: string | null; createdAt: string }
interface List { rows: Customer[]; total: number; page: number; pageSize: number }

const KIND: Record<string, string> = { EARN: 'نقاط طلب', REVERSE_VOID: 'عكس إلغاء', REVERSE_REFUND: 'عكس استرجاع', ADJUST: 'تسوية' };
const date = (s: string) => new Date(s).toLocaleString('ar-SA-u-nu-latn', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

/** العملاء المسجَّلون بجوالهم من الكاشير وأرصدة نقاطهم (على مستوى المنشأة كلها) */
export default function CustomersPage() {
  const [data, setData] = useState<List | null>(null);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<{ customer: Customer; entries: Entry[] } | null>(null);
  const [adj, setAdj] = useState({ points: '', note: '' });
  const [adjError, setAdjError] = useState<string | null>(null);

  const load = useCallback(() => api<List>(`/admin/customers?page=${page}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`)
    .then((d) => { setData(d); setError(null); }).catch((e) => setError(e.message)), [page, q]);
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);

  const show = (id: string) => api<{ customer: Customer; entries: Entry[] }>(`/admin/customers/${id}`).then((d) => { setOpen(d); setAdj({ points: '', note: '' }); setAdjError(null); }).catch((e) => setError(e.message));
  const adjust = async () => {
    if (!open) return;
    try {
      await post(`/admin/customers/${open.customer.id}/adjust`, { points: Math.trunc(Number(adj.points)), note: adj.note });
      await show(open.customer.id);
      await load();
    } catch (e) {
      setAdjError((e as Error).message);
    }
  };
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <Shell title="العملاء والولاء">
      <ErrorBox error={error} />
      <div className="toolbar">
        <input placeholder="بحث بالجوال أو الاسم" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} style={{ maxWidth: 320 }} />
        {data && <span className="faint small">{data.total.toLocaleString('en')} عميل</span>}
      </div>
      {!data ? <div className="empty">جارٍ التحميل…</div> : data.rows.length === 0 ? (
        <div className="card empty">لا عملاء بعد. فعّل الولاء من «بيانات المنشأة»، ثم يُسجَّل العميل تلقائيًا حين يُدخل الكاشير جواله عند الدفع.</div>
      ) : (
        <div className="table-scroll">
          <table>
            <thead><tr><th>الجوال</th><th>الاسم</th><th>النقاط</th><th>منذ</th></tr></thead>
            <tbody>
              {data.rows.map((c) => (
                <tr key={c.id} onClick={() => show(c.id)} style={{ cursor: 'pointer' }}>
                  <td dir="ltr" style={{ textAlign: 'start' }}>{c.phone}</td>
                  <td>{c.name ?? <span className="faint">—</span>}</td>
                  <td><strong>{c.loyaltyPoints.toLocaleString('en')}</strong></td>
                  <td className="faint small">{date(c.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && pages > 1 && (
        <div className="toolbar" style={{ marginTop: 12 }}>
          <button className="btn small" disabled={page <= 1} onClick={() => setPage(page - 1)}>السابق</button>
          <span className="small">{page} / {pages}</span>
          <button className="btn small" disabled={page >= pages} onClick={() => setPage(page + 1)}>التالي</button>
        </div>
      )}

      {open && (
        <Modal title={`${open.customer.name ?? 'عميل'} · ${open.customer.phone}`} onClose={() => setOpen(null)}
          footer={<button className="btn" onClick={() => setOpen(null)}>إغلاق</button>}>
          <p style={{ marginTop: 0 }}>الرصيد الحالي: <strong>{open.customer.loyaltyPoints.toLocaleString('en')}</strong> نقطة</p>
          <div className="fields">
            <label>تسوية يدوية (موجب يضيف وسالب يخصم)
              <input type="number" dir="ltr" value={adj.points} onChange={(e) => setAdj({ ...adj, points: e.target.value })} />
            </label>
            <label>السبب (يُسجَّل في الدفتر)
              <input value={adj.note} onChange={(e) => setAdj({ ...adj, note: e.target.value })} maxLength={200} />
            </label>
            <ErrorBox error={adjError} />
            <div><button className="btn primary" disabled={!Number(adj.points) || !adj.note.trim()} onClick={adjust}>تسجيل التسوية</button></div>
          </div>
          <h4>سجل النقاط</h4>
          {open.entries.length === 0 ? <p className="faint small">لا حركات بعد.</p> : (
            <div className="table-scroll" style={{ maxHeight: 260 }}>
              <table>
                <thead><tr><th>الحركة</th><th>النقاط</th><th>ملاحظة</th><th>الوقت</th></tr></thead>
                <tbody>
                  {open.entries.map((e) => (
                    <tr key={e.id}>
                      <td>{KIND[e.kind] ?? e.kind}</td>
                      <td dir="ltr" style={{ textAlign: 'start', color: e.points < 0 ? 'var(--danger)' : undefined }}>{e.points > 0 ? `+${e.points}` : e.points}</td>
                      <td className="small">{e.note ?? ''}</td>
                      <td className="faint small">{date(e.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Modal>
      )}
    </Shell>
  );
}
