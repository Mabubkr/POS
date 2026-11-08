'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, canAny, getSession, getToken, imageSrc, logout, saveSession, Session } from '../lib/api';
import Icon from './Icon';

/**
 * هيكل التنقل: 6 أقسام رئيسية. كل قسم يفتح في القائمة الجانبية ليُظهر شاشاته،
 * وشاشات القسم الواحد تظهر كتبويبات أعلى الصفحة للانتقال بينها مباشرة.
 * لكل شاشة الصلاحيات التي تُظهرها (يكفي أيٌّ منها).
 */
export interface NavItem { href: string; label: string; perm: string[] }
export interface NavGroup { key: string; label: string; icon: string; items: NavItem[] }
export const NAV_GROUPS: NavGroup[] = [
  { key: 'home', label: 'لوحة القيادة', icon: 'reports', items: [
    { href: '/', label: 'لوحة القيادة', perm: ['reports.view'] },
  ] },
  { key: 'menu', label: 'المنيو', icon: 'products', items: [
    { href: '/products', label: 'المنتجات', perm: ['menu.products'] },
    { href: '/categories', label: 'التصنيفات', perm: ['menu.categories'] },
    { href: '/modifiers', label: 'الإضافات', perm: ['menu.modifiers'] },
    { href: '/channels', label: 'الأسعار وقنوات التوصيل', perm: ['menu.channels'] },
    { href: '/inventory/recipes', label: 'وصفات المنيو', perm: ['recipes.manage'] },
  ] },
  { key: 'purchasing', label: 'المشتريات', icon: 'cart', items: [
    { href: '/inventory/purchases', label: 'الفواتير والمرتجعات', perm: ['inventory.purchases', 'inventory.post'] },
    { href: '/inventory/suppliers', label: 'الموردون والسداد', perm: ['inventory.suppliers', 'inventory.payments'] },
  ] },
  { key: 'inventory', label: 'المخزون والتصنيع', icon: 'box', items: [
    { href: '/inventory', label: 'الأصناف والأرصدة', perm: ['inventory.items'] },
    { href: '/inventory/production', label: 'التصنيع', perm: ['inventory.production'] },
    { href: '/inventory/stock', label: 'الجرد والتحويل والهالك', perm: ['inventory.stock', 'inventory.post'] },
    { href: '/inventory/reports', label: 'التقارير والقيود', perm: ['inventory.reports'] },
  ] },
  { key: 'closing', label: 'الإقفال والفوترة', icon: 'lock', items: [
    { href: '/periods', label: 'إقفال الأشهر والمزامنة', perm: ['periods.close'] },
    { href: '/zatca', label: 'الفوترة الإلكترونية', perm: ['zatca.view', 'zatca.manage'] },
  ] },
  { key: 'admin', label: 'الإعدادات', icon: 'settings', items: [
    { href: '/settings', label: 'بيانات المنشأة', perm: ['org.settings'] },
    { href: '/branches', label: 'الفروع والأجهزة', perm: ['org.branches'] },
    { href: '/users', label: 'الموظفون والصلاحيات', perm: ['org.users'] },
    { href: '/import', label: 'استيراد البيانات', perm: ['import.data'] },
  ] },
];
export const ALL_ITEMS = NAV_GROUPS.flatMap((g) => g.items);

type Theme = 'light' | 'dark' | 'auto';
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* تجاهل */ } },
};
export function applyTheme(t: Theme) {
  if (typeof document !== 'undefined') document.documentElement.setAttribute('data-theme', t);
}


interface Frame {
  session: Session | null;
  groups: NavGroup[];
  openMenu: () => void;
}
const FrameContext = createContext<Frame>({ session: null, groups: [], openMenu: () => undefined });
export const useFrame = () => useContext(FrameContext);

/**
 * الإطار الثابت للتطبيق: يُبنى مرة واحدة ويبقى أثناء التنقل بين الصفحات،
 * فلا تُعاد القائمة ولا يُعاد جلب الجلسة، وتبقى الأقسام المفتوحة كما هي.
 */
