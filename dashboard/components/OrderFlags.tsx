'use client';

import { useCallback, useEffect, useState } from 'react';
import { ErrorBox } from './Shell';
import { api, post, sar } from '../lib/api';
import { arDays } from '../lib/arabic';

/**
 * م4: طلبات وصلت من الأجهزة وتخالف المنيو أو الصلاحيات. الطلب نفسه مقبول (البيع تمّ)، والتنبيه
 * للمراجعة: سعر أقل من المنيو، صنف أو إضافة غير موجودة، خصم أو إلغاء أو مرتجع بموافقة بلا صلاحية.
 */
interface Flag {
  id: string; kind: string; label: string; amount: number; text: string; createdAt: string;
  branch: string | null; cashier: string | null; reviewedAt: string | null; reviewedBy: string | null; reviewNote: string | null;
  order: { id: string; orderNumber: number; invoiceNumber: string | null; total: number; status: string; createdAt: string };
}
interface Flags { days: number; open: { kind: string; label: string; count: number; amount: number }[]; items: Flag[] }

const SEVERE = new Set(['UNKNOWN_PRODUCT', 'DISCOUNT_NO_APPROVER', 'DISCOUNT_UNAUTHORIZED', 'VOID_UNAUTHORIZED', 'REFUND_UNAUTHORIZED', 'UNKNOWN_USER']);
const STATUS: Record<string, string> = { PAID: 'مدفوع', VOIDED: 'ملغى', REFUNDED: 'مرتجع', OPEN: 'مفتوح' };
const when = (iso: string) => new Date(iso).toLocaleString('ar-SA-u-nu-latn', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export default function OrderFlags({ days }: { days: number }) {
  const [open, setOpen] = useState(true);
  const [kind, setKind] = useState('');
  const [d, setD] = useState<Flags | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    api<Flags>(`/admin/insights/flags?days=${days}&open=${open ? 1 : 0}`).then(setD).catch((e) => setError(e.message));
  }, [days, open]);
  useEffect(() => { setD(null); setError(null); load(); }, [load]);

  async function review(f: Flag) {
    const note = window.prompt(`مراجعة: ${f.label} — طلب #${f.order.orderNumber}\nملاحظة (اختيارية):`, '');
    if (note === null) return;
    setBusy(f.id);
    try { await post(`/admin/insights/flags/${f.id}/review`, { note }); load(); } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  }

  const items = (d?.items ?? []).filter((f) => !kind || f.kind === kind);
  const total = d?.open.reduce((t, g) => t + g.count, 0) ?? 0;

  return (
    <section className="card of-card">
      <div className="of-head">
        <div>
          <h3>طلبات تخالف المنيو أو الصلاحيات</h3>
          <p className="muted small">الطلب يُقبل لأن البيع تمّ (ولو بدون إنترنت)، ويُنبَّه عليه هنا للمراجعة. {total ? <strong>{total} تنبيهًا مفتوحًا.</strong> : null}</p>
        </div>
        <label className="switch small">
          <input type="checkbox" checked={!open} onChange={(e) => setOpen(!e.target.checked)} /> إظهار ما رُوجع
        </label>
      </div>
      <ErrorBox error={error} />
      {d && d.open.length > 0 && (
        <div className="chips of-kinds">
          <button className={`chip ${kind === '' ? 'on' : ''}`} onClick={() => setKind('')}>الكل</button>
          {d.open.map((g) => (
            <button key={g.kind} className={`chip ${kind === g.kind ? 'on' : ''}`} onClick={() => setKind(g.kind)}>
              {g.label} <span className="faint">{g.count}{g.amount ? ` · ${sar(g.amount)}` : ''}</span>
            </button>
          ))}
        </div>
      )}
      {!d && !error && <div className="empty">جارٍ التحميل…</div>}
      {d && !items.length && <div className="empty">لا طلبات مخالفة {open ? 'تنتظر المراجعة ' : ''}في آخر {arDays(days)}. ✓</div>}
      {items.length > 0 && (
        <table>
          <thead><tr><th>التنبيه</th><th>الطلب</th><th>الكاشير / الفرع</th><th>الأثر</th><th>التفاصيل</th><th /></tr></thead>
          <tbody>
            {items.map((f) => (
              <tr key={f.id} className={f.reviewedAt ? 'dim' : ''}>
                <td><span className={`badge ${SEVERE.has(f.kind) ? 'b-err' : 'b-warn'}`}>{f.label}</span></td>
                <td className="nowrap">
                  #{f.order.orderNumber} <span className="faint small">{STATUS[f.order.status] ?? f.order.status}</span>
                  <div className="faint small" dir="ltr">{f.order.invoiceNumber ?? ''}</div>
                  <div className="faint small">{when(f.order.createdAt)}</div>
                </td>
                <td>{f.cashier ?? '—'}<div className="faint small">{f.branch ?? ''}</div></td>
                <td className="nowrap">{f.amount ? sar(f.amount) : '—'}</td>
                <td className="small">{f.text}</td>
                <td className="nowrap">
                  {f.reviewedAt
                    ? <span className="faint small" title={f.reviewNote ?? ''}>رُوجع{f.reviewedBy ? ` — ${f.reviewedBy}` : ''}{f.reviewNote ? `: ${f.reviewNote}` : ''}</span>
                    : <button className="btn small" disabled={busy === f.id} onClick={() => review(f)}>تمت المراجعة</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
