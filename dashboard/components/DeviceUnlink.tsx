'use client';

/**
 * فك ارتباط جهاز كاشير بالرمز (لنقله لفرع آخر أو تسليمه لشركة أخرى):
 * 1) «فك الارتباط»: الكاشير يتوقف عن فتح ورديات جديدة.
 * 2) بعد إغلاق الوردية ورفع كل العمليات يظهر رمز من 6 أرقام على شاشة الكاشير.
 * 3) يُكتب الرمز هنا: الخادم يتأكد أنه هذا الجهاز، وأنه متصل بلا عمليات معلّقة ولا وردية مفتوحة، ثم يلغي رمزه.
 *    الكاشير يمسح بيانات الفرع ويعود لشاشة الربط. الطلبات السابقة تبقى في النظام.
 */
import { useCallback, useEffect, useState } from 'react';
import { api, del, post } from '../lib/api';
import { ErrorBox } from './Shell';

interface Status {
  requested: boolean;
  requestedBy: string | null;
  codeShown: boolean;
  pending: number;
  openShifts: number;
  online: boolean;
}

export default function DeviceUnlink({ deviceId, name, onDone }: { deviceId: string; name: string; onDone: () => void }) {
  const [st, setSt] = useState<Status | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<Status>(`/admin/devices/${deviceId}/unlink`).then(setSt).catch((e) => setError((e as Error).message));
  }, [deviceId]);
  // الحالة تتغير على الجهاز (إغلاق الوردية، رفع العمليات، ظهور الرمز): تحديث كل 5 ثوانٍ
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  async function act(fn: () => Promise<unknown>, done = false) {
    setError(null);
    setBusy(true);
    try {
      await fn();
      if (done) onDone();
      else load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!st) return <div className="muted small">…</div>;
  if (!st.requested) return null;

  const steps: [boolean, string][] = [
    [st.online, st.online ? 'الجهاز متصل' : 'الجهاز غير متصل الآن — شغّله واتصل بالإنترنت'],
    [st.openShifts === 0, st.openShifts === 0 ? 'لا وردية مفتوحة' : 'أغلق الوردية المفتوحة على الجهاز (تقرير الإغلاق)'],
    [st.pending === 0, st.pending === 0 ? 'كل العمليات وصلت للخادم' : `${st.pending} عملية لم تصل بعد — تُرفع تلقائيًا`],
    [st.codeShown, st.codeShown ? 'ظهر رمز من 6 أرقام على شاشة الكاشير' : 'بانتظار ظهور الرمز على الكاشير'],
  ];

  return (
    <div className="card" style={{ padding: 10, marginTop: 6 }} data-testid="unlink-panel">
      <strong className="small">فك ارتباط «{name}»{st.requestedBy ? ` — طلبه ${st.requestedBy}` : ''}</strong>
      <p className="muted small" style={{ margin: '4px 0' }}>الجهاز لا يفتح ورديات جديدة حتى يكتمل الفصل أو يُلغى (الطلب ينتهي بعد 30 دقيقة).</p>
      <ul className="small" style={{ margin: '4px 0', paddingInlineStart: 18 }}>
        {steps.map(([ok, text]) => (
          <li key={text} style={{ color: ok ? 'var(--ok, #15803d)' : undefined }}>{ok ? '✓ ' : '… '}{text}</li>
        ))}
      </ul>
      <div className="row-actions" style={{ alignItems: 'center', gap: 6 }}>
        <input dir="ltr" inputMode="numeric" maxLength={6} placeholder="الرمز الظاهر على الكاشير" value={code}
          aria-label="رمز فك الارتباط" style={{ width: 190, letterSpacing: 4 }}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
        <button className="btn danger small" disabled={busy || code.length !== 6 || !st.codeShown}
          onClick={() => act(() => post(`/admin/devices/${deviceId}/unlink/confirm`, { code }), true)}>تأكيد فك الارتباط</button>
        <button className="btn ghost small" disabled={busy} onClick={() => act(() => del(`/admin/devices/${deviceId}/unlink`), true)}>إلغاء الطلب</button>
      </div>
      <ErrorBox error={error} />
    </div>
  );
}
