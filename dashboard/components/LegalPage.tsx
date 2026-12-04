import Link from 'next/link';
import Brand from './Brand';
import { Coin, PayCard, Sparkle } from './FloatArt';
import './landing.css';

export interface LegalSection { id: string; title: string; body: React.ReactNode }

/** يفصل الترقيم («١٢. العنوان») ليظهر داخل دائرة ذهبية */
function Num({ title }: { title: string }) {
  const m = title.match(/^([٠-٩0-9]+)\.\s*(.*)$/);
  if (!m) return <>{title}</>;
  return <><span className="lp-num">{m[1]}</span><span>{m[2]}</span></>;
}

/** قالب الصفحات القانونية (الشروط والخصوصية): نفس هوية الصفحة التعريفية، ويعمل بلا تسجيل دخول */
export default function LegalPage({ title, updated, intro, sections, other }: {
  title: string;
  updated: string;
  intro: string;
  sections: LegalSection[];
  other: { href: string; label: string };
}) {
  return (
    <div className="lp">
      <header className="lp-nav scrolled">
        <div className="lp-wrap lp-nav-in">
          <Link href="/" className="lp-logo" aria-label="زمام — الصفحة الرئيسية"><Brand /></Link>
          <nav aria-label="روابط الصفحة" style={{ display: 'flex' }}>
            <Link href="/">الرئيسية</Link>
            <Link href={other.href}>{other.label}</Link>
          </nav>
          <div className="lp-nav-cta">
            <Link href="/login" className="lp-btn ghost">تسجيل الدخول</Link>
            <Link href="/demo" className="lp-btn primary">جرّب مجانًا</Link>
          </div>
        </div>
      </header>

      <main>
        <section className="lp-legal-hero">
          <Coin className="lp-fl coin c7" />
          <PayCard className="lp-fl pay k4" />
          <Sparkle className="lp-fl spark s5" />
          <div className="lp-wrap">
            <h1>{title}</h1>
            <p>آخر تحديث: {updated}</p>
          </div>
        </section>

        <article className="lp-wrap lp-legal">
          <p className="lp-legal-intro">{intro}</p>
          <nav className="lp-legal-toc" aria-label="محتويات الصفحة">
            <b>المحتويات</b>
            <ol>
              {sections.map((s) => <li key={s.id}><a href={`#${s.id}`}><Num title={s.title} /></a></li>)}
            </ol>
          </nav>
          {sections.map((s) => (
            <section key={s.id} id={s.id}>
              <h2><Num title={s.title} /></h2>
              {s.body}
            </section>
          ))}
        </article>
      </main>

      <footer className="lp-foot">
        <div className="lp-wrap lp-foot-in">
          <span className="lp-logo" aria-label="زمام"><Brand light /></span>
          <span>© {new Date().getFullYear()} جميع الحقوق محفوظة</span>
          <span className="lp-foot-links">
            <Link href="/">الرئيسية</Link>
            <Link href="/terms">شروط الاستخدام</Link>
            <Link href="/privacy">سياسة الخصوصية</Link>
            <Link href="/#contact">تواصل معنا</Link>
          </span>
        </div>
      </footer>
    </div>
  );
}
