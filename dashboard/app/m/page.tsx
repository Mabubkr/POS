'use client';

import { useSearchParams } from 'next/navigation';
import { CSSProperties, ReactNode, Suspense, TouchEvent as RTouchEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { API, imageSrc } from '../../lib/api';
import { ALLERGENS, DEFAULT_MENU_COLOR, TAGS } from '../../lib/menuCatalog';
import './menu.css';

interface Choice { name: string; nameEn: string | null; price: number }
interface Option { name: string; nameEn: string | null; required: boolean; max: number; choices: Choice[] }
interface Item {
  id: string; name: string; nameEn: string | null; description: string | null; imageUrl: string | null;
  calories: number | null; price: number; takeawayPrice: number | null; options: Option[];
  allergens?: string[]; tags?: string[];
  sizes?: { name: string; price: number; takeawayPrice: number | null }[];
}
interface Cat { id: string; name: string; nameEn: string | null; color: string | null; imageUrl?: string | null; products: Item[] }
interface Banner { id: string; title: string | null; titleEn: string | null; subtitle: string | null; subtitleEn: string | null; imageUrl: string; linkType: string; linkId: string | null }
interface Menu {
  theme?: { coverUrl: string | null; color: string | null; dark: boolean };
  banners?: Banner[];
  company: { name: string; nameEn: string | null; logoUrl: string | null };
  branch: { name: string; nameEn: string | null; city: string | null };
  note: string | null;
  categories: Cat[];
}

const T = {
  ar: {
    search: 'ابحث عن صنف…', none: 'لا توجد أصناف مطابقة', cal: 'سعرة', takeaway: 'سفري', sar: 'ر.س', free: 'مجانًا', from: 'يبدأ من',
    sizes: 'المقاسات', options: 'الإضافات', required: 'اختيار مطلوب', upTo: (n: number) => `حتى ${n}`, unavailable: 'المنيو غير متاح حاليًا',
    unavailableHint: 'اطلب المنيو من الموظف، أو حاول بعد قليل.', close: 'إغلاق', lang: 'EN', allergens: 'يحتوي على', filter: 'تصفية',
    exclude: 'إخفاء الأصناف التي تحتوي على', sort: 'الترتيب', sortDefault: 'ترتيب المنيو', sortLow: 'الأقل سعرًا', sortHigh: 'الأعلى سعرًا',
    apply: 'عرض النتائج', reset: 'مسح', items: (n: number) => `${n} ${n === 1 ? 'صنف' : n <= 10 ? 'أصناف' : 'صنفًا'}`, categories: 'الأقسام',
    allergyNote: 'المعلومات استرشادية؛ إن كانت لديك حساسية شديدة فاسأل الموظف قبل الطلب.', powered: 'منيو إلكتروني بواسطة زمام',
  },
  en: {
    search: 'Search the menu…', none: 'No matching items', cal: 'kcal', takeaway: 'Takeaway', sar: 'SAR', free: 'Free', from: 'From',
    sizes: 'Sizes', options: 'Add-ons', required: 'Required', upTo: (n: number) => `Up to ${n}`, unavailable: 'Menu is not available right now',
    unavailableHint: 'Please ask our staff for the menu, or try again shortly.', close: 'Close', lang: 'ع', allergens: 'Contains', filter: 'Filter',
    exclude: 'Hide items that contain', sort: 'Sort', sortDefault: 'Menu order', sortLow: 'Price: low to high', sortHigh: 'Price: high to low',
    apply: 'Show results', reset: 'Clear', items: (n: number) => `${n} item${n === 1 ? '' : 's'}`, categories: 'Categories',
    allergyNote: 'For guidance only — if you have a severe allergy, please ask our staff before ordering.', powered: 'Digital menu by Zimam',
  },
};
type Lang = keyof typeof T;
type Sort = 'menu' | 'low' | 'high';

const money = (h: number) => (h / 100).toLocaleString('en-US', { minimumFractionDigits: h % 100 ? 2 : 0, maximumFractionDigits: 2 });
const norm = (s: string) => s.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').toLowerCase();
const reduced = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** يظهر العنصر بحركة ناعمة عند دخوله الشاشة (مرة واحدة) */
function useReveal(dep: unknown) {
  useEffect(() => {
    const els = document.querySelectorAll<HTMLElement>('[data-rv]:not(.in)');
    if (reduced() || !('IntersectionObserver' in window)) { els.forEach((e) => e.classList.add('in')); return; }
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, [dep]);
}

function MenuView() {
  const code = useSearchParams().get('b') ?? '';
  const [menu, setMenu] = useState<Menu | null>(null);
  const [failed, setFailed] = useState(false);
  const [lang, setLang] = useState<Lang>('ar');
  const [hasEn, setHasEn] = useState(false);
  const [q, setQ] = useState('');
  const [active, setActive] = useState<string | null>(null);
  const [open, setOpen] = useState<Item | null>(null);
  const [closing, setClosing] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [sort, setSort] = useState<Sort>('menu');
  const [stuck, setStuck] = useState(false);
  const tabs = useRef<HTMLDivElement>(null);
  const hero = useRef<HTMLDivElement>(null);
  const t = T[lang];
  const L = useCallback((o: { name: string; nameEn?: string | null }) => (lang === 'en' && o.nameEn ? o.nameEn : o.name), [lang]);

  useEffect(() => {
    if (!code) { setFailed(true); return; }
    fetch(`${API}/public/menu/${encodeURIComponent(code)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((m: Menu) => {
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

  const color = menu?.theme?.color || DEFAULT_MENU_COLOR;
  const dark = !!menu?.theme?.dark;
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    if (menu) document.title = `${L(menu.company)} — ${lang === 'ar' ? 'المنيو' : 'Menu'}`;
    if (menu) { try { localStorage.setItem('menu.lang', lang); } catch { /* */ } }
    // لون شريط المتصفح بلون المنيو
    let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta) { meta = document.createElement('meta'); meta.name = 'theme-color'; document.head.appendChild(meta); }
    meta.content = dark ? '#111214' : color;
    return () => { document.documentElement.dir = 'rtl'; document.documentElement.lang = 'ar'; };
  }, [lang, menu, L, color, dark]);

  // الغلاف يتحرك بعمق خفيف، والشريط العلوي يكتسب خلفية عند الالتصاق
  useEffect(() => {
    if (!menu) return;
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const y = window.scrollY;
        if (hero.current && !reduced()) hero.current.style.setProperty('--py', `${Math.min(y, 400)}px`);
        const bar = document.querySelector('.mn-bar');
        if (bar) setStuck(bar.getBoundingClientRect().top <= 0.5);
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => { window.removeEventListener('scroll', onScroll); cancelAnimationFrame(raf); };
  }, [menu]);

  const shown = useMemo(() => {
    if (!menu) return [];
    const words = norm(q).split(/\s+/).filter(Boolean);
    return menu.categories
      .map((c) => {
        let products = c.products.filter((p) =>
          (!excluded.length || !(p.allergens ?? []).some((a) => excluded.includes(a)))
          && (!words.length || words.every((w) => norm(`${p.name} ${p.nameEn ?? ''} ${p.description ?? ''} ${c.name} ${c.nameEn ?? ''}`).includes(w))));
        if (sort !== 'menu') products = [...products].sort((a, b) => (sort === 'low' ? a.price - b.price : b.price - a.price));
        return { ...c, products };
      })
      .filter((c) => c.products.length);
  }, [menu, q, excluded, sort]);
  const filtering = !!q || excluded.length > 0;
  useReveal(shown);

  // القسم الظاهر يُبرز في الشريط
  useEffect(() => {
    if (!menu) return;
    const io = new IntersectionObserver((entries) => {
      const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (vis) setActive(vis.target.id.replace('c-', ''));
    }, { rootMargin: '-140px 0px -55% 0px' });
    shown.forEach((c) => { const el = document.getElementById(`c-${c.id}`); if (el) io.observe(el); });
    return () => io.disconnect();
  }, [menu, shown]);
  useEffect(() => {
    const el = tabs.current?.querySelector<HTMLElement>(`[data-id="${active}"]`);
    if (el && tabs.current) tabs.current.scrollTo({ left: el.offsetLeft - tabs.current.clientWidth / 2 + el.clientWidth / 2, behavior: reduced() ? 'auto' : 'smooth' });
  }, [active]);

  const goCat = (id: string) => {
    setActive(id);
    const el = document.getElementById(`c-${id}`);
    if (el) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 118, behavior: reduced() ? 'auto' : 'smooth' });
  };

  // لوحة التفاصيل: زر الرجوع في الجوال يغلقها بدل مغادرة الصفحة
  const openItem = (p: Item) => {
    setOpen(p);
    setClosing(false);
    history.pushState({ mnSheet: 1 }, '');
  };
  const closeItem = useCallback((fromPop = false) => {
    setClosing(true);
    setTimeout(() => { setOpen(null); setClosing(false); }, reduced() ? 0 : 260);
    if (!fromPop && history.state?.mnSheet) history.back();
  }, []);
  useEffect(() => {
    const onPop = () => { if (open) closeItem(true); };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [open, closeItem]);
  useEffect(() => {
    document.body.style.overflow = open || filterOpen ? 'hidden' : '';
    return () => { document.body.style.overflow = ''; };
  }, [open, filterOpen]);

  const onBanner = (b: Banner) => {
    if (!menu || !b.linkId) return;
    if (b.linkType === 'CATEGORY') goCat(b.linkId);
    if (b.linkType === 'PRODUCT') {
      const p = menu.categories.flatMap((c) => c.products).find((x) => x.id === b.linkId);
      if (p) openItem(p);
    }
  };

  const style = { '--mn': color } as CSSProperties;
  if (failed) {
    return (
      <div className="mn" style={style}>
        <div className="mn-empty">
          <div className="mn-empty-icon" aria-hidden>🍽️</div>
          <h1>{t.unavailable}</h1>
          <p>{t.unavailableHint}</p>
        </div>
      </div>
    );
  }
  if (!menu) return <Skeleton />;

  const cover = imageSrc(menu.theme?.coverUrl ?? null);
  const logo = imageSrc(menu.company.logoUrl);
  const price = (h: number) => <span className="mn-price">{money(h)}<small> {t.sar}</small></span>;
  const total = shown.reduce((n, c) => n + c.products.length, 0);

  return (
    <div className={`mn ${dark ? 'mn-dark' : ''}`} style={style} data-lang={lang}>
      <header className="mn-hero" ref={hero}>
        <div className="mn-cover">
          {cover ? <img src={cover} alt="" fetchPriority="high" /> : <div className="mn-cover-fallback" />}
        </div>
        {hasEn && <button className="mn-lang" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')} aria-label={lang === 'ar' ? 'English' : 'العربية'}>{t.lang}</button>}
        <div className="mn-brand">
          <div className="mn-logo">{logo ? <img src={logo} alt="" /> : <span>{L(menu.company).slice(0, 1)}</span>}</div>
          <h1>{L(menu.company)}</h1>
          <p>{L(menu.branch)}{menu.branch.city ? ` · ${menu.branch.city}` : ''}</p>
        </div>
      </header>

      {!!menu.banners?.length && !filtering && <Banners banners={menu.banners} L={(b) => ({ title: lang === 'en' && b.titleEn ? b.titleEn : b.title, sub: lang === 'en' && b.subtitleEn ? b.subtitleEn : b.subtitle })} onTap={onBanner} />}

      <div className={`mn-bar ${stuck ? 'stuck' : ''}`}>
        <div className="mn-search-row">
          <label className="mn-search">
            <svg viewBox="0 0 24 24" aria-hidden><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
            <input type="search" placeholder={t.search} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t.search} />
          </label>
          <button className={`mn-filter-btn ${excluded.length || sort !== 'menu' ? 'on' : ''}`} onClick={() => setFilterOpen(true)} aria-label={t.filter}>
            <svg viewBox="0 0 24 24" aria-hidden><path d="M4 6h16M7 12h10M10 18h4" /></svg>
            {excluded.length > 0 && <b>{excluded.length}</b>}
          </button>
        </div>
        <nav className="mn-tabs" ref={tabs} aria-label={t.categories}>
          {shown.map((c) => (
            <button key={c.id} data-id={c.id} className={active === c.id ? 'on' : ''} onClick={() => goCat(c.id)}>
              {c.imageUrl && <img src={imageSrc(c.imageUrl)!} alt="" />}
              {L(c)}
            </button>
          ))}
        </nav>
      </div>

      <main className="mn-body">
        {filtering && <p className="mn-count">{t.items(total)}</p>}
        {!shown.length && <p className="mn-none">{t.none}</p>}
        {shown.map((c) => (
          <section key={c.id} id={`c-${c.id}`} className="mn-cat">
            {c.imageUrl ? (
              <div className="mn-cat-banner" data-rv>
                <img src={imageSrc(c.imageUrl)!} alt="" loading="lazy" />
                <h2>{L(c)}<small>{t.items(c.products.length)}</small></h2>
              </div>
            ) : (
              <h2 className="mn-cat-title" data-rv>{L(c)}<small>{t.items(c.products.length)}</small></h2>
            )}
            <div className="mn-grid">
              {c.products.map((p, i) => {
                const img = imageSrc(p.imageUrl);
                const tag = p.tags?.[0];
                return (
                  <button key={p.id} className="mn-card" data-rv style={{ '--i': i % 6 } as CSSProperties} onClick={() => openItem(p)}>
                    <div className="mn-card-img">
                      {img ? <img src={img} alt="" loading="lazy" /> : <span className="mn-ph">{L(p).slice(0, 1)}</span>}
                      {tag && TAGS[tag] && <span className={`mn-tag t-${TAGS[tag].tone}`}>{TAGS[tag][lang]}</span>}
                    </div>
                    <div className="mn-card-body">
                      <strong>{L(p)}</strong>
                      {p.calories != null && <span className="mn-cal">{p.calories} {t.cal}</span>}
                      <div className="mn-card-foot">
                        <span>{p.sizes && p.sizes.length > 1 && <small className="mn-from">{t.from} </small>}{price(p.price)}</span>
                        {!!p.allergens?.length && <span className="mn-alg-mini" aria-hidden>{p.allergens.slice(0, 3).map((a) => ALLERGENS[a]?.icon).join('')}</span>}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
        <footer className="mn-foot">
          {menu.note && <p className="mn-note">{menu.note}</p>}
          <p className="mn-powered">{t.powered}</p>
        </footer>
      </main>

      {open && (
        <div className={`mn-sheet-bg ${closing ? 'out' : ''}`} onClick={() => closeItem()}>
          <Sheet item={open} lang={lang} L={L} onClose={() => closeItem()} price={price} />
        </div>
      )}

      {filterOpen && (
        <div className="mn-sheet-bg" onClick={() => setFilterOpen(false)}>
          <div className="mn-sheet mn-filter" role="dialog" aria-modal="true" aria-label={t.filter} onClick={(e) => e.stopPropagation()}>
            <div className="mn-grab" />
            <h3>{t.sort}</h3>
            <div className="mn-chips">
              {(['menu', 'low', 'high'] as Sort[]).map((s) => (
                <button key={s} className={sort === s ? 'on' : ''} onClick={() => setSort(s)}>{s === 'menu' ? t.sortDefault : s === 'low' ? t.sortLow : t.sortHigh}</button>
              ))}
            </div>
            <h3>{t.exclude}</h3>
            <div className="mn-chips">
              {Object.entries(ALLERGENS).filter(([k]) => menu.categories.some((c) => c.products.some((p) => p.allergens?.includes(k)))).map(([k, a]) => (
                <button key={k} className={excluded.includes(k) ? 'on' : ''} onClick={() => setExcluded(excluded.includes(k) ? excluded.filter((x) => x !== k) : [...excluded, k])}>
                  <span aria-hidden>{a.icon}</span> {a[lang]}
                </button>
              ))}
            </div>
            <p className="mn-hint">{t.allergyNote}</p>
            <div className="mn-sheet-actions">
              <button className="mn-btn ghost" onClick={() => { setExcluded([]); setSort('menu'); }}>{t.reset}</button>
              <button className="mn-btn" onClick={() => setFilterOpen(false)}>{t.apply} ({total})</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** بانرات متحركة: تمرير باللمس مع انتقال تلقائي كل 5 ثوانٍ */
function Banners({ banners, L, onTap }: { banners: Banner[]; L: (b: Banner) => { title: string | null; sub: string | null }; onTap: (b: Banner) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [idx, setIdx] = useState(0);
  const paused = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onScroll = () => setIdx(Math.round(Math.abs(el.scrollLeft) / el.clientWidth));
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);
  useEffect(() => {
    if (banners.length < 2 || reduced()) return;
    const id = setInterval(() => {
      const el = ref.current;
      if (!el || paused.current) return;
      const next = (idx + 1) % banners.length;
      const dir = getComputedStyle(el).direction === 'rtl' ? -1 : 1;
      el.scrollTo({ left: dir * next * el.clientWidth, behavior: 'smooth' });
    }, 5000);
    return () => clearInterval(id);
  }, [idx, banners.length]);
  return (
    <section className="mn-banners" aria-roledescription="carousel">
      <div className="mn-banner-track" ref={ref} onTouchStart={() => { paused.current = true; }} onTouchEnd={() => { setTimeout(() => { paused.current = false; }, 4000); }}>
        {banners.map((b) => {
          const { title, sub } = L(b);
          return (
            <button key={b.id} className="mn-banner" onClick={() => onTap(b)} disabled={b.linkType === 'NONE' || !b.linkId}>
              <img src={imageSrc(b.imageUrl)!} alt={title ?? ''} />
              {(title || sub) && <div className="mn-banner-text">{title && <strong>{title}</strong>}{sub && <span>{sub}</span>}</div>}
            </button>
          );
        })}
      </div>
      {banners.length > 1 && (
        <div className="mn-dots" aria-hidden>{banners.map((b, i) => <i key={b.id} className={i === idx ? 'on' : ''} />)}</div>
      )}
    </section>
  );
}

/** لوحة تفاصيل الصنف: تنزلق من الأسفل، وتُسحب للأسفل للإغلاق */
function Sheet({ item, lang, L, onClose, price }: { item: Item; lang: Lang; L: (o: { name: string; nameEn?: string | null }) => string; onClose: () => void; price: (h: number) => ReactNode }) {
  const t = T[lang];
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; dy: number } | null>(null);
  const img = imageSrc(item.imageUrl);
  const desc = lang === 'ar' || !item.nameEn ? item.description : null;
  const onStart = (e: RTouchEvent) => { if ((ref.current?.scrollTop ?? 0) <= 0) drag.current = { y: e.touches[0].clientY, dy: 0 }; };
  const onMove = (e: RTouchEvent) => {
    if (!drag.current || !ref.current) return;
    drag.current.dy = Math.max(0, e.touches[0].clientY - drag.current.y);
    ref.current.style.transform = `translateY(${drag.current.dy}px)`;
  };
  const onEnd = () => {
    if (!drag.current || !ref.current) return;
    const { dy } = drag.current;
    drag.current = null;
    ref.current.style.transform = '';
    if (dy > 110) onClose();
  };
  return (
    <div className="mn-sheet" role="dialog" aria-modal="true" aria-label={L(item)} ref={ref} onClick={(e) => e.stopPropagation()}
      onTouchStart={onStart} onTouchMove={onMove} onTouchEnd={onEnd}>
      <div className="mn-grab" />
      <button className="mn-x" onClick={onClose} aria-label={t.close}>×</button>
      {img && <div className="mn-sheet-img"><img src={img} alt="" /></div>}
      <div className="mn-sheet-body">
        {!!item.tags?.length && (
          <div className="mn-tags">{item.tags.filter((g) => TAGS[g]).map((g) => <span key={g} className={`mn-tag t-${TAGS[g].tone}`}>{TAGS[g][lang]}</span>)}</div>
        )}
        <h3>{L(item)}</h3>
        {desc && <p className="mn-desc">{desc}</p>}
        <div className="mn-sheet-meta">
          <span>{item.sizes && item.sizes.length > 1 && <small className="mn-from">{t.from} </small>}{price(item.price)}</span>
          {item.calories != null && <span className="mn-pill">🔥 {item.calories} {t.cal}</span>}
          {item.takeawayPrice != null && <span className="mn-pill">{t.takeaway}: {money(item.takeawayPrice)} {t.sar}</span>}
        </div>
        {!!item.allergens?.length && (
          <div className="mn-block">
            <h4>{t.allergens}</h4>
            <div className="mn-alg">{item.allergens.filter((a) => ALLERGENS[a]).map((a) => <span key={a}><i aria-hidden>{ALLERGENS[a].icon}</i>{ALLERGENS[a][lang]}</span>)}</div>
          </div>
        )}
        {!!item.sizes?.length && (
          <div className="mn-block">
            <h4>{t.sizes}</h4>
            <div className="mn-sizes">
              {item.sizes.map((z) => (
                <div key={z.name}><span>{z.name}</span><b>{money(z.price)} <small>{t.sar}</small></b>{z.takeawayPrice != null && <small>{t.takeaway} {money(z.takeawayPrice)}</small>}</div>
              ))}
            </div>
          </div>
        )}
        {item.options.map((o) => (
          <div key={o.name} className="mn-block">
            <h4>{L(o)} <small>{o.required ? t.required : t.upTo(o.max)}</small></h4>
            <ul className="mn-opts">
              {o.choices.map((ch) => <li key={ch.name}><span>{L(ch)}</span><span>{ch.price ? `+${money(ch.price)} ${t.sar}` : t.free}</span></li>)}
            </ul>
          </div>
        ))}
        {!!item.allergens?.length && <p className="mn-hint">{t.allergyNote}</p>}
      </div>
    </div>
  );
}

/** هيكل أثناء التحميل بدل شاشة فارغة */
function Skeleton() {
  return (
    <div className="mn mn-skel" aria-busy="true">
      <div className="mn-cover sk" />
      <div className="mn-brand"><div className="mn-logo sk" /><div className="sk sk-line w60" /><div className="sk sk-line w40" /></div>
      <div className="mn-body">
        <div className="sk sk-line w30" style={{ height: 22, margin: '24px 0 14px' }} />
        <div className="mn-grid">{Array.from({ length: 6 }, (_, i) => <div key={i} className="mn-card sk-card"><div className="mn-card-img sk" /><div className="mn-card-body"><div className="sk sk-line w80" /><div className="sk sk-line w40" /></div></div>)}</div>
      </div>
    </div>
  );
}

export default function PublicMenuPage() {
  return <Suspense fallback={<Skeleton />}><MenuView /></Suspense>;
}