export default function AppFrame({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const bare = path === '/login' || path.startsWith('/platform');
  const [session, setSession] = useState<Session | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [rail, setRail] = useState(false);
  const [theme, setTheme] = useState<Theme>('light');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [pending, setPending] = useState<string | null>(null);

  // الجلسة: مرة عند التحميل، ومرة عند العودة من صفحة الدخول
  useEffect(() => {
    if (bare) return;
    if (!getToken()) {
      router.replace('/login');
      return;
    }
    setSession(getSession());
    setRail(store.get('pos.rail') === '1');
    setTheme((store.get('pos.theme') as Theme) || 'light');
    api<Session>('/auth/me')
      .then((fresh) => { saveSession(getToken()!, fresh); setSession(fresh); })
      .catch(() => undefined);
  }, [bare, router]);

  // انتهى التنقل
  useEffect(() => { setPending(null); setMenuOpen(false); }, [path]);

  const groups = useMemo(() => (session ? NAV_GROUPS
    .map((g) => ({ ...g, items: g.items.filter((i) => canAny(session, i.perm)) }))
    .filter((g) => g.items.length) : []), [session]);

  const openMenu = useCallback(() => setMenuOpen(true), []);
  const ctx = useMemo(() => ({ session, groups, openMenu }), [session, groups, openMenu]);

  if (bare) return <>{children}</>;

  const target = pending ?? path;
  const activeGroup = groups.find((g) => g.items.some((i) => i.href === target));
  const isOpen = (g: NavGroup) => open[g.key] ?? g.key === activeGroup?.key;
  const go = (href: string) => {
    if (href !== path) setPending(href);
  };

  const toggleRail = () => { setRail(!rail); store.set('pos.rail', rail ? '0' : '1'); };
  const cycleTheme = () => {
    const next: Theme = theme === 'light' ? 'dark' : theme === 'dark' ? 'auto' : 'light';
    setTheme(next);
    store.set('pos.theme', next);
    applyTheme(next);
  };
  const themeLabel = theme === 'light' ? 'فاتح' : theme === 'dark' ? 'داكن' : 'حسب الجهاز';

  return (
    <FrameContext.Provider value={ctx}>
      {pending && <div className="nav-progress" role="progressbar" aria-label="جارٍ فتح الصفحة" />}
      <div className={`shell ${rail ? 'rail' : ''}`}>
        {menuOpen && <div className="scrim" onClick={() => setMenuOpen(false)} />}
        <aside className={`sidebar ${menuOpen ? 'open' : ''}`} aria-label="القائمة الرئيسية">
          <div className="brand">
            {session?.company.logoUrl
              ? <img className="brand-logo" src={imageSrc(session.company.logoUrl)!} alt="" />
              : <span className="brand-logo mark" aria-hidden>{session?.company.name.trim().charAt(0) ?? ''}</span>}
            <div className="brand-text">
              <strong>{session?.company.name ?? '…'}</strong>
              <div className="small faint">لوحة التحكم</div>
            </div>
            <button className="btn ghost small icon rail-btn" onClick={toggleRail} aria-label={rail ? 'توسيع القائمة' : 'تصغير القائمة'} title={rail ? 'توسيع القائمة' : 'تصغير القائمة'}>
              <Icon name={rail ? 'expand' : 'collapse'} />
            </button>
          </div>
          <nav>
            {groups.map((g) => {
              const active = g.key === activeGroup?.key;
              if (g.items.length === 1) {
                const href = g.items[0].href;
                return (
                  <Link key={g.key} href={href} className={`nav-group-head ${active ? 'active' : ''}`} title={g.label}
                    onClick={() => go(href)} aria-current={path === href ? 'page' : undefined}>
                    <Icon name={g.icon} /> <span className="nav-label">{g.label}</span>
                  </Link>
                );
              }
              const expanded = isOpen(g);
              return (
                <div key={g.key} className={`nav-group ${expanded ? 'open' : ''} ${active ? 'has-active' : ''}`}>
                  <button className="nav-group-head" title={g.label} aria-expanded={expanded}
                    onClick={() => {
                      // نقرة واحدة تكفي: قسم مغلق يُفتح وينتقل لأول شاشاته، وقسم مفتوح يُطوى
                      if (rail || !expanded) {
                        setOpen({ ...open, [g.key]: true });
                        if (!active) { go(g.items[0].href); router.push(g.items[0].href); }
                      } else {
                        setOpen({ ...open, [g.key]: false });
                      }
                    }}>
                    <Icon name={g.icon} /> <span className="nav-label">{g.label}</span>
                    <span className="chev" aria-hidden><Icon name="chevron" size={14} /></span>
                  </button>
                  {expanded && !rail && (
                    <div className="nav-items">
                      {g.items.map((i) => (
                        <Link key={i.href} href={i.href} className={target === i.href ? 'active' : ''}
                          aria-current={path === i.href ? 'page' : undefined} onClick={() => go(i.href)}>{i.label}</Link>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </nav>
          <div className="sidebar-foot">
            <span className="avatar" aria-hidden>{session?.user.name.trim().charAt(0) ?? ''}</span>
            <div className="who">
              <div className="small">{session?.user.name}</div>
              <div className="small faint">{session?.user.role}</div>
            </div>
            <button className="btn ghost small icon" onClick={cycleTheme} title={`المظهر: ${themeLabel}`} aria-label={`المظهر: ${themeLabel}`}>
              <Icon name={theme === 'light' ? 'sun' : theme === 'dark' ? 'moon' : 'auto'} />
            </button>
            <button className="btn ghost small icon" onClick={logout} title="تسجيل الخروج" aria-label="تسجيل الخروج"><Icon name="logout" /></button>
          </div>
        </aside>
        <main className={`content ${pending ? 'is-pending' : ''}`}>{children}</main>
      </div>
    </FrameContext.Provider>
  );
}
