'use client';

import { useRouter } from 'next/navigation';
import { FormEvent, useEffect, useState } from 'react';
import { ErrorBox } from '../../components/Shell';
import { TwoFactorStep } from '../../components/TwoFactor';
import { api, getToken, post, saveSession, Session } from '../../lib/api';
import { platformToken, ppost, setPlatformToken } from '../../lib/platform';

type Kind = 'company' | 'platform';
type Option = { as: Kind; label: string };
type LoginResult =
  | (Session & { kind?: 'company'; token: string; twoFactor?: undefined; choose?: undefined })
  | { kind: 'platform'; token: string; twoFactor?: undefined; choose?: undefined }
  | { kind?: Kind; twoFactor: true; ticket: string; choose?: undefined }
  | { choose: true; options: Option[] };

/**
 * صفحة دخول واحدة: موظفو المنشآت وفريق إدارة المنصة.
 * الخادم يحدد نوع الحساب من البريد وكلمة المرور، ويفتح لوحته (والتحقق الثنائي حسب نوعه).
 */
export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** بعد كلمة المرور الصحيحة لحساب بتحقق ثنائي: تذكرة الخطوة الثانية ونوع الحساب */
  const [ticket, setTicket] = useState<{ value: string; kind: Kind } | null>(null);
  /** البريد نفسه يفتح منشأة ولوحة المنصة */
  const [options, setOptions] = useState<Option[] | null>(null);

  // جلسة صالحة موجودة: لا حاجة لنموذج الدخول (الرمز المنتهي يُمسح تلقائيًا ويبقى النموذج)
  useEffect(() => {
    if (getToken()) api<Session>('/auth/me').then(() => router.replace('/')).catch(() => undefined);
    else if (platformToken()) router.replace('/platform');
  }, [router]);

  function enter(res: Session & { token: string }) {
    saveSession(res.token, { user: res.user, company: res.company });
    const setup = res.user.twoFactor?.required && !res.user.twoFactor.enabled;
    router.replace(res.user.mustChangePassword || setup ? '/account' : '/');
  }
  function enterPlatform(token: string) {
    setPlatformToken(token);
    router.replace('/platform');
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

  const login = (as?: Kind) => attempt(async () => {
    const res = await post<LoginResult>('/auth/login', { email, password, ...(as ? { as } : {}) });
    if (res.choose) return setOptions(res.options);
    setOptions(null);
    if (res.twoFactor) return setTicket({ value: res.ticket, kind: res.kind ?? 'company' });
    if (res.kind === 'platform') return enterPlatform(res.token);
    enter(res as Session & { token: string });
  });
  const submit = (e: FormEvent) => { e.preventDefault(); login(); };

  const verify = (code: string) => attempt(async () => {
    try {
      if (ticket!.kind === 'platform') enterPlatform((await ppost<{ token: string }>('/auth/login/2fa', { ticket: ticket!.value, code })).token);
      else enter(await post<Session & { token: string }>('/auth/login/2fa', { ticket: ticket!.value, code }));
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
          {ticket.kind === 'platform' && <span className="platform-mark" aria-hidden>⌂</span>}
          <TwoFactorStep onSubmit={verify} onBack={() => { setTicket(null); setError(null); }} busy={busy} error={error} />
        </form>
      </div>
    );
  }

  if (options) {
    return (
      <div className="login-wrap">
        <form className="card login" onSubmit={(e) => e.preventDefault()}>
          <h1>إلى أين تريد الدخول؟</h1>
          <p className="muted">بريدك مسجّل في منشأة وفي فريق إدارة المنصة.</p>
          {options.map((o) => (
            <button key={o.as} type="button" className={`btn ${o.as === 'company' ? 'primary' : ''}`} disabled={busy} onClick={() => login(o.as)}>
              {o.as === 'platform' ? '⌂ ' : ''}{o.label}
            </button>
          ))}
          <ErrorBox error={error} />
          <button type="button" className="btn ghost small" onClick={() => { setOptions(null); setError(null); }}>رجوع</button>
        </form>
      </div>
    );
  }

  return (
    <div className="login-wrap">
      <form className="card login" onSubmit={submit}>
        <a href="/" className="small faint" style={{ alignSelf: 'flex-start' }}>→ الصفحة الرئيسية</a>
        <h1>تسجيل الدخول</h1>
        <p className="muted">لوحة تحكم المنشآت وإدارة المنصة</p>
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
        <p className="faint small" style={{ margin: 0, textAlign: 'center' }}><a href="/forgot-password">نسيت كلمة المرور؟</a> · ليس لديك حساب؟ <a href="/demo">جرّب مجانًا</a></p>
        <p className="faint small" style={{ margin: 0, textAlign: 'center' }}>بالدخول توافق على <a href="/terms">شروط الاستخدام</a> و<a href="/privacy">سياسة الخصوصية</a></p>
      </form>
    </div>
  );
}
