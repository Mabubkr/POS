'use client';

import { useEffect, useState } from 'react';
import Shell, { ErrorBox } from '../../components/Shell';
import { useFrame } from '../../components/AppFrame';
import { TwoFactorSetup } from '../../components/TwoFactor';
import { api, post, put, Session } from '../../lib/api';
import { arDays } from '../../lib/arabic';

const fmt = (d?: string | null) => (d ? new Date(d).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

/** قوة كلمة المرور: طول + تنوع، بدون قواعد مزعجة */
function strength(p: string) {
  if (!p) return { score: 0, label: '' };
  let s = 0;
  if (p.length >= 8) s++;
  if (p.length >= 12) s++;
  if (/[a-z]/.test(p) && /[A-Z]/.test(p)) s++;
  if (/\d/.test(p)) s++;
  if (/[^A-Za-z0-9]/.test(p)) s++;
  const label = p.length < 8 ? 'قصيرة' : s <= 2 ? 'ضعيفة' : s === 3 ? 'متوسطة' : 'قوية';
  return { score: p.length < 8 ? 0 : s, label };
}

export default function AccountPage() {
  const { session, updateSession } = useFrame();
  const [name, setName] = useState('');
  const [locale, setLocale] = useState<'ar' | 'en'>('ar');
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' });
  const [features, setFeatures] = useState<{ key: string; label: string }[]>([]);
  const [msg, setMsg] = useState<{ part: string; text: string } | null>(null);
  const [error, setError] = useState<{ part: string; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** إيقاف التحقق الثنائي: يطلب كلمة المرور */
  const [tfaOff, setTfaOff] = useState<string | null>(null);

  useEffect(() => {
    if (!session) return;
    setName(session.user.name);
    setLocale(session.user.locale ?? 'ar');
  }, [session]);
  useEffect(() => { api<{ key: string; label: string }[]>('/auth/features').then(setFeatures).catch(() => undefined); }, []);

  async function run(part: string, fn: () => Promise<string>) {
    setBusy(part);
    setError(null);
    setMsg(null);
    try {
      setMsg({ part, text: await fn() });
    } catch (e) {
      setError({ part, text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  const saveProfile = () => run('profile', async () => {
    updateSession(await put<Session>('/auth/me', { name: name.trim(), locale }));
    return 'تم حفظ بياناتك';
  });

  const s = strength(pw.next);
  const pwOk = pw.current && pw.next.length >= 8 && pw.next === pw.confirm;
  const changePassword = () => run('password', async () => {
    const r = await put<{ token: string }>('/auth/me/password', { current: pw.current, next: pw.next });
    updateSession({ ...session!, user: { ...session!.user, mustChangePassword: false } }, r.token);
    setPw({ current: '', next: '', confirm: '' });
    return 'تم تغيير كلمة المرور. خرجت جلساتك المفتوحة على الأجهزة الأخرى، وبقيت هنا متصلًا.';
  });

  const logoutOthers = () => {
    if (!confirm('تسجيل الخروج من كل الأجهزة والمتصفحات الأخرى؟ ستبقى متصلًا على هذا الجهاز فقط.')) return;
    run('sessions', async () => {
      const r = await post<{ token: string }>('/auth/logout-all', {});
      updateSession(session!, r.token);
      return 'تم. أي جهاز آخر كان مفتوحًا سيُطلب منه تسجيل الدخول من جديد.';
    });
  };

  const disableTfa = () => run('tfa', async () => {
    const r = await post<{ token: string }>('/auth/me/2fa/disable', { password: tfaOff });
    updateSession({ ...session!, user: { ...session!.user, twoFactor: { ...session!.user.twoFactor!, enabled: false, recoveryLeft: 0 } } }, r.token);
    setTfaOff(null);
    return 'تم إيقاف التحقق الثنائي.';
  });

  if (!session) return null;
  const c = session.company;
  const tfa = session.user.twoFactor;
  const ends = c.subscriptionEndsAt ? Math.ceil((Date.parse(c.subscriptionEndsAt) - Date.now()) / 86400_000) : null;
  const note = (part: string) => (
    <>
      {error?.part === part && <ErrorBox error={error.text} />}
      {msg?.part === part && <div className="ok-box">{msg.text}</div>}
    </>
  );

  return (
    <Shell title="حسابي" noExport>
      <div className="account-grid">
        <section className="card">
          <h2>بياناتي</h2>
          <div className="fields">
            <label>الاسم<input value={name} onChange={(e) => setName(e.target.value)} /></label>
            <div className="row-2">
              <label>البريد الإلكتروني (للدخول)<input dir="ltr" value={session.user.email ?? ''} disabled /></label>
              <label>الدور<input value={session.user.role} disabled /></label>
            </div>
            <label>لغة الواجهة
              <select value={locale} onChange={(e) => setLocale(e.target.value as 'ar' | 'en')}>
                <option value="ar">العربية</option>
                <option value="en">English (قريبًا)</option>
              </select>
            </label>
            {locale === 'en' && <p className="muted small" style={{ margin: 0 }}>نحفظ اختيارك، وتتحول الواجهة للإنجليزية تلقائيًا عند اكتمال الترجمة.</p>}
            <p className="faint small" style={{ margin: 0 }}>آخر دخول: {fmt(session.user.lastLoginAt)}. البريد يغيّره مدير النظام من شاشة الموظفين.</p>
            {note('profile')}
            <div><button className="btn primary" disabled={busy === 'profile' || name.trim().length < 2} onClick={saveProfile}>حفظ</button></div>
          </div>
        </section>

        <section className="card">
          <h2>كلمة المرور</h2>
          {session.user.mustChangePassword && (
            <div className="warn-box">
              <strong>كلمة مرورك مؤقتة.</strong> اختر كلمة مرور جديدة خاصة بك للمتابعة؛ باقي الشاشات تُفتح بعد تغييرها.
              اكتب الكلمة المؤقتة التي استلمتها في «كلمة المرور الحالية».
            </div>
          )}
          <div className="fields">
            <label>كلمة المرور الحالية<input type="password" autoComplete="current-password" dir="ltr" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></label>
            <label>كلمة المرور الجديدة
              <input type="password" autoComplete="new-password" dir="ltr" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
              {pw.next && (
                <span className="pw-meter" data-score={s.score}>
                  <span className="bars">{[1, 2, 3, 4, 5].map((i) => <i key={i} className={i <= s.score ? 'on' : ''} />)}</span>
                  <span className="small">{s.label}</span>
                </span>
              )}
            </label>
            <label>تأكيد كلمة المرور الجديدة<input type="password" autoComplete="new-password" dir="ltr" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} /></label>
            {pw.confirm && pw.next !== pw.confirm && <div className="small neg">كلمتا المرور غير متطابقتين</div>}
            <p className="faint small" style={{ margin: 0 }}>8 أحرف على الأقل. الأفضل عبارة طويلة تتذكرها، مع أرقام أو رموز.</p>
            {note('password')}
            <div><button className="btn primary" disabled={!pwOk || busy === 'password'} onClick={changePassword}>تغيير كلمة المرور</button></div>
          </div>
        </section>

        <section className="card">
          <h2>التحقق الثنائي {tfa?.enabled ? <span className="badge b-ok">مفعّل</span> : tfa?.required ? <span className="badge b-warn">مطلوب</span> : null}</h2>
          {tfa?.required && !tfa.enabled && !session.user.mustChangePassword && (
            <div className="warn-box"><strong>منشأتك تشترط التحقق الثنائي لحسابك.</strong> فعّله الآن للمتابعة؛ باقي الشاشات تُفتح بعده.</div>
          )}
          {session.user.mustChangePassword ? (
            <p className="muted" style={{ margin: 0 }}>غيّر كلمة المرور المؤقتة أولًا، ثم فعّل التحقق الثنائي من هنا.</p>
          ) : tfa?.enabled ? (
            <div className="fields">
              <p className="muted" style={{ margin: 0 }}>
                يُطلب رمز من تطبيق المصادقة بعد كلمة المرور. رموز الاسترداد المتبقية: <strong>{tfa.recoveryLeft}</strong>
                {tfa.recoveryLeft <= 2 && <span className="warn-text"> — قاربت النفاد؛ أوقف التحقق وأعد تفعيله لرموز جديدة، أو اطلب من مدير النظام إعادة ضبطه.</span>}
              </p>
              {tfa.required ? (
                <p className="faint small" style={{ margin: 0 }}>إلزامي لحسابك في منشأتك. إن فقدت جوالك ورموز الاسترداد، يعيد مدير النظام ضبطه من «الموظفون».</p>
              ) : tfaOff === null ? (
                <div><button className="btn" onClick={() => setTfaOff('')}>إيقاف التحقق الثنائي</button></div>
              ) : (
                <>
                  <label>كلمة المرور للتأكيد<input type="password" dir="ltr" autoComplete="current-password" value={tfaOff} onChange={(e) => setTfaOff(e.target.value)} /></label>
                  {note('tfa')}
                  <div className="row-inline">
                    <button className="btn danger" disabled={!tfaOff || busy === 'tfa'} onClick={disableTfa}>إيقاف</button>
                    <button className="btn" onClick={() => setTfaOff(null)}>إلغاء</button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <TwoFactorSetup post={post} base="/auth/me/2fa" account={session.user.email ?? session.user.name}
              onEnabled={(token) => updateSession({ ...session, user: { ...session.user, twoFactor: { ...tfa!, enabled: true, recoveryLeft: 8 } } }, token)} />
          )}
        </section>

        <section className="card">
          <h2>الجلسات</h2>
          <p className="muted" style={{ marginTop: 0 }}>إن نسيت تسجيل الخروج من جهاز آخر، أو تشك أن أحدًا عرف كلمة مرورك، أخرج كل الأجهزة الأخرى من هنا.</p>
          {note('sessions')}
          <button className="btn" disabled={busy === 'sessions'} onClick={logoutOthers}>تسجيل الخروج من الأجهزة الأخرى</button>
        </section>

        <section className="card">
          <h2>باقة المنشأة</h2>
          <div className="plan-line">
            <strong>{c.plan ?? 'بدون باقة محددة'}</strong>
            {c.isDemo && <span className="badge b-warn">تجريبية</span>}
            {ends != null && <span className={`small ${ends <= 14 ? 'warn-text' : 'muted'}`}>{ends < 0 ? 'منتهية' : `تنتهي بعد ${arDays(ends)}`}</span>}
          </div>
          {features.length > 0 && (
            <ul className="feature-list">
              {features.map((f) => {
                const on = !c.features || c.features.includes(f.key);
                return <li key={f.key} className={on ? 'on' : 'off'}><span aria-hidden>{on ? '✓' : '—'}</span> {f.label}{!on && <span className="faint small"> (غير مشمولة)</span>}</li>;
              })}
            </ul>
          )}
          <p className="faint small">لترقية الباقة أو تمديد الاشتراك تواصل مع مزوّد النظام من صفحة <a href="/support">الدعم الفني</a>.</p>
        </section>
      </div>
    </Shell>
  );
}
