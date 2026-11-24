'use client';

import { useRouter } from 'next/navigation';
import { FormEvent, useEffect, useState } from 'react';
import { ErrorBox } from '../../components/Shell';
import { TwoFactorStep } from '../../components/TwoFactor';
import { api, getToken, post, saveSession, Session } from '../../lib/api';

type LoginResult = (Session & { token: string; twoFactor?: undefined }) | { twoFactor: true; ticket: string };

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** بعد كلمة المرور الصحيحة لحساب بتحقق ثنائي: تذكرة الخطوة الثانية */
  const [ticket, setTicket] = useState<string | null>(null);

  // جلسة صالحة موجودة: لا حاجة لنموذج الدخول (الرمز المنتهي يُمسح تلقائيًا ويبقى النموذج)
  useEffect(() => {
    if (!getToken()) return;
    api<Session>('/auth/me').then(() => router.replace('/')).catch(() => undefined);
  }, [router]);

  function enter(res: Session & { token: string }) {
    saveSession(res.token, { user: res.user, company: res.company });
    const setup = res.user.twoFactor?.required && !res.user.twoFactor.enabled;
    router.replace(res.user.mustChangePassword || setup ? '/account' : '/');
  }

  async function attempt(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    attempt(async () => {
      const res = await post<LoginResult>('/auth/login', { email, password });
      if (res.twoFactor) setTicket(res.ticket);
      else enter(res);
    });
  };

  const verify = (code: string) => attempt(async () => {
    try {
      enter(await post<Session & { token: string }>('/auth/login/2fa', { ticket, code }));
    } catch (err) {
      // انتهت مهلة التذكرة: يعود لكلمة المرور
      if (/مهلة/.test((err as Error).message)) setTicket(null);
      throw err;
    }
  });

  if (ticket) {
    return (
      <div className="login-wrap">
        <form className="card login" onSubmit={(e) => e.preventDefault()}>
          <TwoFactorStep onSubmit={verify} onBack={() => { setTicket(null); setError(null); }} busy={busy} error={error} />
        </form>
      </div>
    );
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
