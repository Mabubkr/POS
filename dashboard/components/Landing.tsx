'use client';

import Link from 'next/link';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { post } from '../lib/api';
import Brand from './Brand';
import { Coin, PayCard, PosTerminal, Sparkle } from './FloatArt';
import './landing.css';

const FEATURES = [
  ['📴', 'كاشير يعمل دون إنترنت', 'يبيع ويطبع الفاتورة حتى لو انقطع الاتصال، ويرسل كل شيء تلقائيًا عند عودته بتسلسل فواتير لا يتكرر.'],
  ['🧾', 'فوترة إلكترونية (ZATCA)', 'فواتير مبسطة بـ QR وإشعارات دائنة للمرتجعات، وربط أجهزة الفرع برموز OTP دفعة واحدة، ومتابعة الإرسال من شاشة واحدة.'],
  ['🏪', 'كل الفروع في لوحة واحدة', 'مبيعات اللحظة، مقارنة الفروع والمناطق، وصلاحيات تحدد ما يراه كل مدير ومشرف.'],
  ['📊', '46 تقريرًا جاهزًا', 'الأصناف والكاشير وطرق الدفع والعروض والمشتريات والربحية ووقت الخدمة والإقفال. تصدير Excel وطباعة.'],
  ['📦', 'مخزون وتكلفة تلقائيان', 'كل صنف يُباع يخصم مكوّناته بحسب الوصفة، فتعرف ربح كل منتج وتكلفة كل فرع.'],
  ['🛒', 'مشتريات وموردون', 'فواتير الشراء والمرتجعات، سداد الموردين، الجرد والتحويل بين الفروع والهالك والتصنيع.'],
  ['🚚', 'التوريد للفروع والتوزيع', 'طلبات توريد بموافقات، أوامر شراء للفروع، رحلات توزيع بسائقين ومركبات، وتتبع الصلاحية والدفعات.'],
  ['🤝', 'إدارة الامتياز', 'مالك لكل فرع (مملوك أو شركة امتياز)، نقل ملكية بتاريخ نفاذ، كشف مستحقات الرسوم والدعاية، وشركة الامتياز ترى فروعها فقط.'],
  ['🚗', 'الدرايف ثرو ووقت الخدمة', 'نوع طلب مخصص للسيارات وقياس زمن الخدمة لكل طلب وفرع وفترة.'],
  ['🔔', 'ملخص يومي وتنبيهات', 'ملخص بأهم الأرقام وما يحتاج قرارك يصلك بالبريد أو الرسائل النصية، واستعادة كلمة المرور وروابط الرحلات للسائقين.'],
  ['📥', 'انتقل من نظامك الحالي', 'استورد المنيو والمبيعات السابقة من ملفات Excel وCSV مع فحص قبل الاعتماد، ولا تبدأ من الصفر.'],
  ['🔒', 'إقفال وتدقيق وأمان', 'نهاية يوم تلقائية، إقفال الأشهر، سجل تدقيق لكل تعديل حساس، تحقق بخطوتين، وصلاحيات تفصيلية لكل موظف.'],
];

const STEPS = [
  ['١', 'جهّز المنشأة', 'أضف الفروع والمناطق والمنيو والأسعار، أو استورد بياناتك من ملف.'],
  ['٢', 'اربط الأجهزة', 'أضف جهاز كاشير لكل نقطة بيع، وأدخل بياناته في التطبيق مرة واحدة.'],
  ['٣', 'ابدأ البيع', 'يعمل الكاشير فورًا، وتتابع المبيعات والمخزون والتقارير لحظة بلحظة.'],
];

