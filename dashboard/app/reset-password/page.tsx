'use client';

import { FormEvent, useEffect, useState } from 'react';
import { ErrorBox } from '../../components/Shell';
import { post } from '../../lib/api';

/** تعيين كلمة مرور جديدة من رابط البريد (?t=). الرابط لمرة واحدة ويُبطل الجلسات السابقة */
export default function ResetPasswordPage() {
  const [token, setToken] = useState<string | null>(null);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // القراءة من العنوان في المتصفح (يعمل مع البناء الثابت)، ثم إخفاء الرمز من شريط العنوان
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('t') ?? '';
    setToken(t);
    if (t) window.history.replaceState(null, '', window.location.pathname);
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pw.length < 8) return setError('كلمة المرور 8 أحرف على الأقل');
    if (pw !== pw2) return setError('كلمتا المرور غير متطابقتين');
    setBusy(true);
    setError(null);
    try {
      await post('/auth/reset', { token, password: pw });
      setDone(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (token === null) return null;
  return (
    <div className="login-wrap">
      <form className="card login" onSubmit={submit}>
        <h1>كلمة مرور جديدة</h1>
        {done ? (
          <>
            <div className="ok-box">تم تعيين كلمة المرور، وسُجّل خروجك من كل الأجهزة الأخرى.</div>
            <a className="btn primary" href="/login">تسجيل الدخول</a>
          </>
        ) : !token ? (
          <>
            <p className="muted">الرابط غير مكتمل. افتحه من البريد مباشرة، أو اطلب رابطًا جديدًا.</p>
            <a className="btn" href="/forgot-password">طلب رابط جديد</a>
          </>
        ) : (
          <>
            <label>
              كلمة المرور الجديدة (8 أحرف على الأقل)
              <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} required dir="ltr" autoComplete="new-password" />
            </label>
            <label>
              تأكيدها
              <input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} required dir="ltr" autoComplete="new-password" />
            </label>
            <ErrorBox error={error} />
            {error && <a className="small" href="/forgot-password">طلب رابط جديد</a>}
            <button className="btn primary" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ'}</button>
          </>
        )}
      </form>
    </div>
  );
}
