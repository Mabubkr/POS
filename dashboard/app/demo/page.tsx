'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { FormEvent, Suspense, useEffect, useRef, useState } from 'react';
import { ErrorBox } from '../../components/Shell';
import { api, post, saveSession, Session } from '../../lib/api';
import { arDays } from '../../lib/arabic';

const POINTS = [
  ['كاشير يعمل دون إنترنت', 'يبيع ويطبع الفاتورة حتى لو انقطع الاتصال، ويرسل كل شيء عند عودته.'],
  ['المخزون والتكلفة تلقائيًا', 'كل صنف يُباع يخصم مكوّناته بحسب الوصفة، وتعرف ربح كل منتج.'],
  ['كل الفروع في لوحة واحدة', 'المبيعات والمشتريات والجرد والتحويل بين الفروع، وإقفال الشهر بثقة.'],
  ['فوترة إلكترونية', 'متوافقة مع متطلبات هيئة الزكاة والضريبة والجمارك.'],
];

function DemoForm() {
  const router = useRouter();
  const params = useSearchParams();
  const opened = useRef(Date.now());
  const [days, setDays] = useState(14);
  const [enabled, setEnabled] = useState(true);
  const [f, setF] = useState({
    companyName: '', fullName: '', phone: '', email: '', city: '', businessType: 'COFFEE', branches: '', password: '', notes: '', consent: false, website: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    document.title = 'جرّب النظام مجانًا';
    api<{ enabled: boolean; trialDays: number }>('/public/demo').then((r) => { setDays(r.trialDays); setEnabled(r.enabled); }).catch(() => undefined);
  }, []);

  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ token: string }>('/public/demo', {
        companyName: f.companyName, fullName: f.fullName, phone: f.phone, email: f.email, city: f.city || undefined,
        businessType: f.businessType, branches: f.branches ? Number(f.branches) : undefined, notes: f.notes || undefined,
        password: f.password, consent: f.consent, website: f.website || undefined, openedAt: opened.current,
        ref: params.get('ref') ?? params.get('utm_source') ?? undefined,
      });
      // الدخول مباشرة بالحساب الجديد
      saveSession(r.token, { user: { id: '', name: f.fullName, email: f.email, role: '', permissions: ['*'] }, company: { id: '', name: f.companyName, isDemo: true } });
      const s = await api<Session>('/auth/me');
      saveSession(r.token, s);
      router.replace('/');
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="demo-page">
      <section className="demo-pitch">
        <span className="platform-mark" aria-hidden><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 3h12v18l-2-1.5L14 21l-2-1.5L10 21l-2-1.5L6 21z"/><path d="M9 8h6M9 12h6M9 16h3"/></svg></span>
        <h1>جرّب نظام نقاط البيع على منشأة تجريبية جاهزة</h1>
        <p className="lead">سجّل بياناتك وتدخل فورًا إلى نسخة تجريبية فيها فرعان ومنيو ومخزون ومشتريات ومبيعات 3 أسابيع، لتجرب كل شيء كأنك تديره. التجربة مجانية لمدة {arDays(days)}.</p>
        <ul className="demo-points">
          {POINTS.map(([t, d]) => <li key={t}><strong>{t}</strong><span>{d}</span></li>)}
        </ul>
        <p className="faint small">لديك حساب؟ <a href="/login">سجّل الدخول</a> · <a href="/">الصفحة الرئيسية</a></p>
      </section>

      <form className="card demo-form" onSubmit={submit} noValidate={false}>
        <h2>افتح نسختك التجريبية</h2>
        {!enabled && <div className="warn-box">التسجيل متوقف حاليًا. تواصل معنا مباشرة.</div>}
        <label>اسم المنشأة *<input required minLength={2} value={f.companyName} onChange={set('companyName')} placeholder="مثل: مطعم الصباح" autoComplete="organization" /></label>
        <div className="row-2">
          <label>اسمك *<input required minLength={3} value={f.fullName} onChange={set('fullName')} autoComplete="name" /></label>
          <label>الجوال *<input required dir="ltr" inputMode="tel" value={f.phone} onChange={set('phone')} placeholder="05xxxxxxxx" autoComplete="tel" /></label>
        </div>
        <label>البريد الإلكتروني * (للدخول)<input required type="email" dir="ltr" value={f.email} onChange={set('email')} autoComplete="email" /></label>
        <label>كلمة المرور * (8 أحرف على الأقل)<input required type="password" minLength={8} dir="ltr" value={f.password} onChange={set('password')} autoComplete="new-password" /></label>
        <div className="row-3">
          <label>النشاط
            <select value={f.businessType} onChange={set('businessType')}>
              <option value="COFFEE">مقهى</option><option value="SWEETS">حلويات ومخبوزات</option><option value="RESTAURANT">مطعم</option><option value="RETAIL">تجزئة (بقالة / كشك)</option><option value="OTHER">أخرى</option>
            </select>
          </label>
          <label>عدد الفروع<input dir="ltr" inputMode="numeric" value={f.branches} onChange={(e) => setF({ ...f, branches: e.target.value.replace(/\D/g, '') })} /></label>
          <label>المدينة<input value={f.city} onChange={set('city')} /></label>
        </div>
        <label>ما الذي يهمك أكثر؟ (اختياري)<textarea rows={2} value={f.notes} onChange={set('notes')} placeholder="مثال: المخزون، تعدد الفروع، الربط مع تطبيقات التوصيل" /></label>
        {/* حقل للروبوتات فقط: لا يراه الإنسان */}
        <label className="hp" aria-hidden>الموقع<input tabIndex={-1} autoComplete="off" value={f.website} onChange={set('website')} /></label>
        <label className="check inline"><input type="checkbox" checked={f.consent} onChange={(e) => setF({ ...f, consent: e.target.checked })} required /> أوافق على أن يتواصل معي فريق المبيعات بخصوص النسخة التجريبية</label>
        <ErrorBox error={error} />
        <button className="btn primary big" disabled={busy || !enabled || !f.consent}>{busy ? 'جارٍ فتح نسختك…' : 'ابدأ التجربة الآن'}</button>
        <p className="faint small" style={{ margin: 0 }}>البيانات داخل النسخة التجريبية وهمية، ويمكنك تعديلها كما تشاء. لا تُدخل بيانات حقيقية حساسة.</p>
      </form>
    </div>
  );
}

export default function DemoPage() {
  return <Suspense fallback={null}><DemoForm /></Suspense>;
}