const FAQ = [
  ['هل يعمل الكاشير إذا انقطع الإنترنت؟', 'نعم. يخزن الطلبات محليًا ويطبع الفاتورة بالرقم التسلسلي للجهاز، ثم يزامنها تلقائيًا عند عودة الاتصال.'],
  ['هل يدعم الفروع المملوكة وفروع الامتياز معًا؟', 'نعم. لكل فرع مالك، وللشركات المُمتلِكة أرقامها الضريبية وفوترتها، ويمكن نقل فرع بين مالكين من تاريخ محدد دون المساس بما سبقه.'],
  ['على أي أجهزة يعمل الكاشير؟', 'على أجهزة iPad وأجهزة Windows، ولوحة التحكم تعمل من أي متصفح.'],
  ['كم فرعًا يتحمل النظام؟', 'صُمم واختُبر لشبكات تصل إلى 500 فرع: تقارير شهرية لكل الفروع في ثوانٍ، ومزامنة آلاف الطلبات المتزامنة.'],
  ['هل أستطيع نقل بياناتي من نظام آخر؟', 'نعم. تستورد المنيو والمبيعات السابقة من ملفات Excel وCSV، ويفحص النظام الملف ويعرض الأخطاء قبل اعتماد أي شيء.'],
  ['من يملك بياناتي وكيف تُستخدم؟', 'بيانات منشأتك ملك لك، ونستخدمها لتقديم الخدمة فقط. تجد التفاصيل في سياسة الخصوصية وشروط الاستخدام.'],
  ['كيف أحصل على الدعم الفني؟', 'من داخل حسابك تفتح تذكرة من «الدعم الفني» وتتابع الرد عليها، ويمكنك السماح لفريق الدعم بالدخول إلى حسابك لمدة محددة تتحكم بها.'],
  ['هل أستطيع التجربة قبل الالتزام؟', 'نعم. اطلب النسخة التجريبية وستحصل على منشأة تجريبية جاهزة بالبيانات تجرّب عليه كل الشاشات.'],
];

/** عدّاد يصعد من صفر عند دخول العنصر للعرض (مرة واحدة)، ويعرض القيمة النهائية فورًا لمن يفضّل تقليل الحركة */
function CountUp({ to, ms = 1200 }: { to: number; ms?: number }) {
  const ref = useRef<HTMLElement>(null);
  const [v, setV] = useState(to);
  useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) return;
    setV(0);
    let raf = 0;
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      io.disconnect();
      const t0 = performance.now();
      const tick = (t: number) => {
        const p = Math.min(1, (t - t0) / ms);
        setV(Math.round(to * (1 - Math.pow(1 - p, 3))));
        if (p < 1) raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }, { threshold: 0.6 });
    io.observe(el);
    return () => { io.disconnect(); cancelAnimationFrame(raf); };
  }, [to, ms]);
  return <b ref={ref}>{v.toLocaleString('en-US')}</b>;
}

function MockDashboard() {
  const bars = [38, 52, 44, 66, 58, 80, 72, 90, 76, 100, 84, 70];
  return (
    <div className="lp-stage" aria-hidden>
      <span className="lp-glow" />
      <Sparkle className="lp-fl spark s1" />
      <Sparkle className="lp-fl spark s2" />
      <Coin className="lp-fl coin c1" />
      <Coin className="lp-fl coin c2" />
      <Coin className="lp-fl coin c3" />
      <PayCard className="lp-fl pay k1" />
      <PayCard className="lp-fl pay k2" />
      <PosTerminal className="lp-fl term t1" />
    <div className="lp-mock">
      <div className="lp-mock-bar"><i /><i /><i /><span>لوحة القيادة</span></div>
      <div className="lp-mock-body">
        <div className="lp-kpis">
          <div><small>مبيعات اليوم</small><b>48,215</b><em className="up">▲ 12%</em></div>
          <div><small>عدد الطلبات</small><b>1,306</b><em className="up">▲ 8%</em></div>
          <div><small>متوسط الفاتورة</small><b>36.9</b><em className="down">▼ 2%</em></div>
        </div>
        <div className="lp-chart">
          {bars.map((h, i) => <span key={i} style={{ height: `${h}%` }} />)}
        </div>
        <div className="lp-rows">
          <div><span>فرع الدائري</span><i style={{ width: '88%' }} /></div>
          <div><span>فرع الشمال</span><i style={{ width: '64%' }} /></div>
          <div><span>فرع المطار</span><i style={{ width: '47%' }} /></div>
        </div>
      </div>
    </div>
    </div>
  );
}

