'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { API, imageSrc } from '../../lib/api';

interface Choice { name: string; nameEn: string | null; price: number }
interface Option { name: string; nameEn: string | null; required: boolean; max: number; choices: Choice[] }
interface Item {
  id: string; name: string; nameEn: string | null; description: string | null; imageUrl: string | null;
  calories: number | null; price: number; takeawayPrice: number | null; options: Option[];
  sizes?: { name: string; price: number; takeawayPrice: number | null }[];
}
interface Menu {
  company: { name: string; nameEn: string | null; logoUrl: string | null };
  branch: { name: string; nameEn: string | null; city: string | null };
  note: string | null;
  categories: { id: string; name: string; nameEn: string | null; color: string | null; products: Item[] }[];
}

const T = {
  ar: { search: 'ابحث في المنيو', none: 'لا توجد نتائج', cal: 'سعرة', takeaway: 'سفري', sar: 'ر.س', free: 'مجانًا', from: 'من', sizes: 'المقاسات', options: 'الخيارات', required: 'اختيار واحد مطلوب', upTo: (n: number) => `حتى ${n}`, unavailable: 'المنيو غير متاح حاليًا', unavailableHint: 'اطلب المنيو من الموظف، أو حاول بعد قليل.', loading: 'جارٍ تحميل المنيو…', close: 'إغلاق', all: 'الكل', lang: 'English' },
  en: { search: 'Search the menu', none: 'No results', cal: 'kcal', takeaway: 'Takeaway', sar: 'SAR', free: 'Free', from: 'From', sizes: 'Sizes', options: 'Options', required: 'Choose one', upTo: (n: number) => `Up to ${n}`, unavailable: 'Menu is not available right now', unavailableHint: 'Please ask our staff for the menu, or try again shortly.', loading: 'Loading menu…', close: 'Close', all: 'All', lang: 'العربية' },
};
type Lang = keyof typeof T;

const money = (h: number) => (h / 100).toLocaleString('en-US', { minimumFractionDigits: h % 100 ? 2 : 0, maximumFractionDigits: 2 });
const norm = (s: string) => s.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').toLowerCase();

