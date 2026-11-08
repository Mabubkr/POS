'use client';

import { useRouter } from 'next/navigation';
import { FormEvent, useEffect, useState } from 'react';
import { ErrorBox } from '../../../components/Shell';
import { ppost, setPlatformToken } from '../../../lib/platform';

export default function PlatformLogin() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { document.title = 'دخول إدارة المنصة'; }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await ppost<{ token: string }>('/auth/login', { email, password });
      setPlatformToken(r.token);
      router.replace('/platform');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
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
