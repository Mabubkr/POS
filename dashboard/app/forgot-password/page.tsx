'use client';

import { FormEvent, useState } from 'react';
import { ErrorBox } from '../../components/Shell';
import { post } from '../../lib/api';

/** طلب رابط إعادة تعيين كلمة المرور بالبريد. الرد واحد سواء كان البريد مسجّلًا أم لا */
export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ message: string }>('/auth/forgot', { email: email.trim() });
      setDone(r.message);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-wrap">
      <form className="card login" onSubmit={submit}>
        <a href="/login" className="small faint" style={{ alignSelf: 'flex-start' }}>→ تسجيل الدخول</a>
        <h1>نسيت كلمة المرور</h1>
        {done ? (
          <>
            <div className="ok-box">{done}</div>
            <p className="muted small">الرابط صالح 30 دقيقة ولمرة واحدة. لم يصلك؟ تأكد من مجلد الرسائل غير المرغوبة، أو اطلب من مدير النظام في منشأتك تعيينها.</p>
          </>
        ) : (
          <>
            <p className="muted">أدخل بريدك وسنرسل لك رابطًا لتعيين كلمة مرور جديدة.</p>
            <label>
              البريد الإلكتروني
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required dir="ltr" autoComplete="email" />
            </label>
            <ErrorBox error={error} />
            <button className="btn primary" disabled={busy}>{busy ? 'جارٍ الإرسال…' : 'أرسل الرابط'}</button>
          </>
        )}
      </form>
    </div>
  );
}