function MockCashier() {
  const items: [string, string][] = [['لاتيه', '☕'], ['أمريكانو', '🥤'], ['كابتشينو', '🥛'], ['موكا', '🍫'], ['شاي كرك', '🍵'], ['كرواسون', '🥐']];
  return (
    <div className="lp-pad-wrap" aria-hidden>
      <span className="lp-glow gold" />
      <Coin className="lp-fl coin c4" />
      <Sparkle className="lp-fl spark s3" />
      <div className="lp-pad">
        <i className="lp-pad-cam" />
        <div className="lp-pad-head"><span>الكاشير</span><b className="off"><i className="lp-dot" /> دون اتصال — 3 طلبات بانتظار الإرسال</b></div>
        <div className="lp-pad-grid">
          {items.map(([p, e], i) => <div key={p} className={`k${i}`}><em>{e}</em>{p}</div>)}
        </div>
        <div className="lp-pad-total"><span>الإجمالي شامل الضريبة</span><b>41.40</b></div>
        <div className="lp-pad-pay"><span>نقدًا</span><span className="on">بطاقة</span><span>مختلط</span></div>
      </div>
      <span className="lp-pad-stand" />
    </div>
  );
}


const TOPICS: [string, string][] = [['QUESTION', 'سؤال أو استفسار'], ['QUOTE', 'طلب عرض سعر'], ['PARTNER', 'شراكة'], ['SUPPORT', 'دعم فني'], ['OTHER', 'أخرى']];

function ContactForm() {
  const opened = useRef(Date.now());
  const [f, setF] = useState({ name: '', phone: '', email: '', company: '', topic: 'QUESTION', message: '', website: '' });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/public/contact', {
        name: f.name, phone: f.phone || undefined, email: f.email || undefined, company: f.company || undefined,
        topic: f.topic, message: f.message, website: f.website || undefined, openedAt: opened.current,
        ref: new URLSearchParams(window.location.search).get('ref') ?? undefined,
      });
      setDone(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="lp-contact-card lp-done" role="status">
        <span className="lp-ic" aria-hidden>✓</span>
        <h3>وصلتنا رسالتك</h3>
        <p>سنتواصل معك في أقرب وقت ممكن على بيانات التواصل التي كتبتها.</p>
      </div>
    );
  }
  return (
    <form className="lp-contact-card" onSubmit={submit}>
      <div className="lp-row">
        <label>الاسم *<input required minLength={2} maxLength={100} value={f.name} onChange={set('name')} autoComplete="name" /></label>
        <label>المنشأة<input maxLength={120} value={f.company} onChange={set('company')} autoComplete="organization" /></label>
      </div>
      <div className="lp-row">
        <label>الجوال<input dir="ltr" inputMode="tel" placeholder="05xxxxxxxx" value={f.phone} onChange={set('phone')} autoComplete="tel" /></label>
        <label>البريد الإلكتروني<input type="email" dir="ltr" value={f.email} onChange={set('email')} autoComplete="email" /></label>
      </div>
      <p className="lp-hint">اكتب جوالك أو بريدك على الأقل لنتمكن من الرد.</p>
      <label>الموضوع
        <select value={f.topic} onChange={set('topic')}>{TOPICS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      </label>
      <label>رسالتك *<textarea required minLength={5} maxLength={2000} rows={5} value={f.message} onChange={set('message')} /></label>
      {/* فخ للروبوتات: حقل مخفي لا يراه الإنسان */}
      <div className="lp-hp" aria-hidden><label>الموقع<input tabIndex={-1} autoComplete="off" value={f.website} onChange={set('website')} /></label></div>
      {error && <div className="lp-err" role="alert">{error}</div>}
      <button className="lp-btn primary big lp-send" disabled={busy}>{busy ? 'جارٍ الإرسال…' : 'إرسال الرسالة'}</button>
      <p className="lp-consent">بإرسال الرسالة توافق على معالجة بياناتك للرد عليك وفق <Link href="/privacy">سياسة الخصوصية</Link>.</p>
    </form>
  );
}

