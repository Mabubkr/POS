'use client';

import { useRouter } from 'next/navigation';
import { FormEvent, useEffect, useState } from 'react';
import { ErrorBox } from '../../../components/Shell';
import { TwoFactorStep } from '../../../components/TwoFactor';
import { ppost, setPlatformToken } from '../../../lib/platform';

export default function PlatformLogin() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ticket, setTicket] = useState<string | null>(null);
  useEffect(() => { document.title = 'دخول إدارة المنصة'; }, []);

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
      const r = await ppost<{ token?: string; twoFactor?: boolean; ticket?: string }>('/auth/login', { email, password });
      if (r.twoFactor) return setTicket(r.ticket!);
      setPlatformToken(r.token!);
      router.replace('/platform');
    });
  };

  const verify = (code: string) => attempt(async () => {
    try {
      const r = await ppost<{ token: string }>('/auth/login/2fa', { ticket, code });
      setPlatformToken(r.token);
      router.replace('/platform');
    } catch (err) {
      if (/مهلة/.test((err as Error).message)) setTicket(null);
      throw err;
    }
  });

  if (ticket) {
    return (
      <div className="login-wrap">
        <form className="card login" onSubmit={(e) => e.preventDefault()}>
          <span className="platform-mark" aria-hidden>⌂</span>
          <TwoFactorStep onSubmit={verify} onBack={() => { setTicket(null); setError(null); }} busy={busy} error={error} />
        </form>
      </div>
    );
  }

  return (
    <div className="login-wrap">
      <form className="card login" onSubmit={submit}>
        <span className="platform-mark" aria-hidden>⌂</span>
        <h1>إدارة المنصة</h1>
        <p className="muted">لمالك النظام فقط: إدارة الشركات المشتركة وباقاتها. لدخول منشأة استخدم <a href="/login">صفحة الدخول العادية</a>.</p>
        <label>البريد الإلكتروني<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required dir="ltr" autoFocus /></label>
        <label>كلمة المرور<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required dir="ltr" /></label>
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>{busy ? 'جارٍ الدخول…' : 'دخول'}</button>
      </form>
    </div>
  );
}
