'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { API, Session, arValidation, saveSession } from '../../lib/api';

/**
 * بوابة دخول الدعم الفني: تُفتح من لوحة المنصة برمز مؤقت في رابط الصفحة (#t=…)،
 * فتحفظ الجلسة وتنتقل للوحة المنشأة. ولا يُحفظ الرمز في سجل المتصفح.
 */
export default function SupportSessionPage() {
  const [state, setState] = useState<'loading' | 'ended' | 'failed'>('loading');
  const [msg, setMsg] = useState('');

  useEffect(() => {
    const ended = new URLSearchParams(window.location.search).get('ended') === '1';
    const token = new URLSearchParams(window.location.hash.slice(1)).get('t');
    history.replaceState(null, '', window.location.pathname);
    if (!token) { setState(ended ? 'ended' : 'failed'); return; }
    fetch(`${API}/auth/me`, { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => {
        const data = await r.json().catch(() => null);
        if (!r.ok || !data?.support) throw new Error(data?.message ? arValidation(String(data.message)) : 'تعذّر بدء جلسة الدعم');
        saveSession(token, data as Session);
        window.location.replace('/');
      })
      .catch((e) => { setMsg((e as Error).message); setState('failed'); });
  }, []);

  return (
    <div className="login-wrap">
      <div className="login card" style={{ textAlign: 'center' }}>
        {state === 'loading' && <p>جارٍ فتح حساب المنشأة لفريق الدعم…</p>}
        {state === 'ended' && (
          <>
            <h1>انتهت جلسة الدعم الفني</h1>
            <p className="muted">انتهت مدة إذن المنشأة أو أُلغي، أو أنهيت الجلسة. لا يمكن الدخول مرة أخرى إلا بإذن ساري منها.</p>
            <Link className="btn primary" href="/platform">العودة للوحة المنصة</Link>
          </>
        )}
        {state === 'failed' && (
          <>
            <h1>تعذّر بدء جلسة الدعم</h1>
            <p className="muted">{msg || 'الرابط غير صالح أو انتهت صلاحيته. ابدأ الجلسة من جديد من تفاصيل الشركة في لوحة المنصة.'}</p>
            <Link className="btn primary" href="/platform">العودة للوحة المنصة</Link>
          </>
        )}
      </div>
    </div>
  );
}
