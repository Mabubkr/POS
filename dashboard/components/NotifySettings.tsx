'use client';

import { useCallback, useEffect, useState } from 'react';
import { ErrorBox } from './Shell';
import { api, post, put } from '../lib/api';

interface Row { id: string; channel: 'EMAIL' | 'SMS'; to: string; subject: string | null; kind: string; status: string; attempts: number; lastError: string | null; createdAt: string; sentAt: string | null }
interface Data {
  settings: { notifyDigest: boolean; notifySms: boolean };
  providers: { email: string; sms: string; appUrl: boolean };
  rows: Row[];
}

const KIND: Record<string, string> = { PASSWORD_RESET: 'استعادة كلمة المرور', DIGEST: 'الملخص اليومي', TRIP_LINK: 'رابط الرحلة للسائق', TEST: 'تجربة' };
const STATUS: Record<string, [string, string]> = {
  SENT: ['أُرسلت', 'b-ok'], PENDING: ['بالانتظار', 'b-warn'], FAILED: ['فشلت', 'b-bad'], LOGGED: ['لم تُرسل (لا مزوّد)', 'b-warn'],
};

/** إعدادات الإشعارات: الملخص اليومي بالبريد، ورسائل الجوال للسائقين، وتجربة الإرسال وسجله */
export default function NotifySettings() {
  const [d, setD] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<{ channel: 'EMAIL' | 'SMS'; to: string }>({ channel: 'EMAIL', to: '' });
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api<Data>('/admin/notifications').then(setD).catch((e) => setError((e as Error).message)), []);
  useEffect(() => { load(); }, [load]);
  if (!d) return error ? <div className="card narrow-card mt"><ErrorBox error={error} /></div> : null;

  // يظهر التغيير فورًا، ويرجع إن رفضه الخادم
  const toggle = async (k: keyof Data['settings']) => {
    const before = d;
    setError(null);
    setD({ ...d, settings: { ...d.settings, [k]: !d.settings[k] } });
    try {
      await put('/admin/notifications/settings', { [k]: !before.settings[k] });
    } catch (e) {
      setD(before);
      setError((e as Error).message);
    }
  };
  const sendTest = async () => {
    setBusy(true); setError(null); setMsg(null);
    try {
      const r = await post<{ status: string; lastError?: string | null }>('/admin/notifications/test', test);
      setMsg(r.status === 'SENT' ? 'وصلت للمزوّد بنجاح' : r.status === 'LOGGED' ? 'لم تُرسل: لم يُضبط مزوّد على الخادم بعد' : `لم تُرسل${r.lastError ? ': ' + r.lastError : ''}`);
      await load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const prov = (p: string) => (p === 'log' ? <span className="badge b-warn">غير مضبوط</span> : <span className="badge b-ok">{p}</span>);

  return (
    <div className="card narrow-card mt">
      <h2>الإشعارات</h2>
      <p className="muted small">
        البريد: {prov(d.providers.email)} · رسائل الجوال: {prov(d.providers.sms)}
        {!d.providers.appUrl && <> · <span className="badge b-warn">رابط النظام غير مضبوط</span></>}
      </p>
      {(d.providers.email === 'log' || d.providers.sms === 'log' || !d.providers.appUrl) && (
        <p className="muted small">مزوّد البريد والرسائل ورابط النظام تُضبط على الخادم. حتى تُضبط تُسجَّل الرسائل هنا ولا تُرسل.</p>
      )}
      <div className="fields">
        <label className="inline check">
          <input type="checkbox" checked={d.settings.notifyDigest} onChange={() => toggle('notifyDigest')} />
          ملخص يومي بالبريد صباحًا لكل مستخدم بما ينتظره: طلبات توريد، إشعارات دائنة، تنبيهات الأسطول، فواتير لم تقبلها الهيئة
        </label>
        <label className="inline check">
          <input type="checkbox" checked={d.settings.notifySms} onChange={() => toggle('notifySms')} />
          إرسال رابط الرحلة برسالة لجوال السائق عند خروج الرحلة
        </label>
        <div className="row">
          <select value={test.channel} onChange={(e) => setTest({ ...test, channel: e.target.value as 'EMAIL' | 'SMS' })} aria-label="نوع التجربة">
            <option value="EMAIL">بريد</option>
            <option value="SMS">رسالة جوال</option>
          </select>
          <input dir="ltr" value={test.to} placeholder={test.channel === 'EMAIL' ? 'name@example.com' : '05xxxxxxxx'} aria-label="المستلم"
            onChange={(e) => setTest({ ...test, to: e.target.value })} />
          <button className="btn" disabled={busy || test.to.trim().length < 5} onClick={sendTest}>إرسال تجربة</button>
        </div>
        {msg && <div className="ok-box">{msg}</div>}
        <ErrorBox error={error} />
      </div>
      {d.rows.length > 0 && (
        <details className="mt">
          <summary>آخر الرسائل ({d.rows.length})</summary>
          <table>
            <thead><tr><th>الوقت</th><th>النوع</th><th>إلى</th><th>الحالة</th></tr></thead>
            <tbody>
              {d.rows.map((r) => {
                const [label, cls] = STATUS[r.status] ?? [r.status, ''];
                return (
                  <tr key={r.id}>
                    <td className="small">{new Date(r.createdAt).toLocaleString('ar-SA-u-nu-latn')}</td>
                    <td className="small">{KIND[r.kind] ?? r.kind}</td>
                    <td className="small" dir="ltr">{r.to}</td>
                    <td><span className={`badge ${cls}`} title={r.lastError ?? undefined}>{label}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}
