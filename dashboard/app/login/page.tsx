'use client';

import { useRouter } from 'next/navigation';
import { FormEvent, useState } from 'react';
import { ErrorBox } from '../../components/Shell';
import { post, saveSession, Session } from '../../lib/api';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await post<Session & { token: string }>('/auth/login', { email, password });
      saveSession(res.token, { user: res.user, company: res.company });
      router.replace(res.user.mustChangePassword ? '/account' : '/');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-wrap">
      <form className="card login" onSubmit={submit}>
        <a href="/" className="small faint" style={{ alignSelf: 'flex-start' }}>→ الصفحة الرئيسية</a>
        <h1>تسجيل الدخول</h1>
        <p className="muted">لوحة تحكم نظام نقاط البيع</p>
        <label>
          البريد الإلكتروني
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required dir="ltr" />
        </label>
        <label>
          كلمة المرور
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required dir="ltr" />
        </label>
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>{busy ? 'جارٍ الدخول…' : 'دخول'}</button>
        <p className="faint small" style={{ margin: 0, textAlign: 'center' }}>نسيت كلمة المرور؟ اطلب من مدير النظام في منشأتك تعيينها. ليس لديك حساب؟ <a href="/demo">جرّب مجانًا</a></p>
      </form>
    </div>
  );
}
