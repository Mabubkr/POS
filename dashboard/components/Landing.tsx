'use client';

import Link from 'next/link';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { post } from '../lib/api';
import './landing.css';

const FEATURES = [
  ['📴', 'كاشير يعمل دون إنترنت', 'يبيع ويطبع الفاتورة حتى لو انقطع الاتصال، ويرسل كل شيء تلقائيًا عند عودته، بتسلسل فواتير لا يتكرر.'],
  ['🧾', 'فوترة إلكترونية (ZATCA)', 'فواتير مبسطة بـ QR وإشعارات دائنة للمرتجعات، مع متابعة الإرسال للهيئة من شاشة واحدة.'],
  ['🏪', 'كل الفروع في لوحة واحدة', 'مبيعات اللحظة، مقارنة الفروع والمناطق، وصلاحيات تحدد ما يراه كل مدير ومشرف.'],
  ['📊', '46 تقريرًا جاهزًا', 'الأصناف، الكاشير، طرق الدفع، الخصومات، الربحية، وقت الخدمة، والإقفال. تصدير Excel وطباعة.'],
  ['📦', 'مخزون وتكلفة تلقائيان', 'كل كوب يُباع يخصم البن والحليب والكوب بحسب الوصفة، وتعرف ربح كل منتج.'],
  ['🛒', 'مشتريات وموردون', 'فواتير الشراء والمرتجعات، سداد الموردين، الجرد والتحويل بين الفروع والهالك والتصنيع.'],
  ['🤝', 'إدارة الامتياز', 'مالك لكل فرع (مملوك أو شركة امتياز)، نقل ملكية بتاريخ نفاذ، وكشف مستحقات الإتاوة والدعاية.'],
  ['🚗', 'الدرايف ثرو ووقت الخدمة', 'نوع طلب مخصص للسيارات وقياس زمن الخدمة لكل طلب وفرع وفترة.'],
  ['🔒', 'إقفال وتدقيق', 'نهاية يوم تلقائية، إقفال الأشهر، وسجل تدقيق لكل تعديل حساس.'],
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
  ['هل أستطيع التجربة قبل الالتزام؟', 'نعم. اطلب النسخة التجريبية وستحصل على مقهى تجريبي جاهز بالبيانات تجرّب عليه كل الشاشات.'],
];

function MockDashboard() {
  const bars = [38, 52, 44, 66, 58, 80, 72, 90, 76, 100, 84, 70];
  return (
    <div className="lp-mock" aria-hidden>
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
  );
}

function MockCashier() {
  return (
    <div className="lp-pad" aria-hidden>
      <div className="lp-pad-head"><span>الكاشير</span><b className="off">● دون اتصال — 3 طلبات بانتظار الإرسال</b></div>
      <div className="lp-pad-grid">
        {['لاتيه', 'أمريكانو', 'كابتشينو', 'موكا', 'شاي كرك', 'كرواسون'].map((p) => <div key={p}>{p}</div>)}
      </div>
      <div className="lp-pad-total"><span>الإجمالي شامل الضريبة</span><b>41.40</b></div>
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
      <button className="lp-btn primary big" disabled={busy}>{busy ? 'جارٍ الإرسال…' : 'إرسال الرسالة'}</button>
    </form>
  );
}

