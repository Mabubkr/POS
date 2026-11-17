'use client';

import { useCallback, useEffect, useState } from 'react';
import { ErrorBox } from './Shell';
import { api, canAny, getSession, post, sar } from '../lib/api';

interface Rejection {
  id: string; kind: 'ORDER' | 'CASH'; orderNumber: number | null; total: number | null; reason: string; attempts: number;
  createdAt: string; branchName: string; deviceName: string;
}

/** سبب الرفض بلغة يفهمها المدير، مع الإجراء المقترح (السبب الفني يبقى ظاهرًا تحته) */
function explain(reason: string): string {
  if (reason.startsWith('unknown reference')) return 'الطلب يشير إلى صنف أو موظف أو طاولة لم تعد موجودة. أعد الصنف (أو فعّله) ثم أعد المعالجة.';
  if (reason.startsWith('subtotal mismatch') || reason.startsWith('total mismatch')) return 'مجاميع الطلب غير متسقة من الجهاز. حدّث تطبيق الكاشير، وتواصل مع الدعم إن تكرر.';
  if (reason.startsWith('underpaid') || reason.startsWith('split payments') || reason.startsWith('refund payment')) return 'مبالغ الدفع لا تطابق إجمالي الطلب.';
  if (reason.includes('tender') || reason.includes('payment method')) return 'طريقة الدفع غير مفعّلة الآن. فعّلها من «طرق الدفع» ثم أعد المعالجة.';
  if (reason.startsWith('refund')) return 'مرتجع لا يطابق طلبه الأصلي (غير موجود أو تجاوز المبلغ).';
  if (reason.includes('shift not found')) return 'وردية الحركة لم تصل من الجهاز بعد. أعد المعالجة بعد مزامنة الجهاز.';
  if (reason.includes('another device')) return 'معرّف الطلب مستخدم من جهاز آخر.';
  return 'رفضه الخادم.';
}

const when = (iso: string) => new Date(iso).toLocaleString('ar-SA-u-nu-latn', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** طلبات وحركات نقد رفضها الخادم: لا تضيع بصمت؛ تُعاد معالجتها بعد إصلاح السبب أو تُتجاهل بملاحظة */
export default function SyncRejections() {
  const allowed = canAny(getSession(), ['periods.close']);
  const [data, setData] = useState<{ open: number; items: Rejection[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!allowed) return;
    api<{ open: number; items: Rejection[] }>('/admin/sync-rejections').then(setData).catch(() => setData(null));
  }, [allowed]);
  useEffect(load, [load]);

  if (!allowed || !data || data.open === 0) return null;

  async function act(id: string, fn: () => Promise<{ ok: boolean; reason?: string | null }>, done: string) {
    setBusy(id); setError(null); setMsg(null);
    try {
      const r = await fn();
      if (r.ok) setMsg(done); else setError(`ما زال مرفوضًا: ${explain(r.reason ?? '')}`);
      load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  }

  return (
    <section className="card sr-card" aria-label="طلبات رفضها الخادم">
      <div className="sr-head">
        <strong>⚠ {data.open} {data.open === 1 ? 'عملية رفضها الخادم' : 'عمليات رفضها الخادم'}</strong>
        <span className="muted small">لم تدخل في التقارير بعد. أصلح السبب ثم «أعد المعالجة»، أو «تجاهل» مع ملاحظة.</span>
      </div>
      <ErrorBox error={error} />
      {msg && <div className="sr-ok">{msg}</div>}
      <div className="table-wrap">
        <table>
          <thead><tr><th>الفرع / الجهاز</th><th>النوع</th><th className="num">المبلغ</th><th>السبب</th><th>الوقت</th><th /></tr></thead>
          <tbody>
            {data.items.map((r) => (
              <tr key={r.id}>
                <td>{r.branchName}<div className="muted small">{r.deviceName}</div></td>
                <td>{r.kind === 'ORDER' ? `طلب #${r.orderNumber ?? '—'}` : 'حركة نقد'}</td>
                <td className="num">{r.total != null ? sar(r.total) : '—'}</td>
                <td>{explain(r.reason)}<div className="muted small" dir="ltr" style={{ textAlign: 'right' }}>{r.reason}{r.attempts > 1 ? ` · ${r.attempts} محاولات` : ''}</div></td>
                <td className="small">{when(r.createdAt)}</td>
                <td className="sr-actions">
                  <button className="btn small" disabled={busy === r.id} onClick={() => act(r.id, () => post(`/admin/sync-rejections/${r.id}/retry`, {}), 'تمت المعالجة ودخلت في التقارير')}>أعد المعالجة</button>
                  <button className="btn small ghost" disabled={busy === r.id} onClick={() => {
                    const note = prompt('سبب التجاهل (يظهر في سجل التدقيق):');
                    if (note && note.trim().length >= 3) act(r.id, () => post(`/admin/sync-rejections/${r.id}/dismiss`, { note }), 'تم التجاهل');
                  }}>تجاهل</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