export default function Landing() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState<number | null>(0);
  const [menu, setMenu] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    document.title = 'زمام — نظام نقاط البيع وإدارة الفروع';
    // الرابط المباشر لقسم (مثل /#contact): الصفحة تُرسم بعد التحميل فنمرّر يدويًا
    if (window.location.hash) setTimeout(() => document.getElementById(window.location.hash.slice(1))?.scrollIntoView(), 50);
    // لون شريط المتصفح على الجوال بلون الهوية
    let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    const made = !meta;
    if (!meta) { meta = document.createElement('meta'); meta.name = 'theme-color'; document.head.appendChild(meta); }
    const prev = meta.content;
    meta.content = '#210a42';
    const on = () => setScrolled(window.scrollY > 8);
    on();
    window.addEventListener('scroll', on, { passive: true });
    // ظهور تدريجي للعناصر عند التمرير (مرة واحدة). بلا JS أو مع تقليل الحركة يبقى كل شيء ظاهرًا
    const el = root.current;
    let io: IntersectionObserver | undefined;
    if (el && 'IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.classList.add('lp-js');
      io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('is-visible'); io?.unobserve(e.target); } }), { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
      el.querySelectorAll('[data-reveal]').forEach((n) => io!.observe(n));
    }
    return () => {
      window.removeEventListener('scroll', on);
      io?.disconnect();
      el?.classList.remove('lp-js');
      if (made) meta?.remove(); else if (meta) meta.content = prev;
    };
  }, []);

  return (
    <div className="lp" ref={root}>
      <header className={`lp-nav ${scrolled ? 'scrolled' : ''}`}>
        <div className="lp-wrap lp-nav-in">
          <a href="#top" className="lp-logo" aria-label="زمام"><Brand /></a>
          <nav aria-label="أقسام الصفحة" id="lp-menu" className={menu ? 'open' : ''} onClick={() => setMenu(false)}>
            <a href="#features">المزايا</a>
            <a href="#cashier">الكاشير</a>
            <a href="#franchise">الامتياز</a>
            <a href="#how">كيف يعمل</a>
            <a href="#faq">أسئلة شائعة</a>
            <a href="#contact">تواصل معنا</a>
            <Link href="/login" className="lp-menu-login">تسجيل الدخول</Link>
          </nav>
          <div className="lp-nav-cta">
            <Link href="/login" className="lp-btn ghost">تسجيل الدخول</Link>
            <Link href="/demo" className="lp-btn primary">جرّب مجانًا</Link>
            <button className="lp-burger" aria-label="القائمة" aria-expanded={menu} aria-controls="lp-menu" onClick={() => setMenu(!menu)}><i /><i /><i /></button>
          </div>
        </div>
      </header>

      <main id="top">
        <section className="lp-hero">
          <div className="lp-wrap lp-hero-in">
            <div className="lp-hero-text">
              <span className="lp-pill lp-in" style={{ '--d': '0ms' } as React.CSSProperties}>نظام نقاط البيع للمطاعم والمقاهي وسلاسل الفروع</span>
              <h1 className="lp-in" style={{ '--d': '70ms' } as React.CSSProperties}>أدِر كل فروعك من مكان واحد، وبِع حتى لو انقطع الإنترنت</h1>
              <p className="lp-in" style={{ '--d': '140ms' } as React.CSSProperties}>كاشير سريع للصالة والسفري والدرايف ثرو وتطبيقات التوصيل، ومخزون وتكلفة وفوترة إلكترونية وتقارير، ولوحة واحدة تجمع الفروع المملوكة وفروع الامتياز.</p>
              <div className="lp-cta lp-in" style={{ '--d': '210ms' } as React.CSSProperties}>
                <Link href="/demo" className="lp-btn primary big">ابدأ التجربة المجانية</Link>
                <Link href="/login" className="lp-btn outline big">تسجيل الدخول</Link>
              </div>
              <ul className="lp-trust lp-in" style={{ '--d': '280ms' } as React.CSSProperties}>
                <li>متوافق مع هيئة الزكاة والضريبة والجمارك</li>
                <li>مُختبر لشبكات حتى 500 فرع</li>
                <li>واجهة عربية بالكامل</li>
              </ul>
            </div>
            <MockDashboard />
          </div>
        </section>

        <section className="lp-stats" aria-label="أرقام">
          <div className="lp-wrap lp-stats-in">
            <div data-reveal><CountUp to={500} /><span>فرع تتحمله الشبكة</span></div>
            <div data-reveal style={{ '--d': '80ms' } as React.CSSProperties}><CountUp to={46} /><span>تقريرًا جاهزًا</span></div>
            <div data-reveal style={{ '--d': '160ms' } as React.CSSProperties}><CountUp to={0} /><span>طلب يضيع عند انقطاع الإنترنت</span></div>
            <div data-reveal style={{ '--d': '240ms' } as React.CSSProperties}><b>ثوانٍ</b><span>لتقرير شهر كامل لكل الفروع</span></div>
          </div>
        </section>

        <section id="features" className="lp-sec">
          <div className="lp-wrap">
            <h2>كل ما تحتاجه سلسلة فروع في نظام واحد</h2>
            <p className="lp-sub">من نقطة البيع إلى القيد المحاسبي، بلا برامج منفصلة تحتاج ربطها ببعضها.</p>
            <div className="lp-grid">
              {FEATURES.map(([ic, t, d], i) => (
                <article key={t} className="lp-card" data-reveal style={{ '--d': `${(i % 3) * 70}ms` } as React.CSSProperties}>
                  <span className="lp-ic" aria-hidden>{ic}</span>
                  <h3>{t}</h3>
                  <p>{d}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section id="cashier" className="lp-sec alt">
          <div className="lp-wrap lp-split">
            <div data-reveal="start"><MockCashier /></div>
            <div data-reveal="end">
              <h2>كاشير مصمم لساعات الذروة</h2>
              <p className="lp-sub left">شاشة واضحة وأزرار كبيرة، وإيصال مطبوع بالعربية والإنجليزية. الموظفون يدخلون برمز PIN خاص بكل منهم.</p>
              <ul className="lp-list">
                <li><b>يعمل دون إنترنت</b> ويزامن لاحقًا بترتيب الطلبات نفسه.</li>
                <li><b>دفع مختلط</b> نقدًا وبطاقة وتطبيقات التوصيل، مع إدخال وإخراج النقد من الدرج.</li>
                <li><b>مرتجع جزئي</b> بإشعار دائن متوافق مع الفوترة الإلكترونية.</li>
                <li><b>واجهة بلغتين</b> لتناسب الفرق متعددة الجنسيات.</li>
                <li><b>أجهزة iPad وWindows</b> وطابعات الإيصالات الحرارية.</li>
              </ul>
            </div>
          </div>
        </section>

        <section id="franchise" className="lp-sec">
          <div className="lp-wrap lp-split rev">
            <div data-reveal="start">
              <h2>مملوك وامتياز، بلا خلط في الحسابات</h2>
              <p className="lp-sub left">كل فرع له مالك بتاريخ بداية ونهاية، فتبقى فواتير الأيام السابقة باسم مالكها حتى لو بيع الفرع لاحقًا.</p>
              <ul className="lp-list">
                <li><b>نسبة رسوم الامتياز والدعاية</b> تُحسب على المبيعات قبل الضريبة، وتُضاف الضريبة عند إصدار الفاتورة.</li>
                <li><b>حد أدنى للمبيعات</b> يُحسب بالتناسب عند تغيّر المالك أثناء الشهر.</li>
                <li><b>نقل فرع بين شركتين</b> برقم موافقة، دون أثر رجعي.</li>
                <li><b>رؤية مقيّدة</b>: مستخدم شركة الامتياز لا يرى إلا فروعه.</li>
              </ul>
            </div>
            <div className="lp-fee" aria-hidden data-reveal="end">
              <div className="lp-fee-h">كشف مستحقات — أكتوبر</div>
              {[['مبيعات قبل الضريبة', '412,300'], ['رسوم الامتياز (نسبة)', '20,615'], ['الدعاية (نسبة)', '8,246'], ['الضريبة على المستحقات', '4,329']].map(([a, b]) => (
                <div key={a} className="lp-fee-r"><span>{a}</span><b>{b}</b></div>
              ))}
              <div className="lp-fee-r tot"><span>الإجمالي المستحق</span><b>33,190</b></div>
              <small>أرقام توضيحية</small>
            </div>
          </div>
        </section>

        <section id="how" className="lp-sec alt">
          <div className="lp-wrap">
            <h2>تبدأ في ثلاث خطوات</h2>
            <p className="lp-sub">من الإعداد إلى أول عملية بيع في يوم واحد.</p>
            <div className="lp-steps">
              {STEPS.map(([n, t, d], i) => (
                <div key={n} className="lp-step" data-reveal style={{ '--d': `${i * 90}ms` } as React.CSSProperties}><span>{n}</span><h3>{t}</h3><p>{d}</p></div>
              ))}
            </div>
          </div>
        </section>

        <section id="faq" className="lp-sec">
          <div className="lp-wrap lp-faq">
            <h2>أسئلة شائعة</h2>
            <p className="lp-sub">إجابات سريعة عن أكثر ما يُسأل عنه.</p>
            {FAQ.map(([q, a], i) => (
              <div key={q} className={`lp-q ${open === i ? 'open' : ''}`}>
                <button onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>{q}<span aria-hidden>+</span></button>
                <div className="lp-a"><div><p>{a}</p></div></div>
              </div>
            ))}
          </div>
        </section>

        <section id="contact" className="lp-sec alt">
          <div className="lp-wrap lp-contact">
            <div>
              <h2>تواصل معنا</h2>
              <p className="lp-sub left">عندك سؤال، أو تريد عرض سعر لشبكة فروعك؟ اكتب لنا وسنرد عليك.</p>
              <ul className="lp-list">
                <li>نرد على الرسائل في أيام العمل.</li>
                <li>لمعرفة النظام بنفسك قبل التواصل، <Link href="/demo"><b>جرّب النسخة التجريبية</b></Link>.</li>
                <li>لديك حساب؟ <Link href="/login"><b>سجّل الدخول</b></Link> وافتح تذكرة من «الدعم الفني».</li>
              </ul>
            </div>
            <ContactForm />
          </div>
        </section>

        <section className="lp-final">
          <PosTerminal className="lp-fl term t2" />
          <PayCard className="lp-fl pay k3" />
          <Coin className="lp-fl coin c5" />
          <Coin className="lp-fl coin c6" />
          <Sparkle className="lp-fl spark s4" />
          <div className="lp-wrap">
            <h2>جرّب النظام على منشأة تجريبية جاهزة</h2>
            <p>سجّل في دقيقة، وتصفّح المنيو والتقارير والمخزون ببيانات حقيقية الشكل.</p>
            <div className="lp-cta center">
              <Link href="/demo" className="lp-btn light huge">ابدأ التجربة المجانية</Link>
              <Link href="/login" className="lp-link-light">لدي حساب؟ سجّل الدخول</Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="lp-foot">
        <div className="lp-wrap lp-foot-in">
          <span className="lp-logo" aria-label="زمام"><Brand light /></span>
          <span>© {new Date().getFullYear()} جميع الحقوق محفوظة</span>
          <span className="lp-foot-links"><Link href="/login">الدخول</Link><Link href="/demo">النسخة التجريبية</Link><a href="#contact">تواصل معنا</a><Link href="/terms">شروط الاستخدام</Link><Link href="/privacy">سياسة الخصوصية</Link></span>
        </div>
      </footer>
    </div>
  );
}