export default function Landing() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState<number | null>(0);
  useEffect(() => {
    document.title = 'زمام — نظام نقاط البيع وإدارة الفروع';
    // الرابط المباشر لقسم (مثل /#contact): الصفحة تُرسم بعد التحميل فنمرّر يدويًا
    if (window.location.hash) setTimeout(() => document.getElementById(window.location.hash.slice(1))?.scrollIntoView(), 50);
    const on = () => setScrolled(window.scrollY > 8);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);

  return (
    <div className="lp">
      <header className={`lp-nav ${scrolled ? 'scrolled' : ''}`}>
        <div className="lp-wrap lp-nav-in">
          <a href="#top" className="lp-logo"><span aria-hidden>☕</span> زمام</a>
          <nav aria-label="أقسام الصفحة">
            <a href="#features">المزايا</a>
            <a href="#cashier">الكاشير</a>
            <a href="#franchise">الامتياز</a>
            <a href="#how">كيف يعمل</a>
            <a href="#faq">أسئلة شائعة</a>
            <a href="#contact">تواصل معنا</a>
          </nav>
          <div className="lp-nav-cta">
            <Link href="/login" className="lp-btn ghost">تسجيل الدخول</Link>
            <Link href="/demo" className="lp-btn primary">جرّب مجانًا</Link>
          </div>
        </div>
      </header>

      <main id="top">
        <section className="lp-hero">
          <div className="lp-wrap lp-hero-in">
            <div className="lp-hero-text">
              <span className="lp-pill">نظام نقاط البيع للمقاهي وسلاسل الفروع</span>
              <h1>أدِر كل فروعك من مكان واحد، وبِع حتى لو انقطع الإنترنت</h1>
              <p>كاشير سريع للدرايف ثرو والمقهى، ومخزون وتكلفة وفوترة إلكترونية وتقارير، ولوحة واحدة تجمع الفروع المملوكة وفروع الامتياز.</p>
              <div className="lp-cta">
                <Link href="/demo" className="lp-btn primary big">ابدأ التجربة المجانية</Link>
                <Link href="/login" className="lp-btn outline big">تسجيل الدخول</Link>
              </div>
              <ul className="lp-trust">
                <li>✓ متوافق مع هيئة الزكاة والضريبة والجمارك</li>
                <li>✓ مُختبر لشبكات حتى 500 فرع</li>
                <li>✓ واجهة عربية بالكامل</li>
              </ul>
            </div>
            <MockDashboard />
          </div>
        </section>

        <section className="lp-stats" aria-label="أرقام">
          <div className="lp-wrap lp-stats-in">
            <div><b>500</b><span>فرع تتحمله الشبكة</span></div>
            <div><b>46</b><span>تقريرًا جاهزًا</span></div>
            <div><b>0</b><span>طلب يضيع عند انقطاع الإنترنت</span></div>
            <div><b>ثوانٍ</b><span>لتقرير شهر كامل لكل الفروع</span></div>
          </div>
        </section>

        <section id="features" className="lp-sec">
          <div className="lp-wrap">
            <h2>كل ما تحتاجه سلسلة فروع في نظام واحد</h2>
            <p className="lp-sub">من نقطة البيع إلى القيد المحاسبي، بلا برامج منفصلة تحتاج ربطها ببعضها.</p>
            <div className="lp-grid">
              {FEATURES.map(([ic, t, d]) => (
                <article key={t} className="lp-card">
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
            <MockCashier />
            <div>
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
            <div>
              <h2>مملوك وامتياز، بلا خلط في الحسابات</h2>
              <p className="lp-sub left">كل فرع له مالك بتاريخ بداية ونهاية، فتبقى فواتير الأيام السابقة باسم مالكها حتى لو بيع الفرع لاحقًا.</p>
              <ul className="lp-list">
                <li><b>نسبة الإتاوة والدعاية</b> تُحسب على المبيعات قبل الضريبة، وتُضاف الضريبة عند إصدار الفاتورة.</li>
                <li><b>حد أدنى للمبيعات</b> يُحسب بالتناسب عند تغيّر المالك أثناء الشهر.</li>
                <li><b>نقل فرع بين شركتين</b> برقم موافقة، دون أثر رجعي.</li>
                <li><b>رؤية مقيّدة</b>: مستخدم شركة الامتياز لا يرى إلا فروعه.</li>
              </ul>
            </div>
            <div className="lp-fee" aria-hidden>
              <div className="lp-fee-h">كشف مستحقات — أكتوبر</div>
              {[['مبيعات قبل الضريبة', '412,300'], ['الإتاوة (نسبة)', '20,615'], ['الدعاية (نسبة)', '8,246'], ['الضريبة على المستحقات', '4,329']].map(([a, b]) => (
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
            <div className="lp-steps">
              {STEPS.map(([n, t, d]) => (
                <div key={n} className="lp-step"><span>{n}</span><h3>{t}</h3><p>{d}</p></div>
              ))}
            </div>
          </div>
        </section>

        <section id="faq" className="lp-sec">
          <div className="lp-wrap lp-faq">
            <h2>أسئلة شائعة</h2>
            {FAQ.map(([q, a], i) => (
              <div key={q} className={`lp-q ${open === i ? 'open' : ''}`}>
                <button onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>{q}<span aria-hidden>{open === i ? '−' : '+'}</span></button>
                {open === i && <p>{a}</p>}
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
          <div className="lp-wrap">
            <h2>جرّب النظام على مقهى تجريبي جاهز</h2>
            <p>سجّل في دقيقة، وتصفّح المنيو والتقارير والمخزون ببيانات حقيقية الشكل.</p>
            <div className="lp-cta center">
              <Link href="/demo" className="lp-btn light big">ابدأ التجربة المجانية</Link>
              <Link href="/login" className="lp-btn ghost-light big">لدي حساب</Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="lp-foot">
        <div className="lp-wrap lp-foot-in">
          <span className="lp-logo"><span aria-hidden>☕</span> زمام</span>
          <span>© {new Date().getFullYear()} جميع الحقوق محفوظة</span>
          <span><Link href="/login">الدخول</Link> · <Link href="/demo">النسخة التجريبية</Link> · <a href="#contact">تواصل معنا</a></span>
        </div>
      </footer>
    </div>
  );
}
