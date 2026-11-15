'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, post } from '../lib/api';
import { ErrorBox } from './Shell';

export interface Grant {
  id: string; mode: 'READ' | 'EDIT'; reason: string | null; ticketId: string | null; grantedByName: string; expiresAt: string;
  revokedAt: string | null; revokedByName: string | null; lastUsedAt: string | null; lastUsedBy: string | null; useCount: number;
  createdAt: string; state: 'ACTIVE' | 'EXPIRED' | 'REVOKED';
}

const fmt = (d: string) => new Date(d).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' });
export const modeLabel = (m: string) => (m === 'EDIT' ? 'قراءة وتعديل' : 'قراءة فقط');
const HOURS: [number, string][] = [[1, 'ساعة واحدة'], [4, '4 ساعات'], [24, 'يوم واحد'], [72, '3 أيام']];

/**
 * دخول فريق الدعم الفني: مدير المنشأة يمنح إذنًا مؤقتًا ويستطيع إلغاءه في أي لحظة.
 * [ticketId] يربط الإذن بتذكرة (يظهر لفريق الدعم داخلها).
 */
export default function SupportAccessCard({ ticketId, ticketNumber, compact }: { ticketId?: string; ticketNumber?: number; compact?: boolean }) {
  const [data, setData] = useState<{ active: Grant | null; history: Grant[] } | null>(null);
  const [form, setForm] = useState<{ hours: number; mode: 'READ' | 'EDIT'; reason: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api<{ active: Grant | null; history: Grant[] }>('/admin/support-access').then(setData).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const grant = () => form && run(async () => {
    await post('/admin/support-access', { hours: form.hours, mode: form.mode, reason: form.reason.trim() || undefined, ticketId });
    setForm(null);
    await load();
  });
  const revoke = (g: Grant) => {
    if (!confirm('إلغاء إذن فريق الدعم؟ أي جلسة مفتوحة الآن تتوقف خلال ثوانٍ.')) return;
    run(async () => { await post(`/admin/support-access/${g.id}/revoke`, {}); await load(); });
  };

  if (!data) return error ? <ErrorBox error={error} /> : null;
  const a = data.active;

  return (
    <section className={compact ? '' : 'card'} style={compact ? undefined : { marginBottom: 16 }}>
      {!compact && <h3 style={{ marginTop: 0 }}>دخول فريق الدعم الفني</h3>}
      {!compact && (
        <p className="muted small" style={{ marginTop: 0 }}>
          لا يستطيع فريق الدعم دخول حساب منشأتك إلا بإذن منك، لمدة تحددها، ويمكنك إلغاؤه في أي لحظة.
          كل دخول وكل تعديل يُسجَّل في «سجل التدقيق» باسم موظف الدعم، ولا يستطيع الدعم تغيير كلمات المرور أو رموز PIN.
        </p>
      )}
      <ErrorBox error={error} />
      {a ? (
        <div className="notice ok">
          <div>
            <strong>الإذن ساري ({modeLabel(a.mode)})</strong> حتى {fmt(a.expiresAt)} · منحه {a.grantedByName}
            {a.lastUsedAt
              ? <div className="small">آخر دخول: {a.lastUsedBy} · {fmt(a.lastUsedAt)} ({a.useCount} مرة)</div>
              : <div className="small">لم يدخل فريق الدعم بعد.</div>}
            {a.reason && <div className="small">السبب: {a.reason}</div>}
          </div>
          <button className="btn small danger" disabled={busy} onClick={() => revoke(a)}>إلغاء الإذن الآن</button>
        </div>
      ) : !form ? (
        <button className="btn primary" onClick={() => setForm({ hours: 4, mode: 'READ', reason: '' })}>السماح لفريق الدعم بالدخول</button>
      ) : null}

      {form && (
        <div className="card soft" style={{ marginTop: 12 }}>
          {a && <p className="small warn-text" style={{ marginTop: 0 }}>الإذن الجديد يحل محل الإذن الساري.</p>}
          {ticketNumber != null && <p className="small muted" style={{ marginTop: 0 }}>يُربط الإذن بالتذكرة #{ticketNumber} ويُكتب فيها إشعار لفريق الدعم.</p>}
          <div className="row-2">
            <label>المدة
              <select value={form.hours} onChange={(e) => setForm({ ...form, hours: Number(e.target.value) })}>
                {HOURS.map(([h, l]) => <option key={h} value={h}>{l}</option>)}
              </select>
            </label>
            <label>الصلاحية
              <select value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value as 'READ' | 'EDIT' })}>
                <option value="READ">قراءة فقط (موصى به)</option>
                <option value="EDIT">قراءة وتعديل</option>
              </select>
            </label>
          </div>
          {form.mode === 'EDIT' && <p className="small warn-text">يستطيع فريق الدعم تعديل الإعدادات والبيانات خلال المدة. كل تعديل يُسجَّل باسم موظف الدعم.</p>}
          <label className="mt">السبب (اختياري)<input value={form.reason} maxLength={300} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="مثل: مراجعة مشكلة المزامنة في فرع العليا" /></label>
          <div className="row-actions mt">
            <button className="btn primary" disabled={busy} onClick={grant}>منح الإذن</button>
            <button className="btn" onClick={() => setForm(null)}>إلغاء</button>
          </div>
        </div>
      )}
      {a && !form && <button className="btn small ghost mt" onClick={() => setForm({ hours: 4, mode: a.mode, reason: '' })}>تعديل المدة أو الصلاحية</button>}

      {!compact && data.history.some((g) => g.state !== 'ACTIVE') && (
        <details className="mt">
          <summary className="small">الأذونات السابقة</summary>
          <table>
            <thead><tr><th>منحه</th><th>الصلاحية</th><th>من</th><th>إلى</th><th>الحالة</th><th>الدخول</th></tr></thead>
            <tbody>
              {data.history.filter((g) => g.state !== 'ACTIVE').map((g) => (
                <tr key={g.id}>
                  <td>{g.grantedByName}</td>
                  <td className="small">{modeLabel(g.mode)}</td>
                  <td className="small nowrap">{fmt(g.createdAt)}</td>
                  <td className="small nowrap">{fmt(g.revokedAt ?? g.expiresAt)}</td>
                  <td className="small">{g.state === 'REVOKED' ? `أُلغي (${g.revokedByName ?? ''})` : 'انتهى'}</td>
                  <td className="small">{g.useCount ? `${g.useCount} مرة · ${g.lastUsedBy ?? ''}` : 'لم يُستخدم'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </section>
  );
}