function MenuView() {
  const code = useSearchParams().get('b') ?? '';
  const [menu, setMenu] = useState<Menu | null>(null);
  const [failed, setFailed] = useState(false);
  const [lang, setLang] = useState<Lang>('ar');
  const [hasEn, setHasEn] = useState(false);
  const [q, setQ] = useState('');
  const [active, setActive] = useState<string | null>(null);
  const [open, setOpen] = useState<Item | null>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const t = T[lang];
  // الاسم بالإنجليزية إن وُجد، وإلا العربي
  const L = (o: { name: string; nameEn?: string | null }) => (lang === 'en' && o.nameEn ? o.nameEn : o.name);

  useEffect(() => {
    if (!code) { setFailed(true); return; }
    fetch(`${API}/public/menu/${encodeURIComponent(code)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((m: Menu) => {
        // الإنجليزية تُعرض فقط إن كانت أغلب المنتجات لها أسماء بالإنجليزية
        const all = m.categories.flatMap((c) => c.products);
        const en = all.length > 0 && all.filter((p) => p.nameEn).length / all.length >= 0.5;
        setHasEn(en);
        let saved: string | null = null;
        try { saved = localStorage.getItem('menu.lang'); } catch { /* */ }
        if (en && (saved === 'en' || (!saved && !navigator.language.startsWith('ar')))) setLang('en');
        setMenu(m);
        setActive(m.categories[0]?.id ?? null);
      })
      .catch(() => setFailed(true));
  }, [code]);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    if (menu) document.title = `${L(menu.company)} — ${lang === 'ar' ? 'المنيو' : 'Menu'}`;
    if (menu) { try { localStorage.setItem('menu.lang', lang); } catch { /* */ } }
    return () => { document.documentElement.dir = 'rtl'; document.documentElement.lang = 'ar'; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang, menu]);

  // التصنيف الظاهر حاليًا أثناء التمرير يُبرز في الشريط العلوي
  useEffect(() => {
    if (!menu || q) return;
    const io = new IntersectionObserver((entries) => {
      const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (vis) setActive(vis.target.id.replace('c-', ''));
    }, { rootMargin: '-120px 0px -60% 0px' });
    menu.categories.forEach((c) => { const el = document.getElementById(`c-${c.id}`); if (el) io.observe(el); });
    return () => io.disconnect();
  }, [menu, q]);
  useEffect(() => {
    tabs.current?.querySelector(`[data-id="${active}"]`)?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  }, [active]);

  const shown = useMemo(() => {
    if (!menu) return [];
    const words = norm(q).split(/\s+/).filter(Boolean);
    if (!words.length) return menu.categories;
    return menu.categories
      .map((c) => ({ ...c, products: c.products.filter((p) => words.every((w) => norm(`${p.name} ${p.nameEn ?? ''} ${p.description ?? ''} ${c.name} ${c.nameEn ?? ''}`).includes(w))) }))
      .filter((c) => c.products.length);
  }, [menu, q]);

  if (failed) {
    return (
      <div className="qm-empty">
        <div className="qm-empty-icon" aria-hidden>🍽️</div>
        <h1>{t.unavailable}</h1>
        <p>{t.unavailableHint}</p>
      </div>
    );
  }
  if (!menu) return <div className="qm-empty"><p>{t.loading}</p></div>;

  const price = (h: number) => <span className="qm-price">{money(h)} <small>{t.sar}</small></span>;
  const logo = imageSrc(menu.company.logoUrl);

  return (
    <div className="qm" data-lang={lang}>
      <header className="qm-head">
        {logo && <img src={logo} alt="" className="qm-logo" />}
        <div className="qm-title">
          <h1>{L(menu.company)}</h1>
          <div>{L(menu.branch)}{menu.branch.city ? ` · ${menu.branch.city}` : ''}</div>
        </div>
        {hasEn && <button className="qm-lang" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>{t.lang}</button>}
      </header>

      <div className="qm-sticky">
        <input className="qm-search" type="search" placeholder={t.search} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t.search} />
        {!q && (
          <nav className="qm-tabs" ref={tabs} aria-label={lang === 'ar' ? 'التصنيفات' : 'Categories'}>
            {menu.categories.map((c) => (
              <button key={c.id} data-id={c.id} className={active === c.id ? 'on' : ''}
                onClick={() => { setActive(c.id); document.getElementById(`c-${c.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}>
                {L(c)}
              </button>
            ))}
          </nav>
        )}
      </div>

      <main className="qm-body">
        {!shown.length && <p className="qm-none">{t.none}</p>}
        {shown.map((c) => (
          <section key={c.id} id={`c-${c.id}`} className="qm-cat">
            <h2>{L(c)}</h2>
            <div className="qm-list">
              {c.products.map((p) => {
                const img = imageSrc(p.imageUrl);
                const desc = lang === 'ar' || !p.nameEn ? p.description : null;
                return (
                  <button key={p.id} className="qm-item" onClick={() => setOpen(p)}>
                    <div className="qm-info">
                      <strong>{L(p)}</strong>
                      {desc && <span className="qm-desc">{desc}</span>}
                      <span className="qm-meta">
                        {p.sizes && p.sizes.length > 1 && <small>{t.from}</small>}
                        {price(p.price)}
                        {p.calories != null && <span className="qm-cal">{p.calories} {t.cal}</span>}
                      </span>
                    </div>
                    {img && <img src={img} alt="" loading="lazy" className="qm-img" />}
                  </button>
                );
              })}
            </div>
          </section>
        ))}
        {menu.note && <p className="qm-note">{menu.note}</p>}
      </main>

      {open && (
        <div className="qm-sheet-bg" onClick={() => setOpen(null)}>
          <div className="qm-sheet" role="dialog" aria-modal="true" aria-label={L(open)} onClick={(e) => e.stopPropagation()}>
            {imageSrc(open.imageUrl) && <img src={imageSrc(open.imageUrl)!} alt="" className="qm-sheet-img" />}
            <div className="qm-sheet-body">
              <h3>{L(open)}</h3>
              {(lang === 'ar' || !open.nameEn) && open.description && <p className="qm-desc">{open.description}</p>}
              <div className="qm-meta big">
                {open.sizes && open.sizes.length > 1 && <small>{t.from}</small>}{price(open.price)}
                {open.takeawayPrice != null && <span className="qm-cal">{t.takeaway}: {money(open.takeawayPrice)} {t.sar}</span>}
                {open.calories != null && <span className="qm-cal">{open.calories} {t.cal}</span>}
              </div>
              {!!open.sizes?.length && (
                <div className="qm-opt">
                  <div className="qm-opt-head"><strong>{t.sizes}</strong></div>
                  <ul>
                    {open.sizes.map((z) => (
                      <li key={z.name}><span>{z.name}</span><span>{money(z.price)} {t.sar}{z.takeawayPrice != null ? ` · ${t.takeaway} ${money(z.takeawayPrice)}` : ''}</span></li>
                    ))}
                  </ul>
                </div>
              )}
              {open.options.map((o) => (
                <div key={o.name} className="qm-opt">
                  <div className="qm-opt-head"><strong>{L(o)}</strong><small>{o.required ? t.required : t.upTo(o.max)}</small></div>
                  <ul>
                    {o.choices.map((ch) => <li key={ch.name}><span>{L(ch)}</span><span>{ch.price ? `+${money(ch.price)} ${t.sar}` : t.free}</span></li>)}
                  </ul>
                </div>
              ))}
              <button className="qm-close" onClick={() => setOpen(null)}>{t.close}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function PublicMenuPage() {
  return <Suspense fallback={null}><MenuView /></Suspense>;
}
