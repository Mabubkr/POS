'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, canAny, getSession, getToken, hasFeature, imageSrc, logout, reportClientError, saveSession, Session } from '../lib/api';
import Icon from './Icon';
import TableSort from './TableSort';
import Landing from './Landing';
import { modeLabel } from './SupportAccess';
import { arDays } from '../lib/arabic';
import { setFavicon, ZIMAM_FAVICON } from '../lib/brand';

/**
 * هيكل التنقل: 6 أقسام رئيسية. كل قسم يفتح في القائمة الجانبية ليُظهر شاشاته،
 * وشاشات القسم الواحد تظهر كتبويبات أعلى الصفحة للانتقال بينها مباشرة.
 * لكل شاشة الصلاحيات التي تُظهرها (يكفي أيٌّ منها).
 */
/** feature: خاصية الباقة التي تُظهر الشاشة (بدونها = متاحة لكل الباقات) */
/**
 * match: مسارات أخرى تُبرز هذا البند (شاشتان في بند واحد بتبويبين).
 * unless: يُخفى البند لمن يملك إحدى هذه الصلاحيات (يراه عبر بند آخر يجمع الشاشتين).
 */
export interface NavItem { href: string; label: string; perm: string[]; feature?: string; match?: string[]; unless?: string[] }
export interface NavGroup { key: string; label: string; icon: string; items: NavItem[] }
export const itemMatches = (i: NavItem, path: string) => i.href === path || !!i.match?.includes(path);
export const NAV_GROUPS: NavGroup[] = [
  { key: 'home', label: 'لوحة القيادة', icon: 'reports', items: [
    { href: '/', label: 'لوحة القيادة', perm: ['reports.view'] },
    { href: '/reports', label: 'مركز التقارير', perm: ['reports.view'] },
    { href: '/service-time', label: 'وقت الخدمة', perm: ['reports.view'] },
    { href: '/insights', label: 'التحليلات الذكية', perm: ['insights.view'], feature: 'insights' },
  ] },
  { key: 'menu', label: 'المنيو', icon: 'products', items: [
    { href: '/products', label: 'المنتجات', perm: ['menu.products'] },
    { href: '/categories', label: 'التصنيفات', perm: ['menu.categories'] },
    { href: '/modifiers', label: 'الإضافات', perm: ['menu.modifiers'] },
    { href: '/scale-labels', label: 'ملصقات الموازين', perm: ['menu.products'], feature: 'retail' },
    { href: '/menu-qr', label: 'المنيو الإلكتروني (QR)', perm: ['menu.products', 'org.branches'], feature: 'qrmenu' },
    { href: '/promotions', label: 'العروض', perm: ['promotions.manage'] },
    { href: '/channels', label: 'الأسعار وقنوات التوصيل', perm: ['menu.channels'], feature: 'channels' },
    { href: '/inventory/recipes', label: 'وصفات المنيو', perm: ['recipes.manage'], feature: 'inventory' },
  ] },
  { key: 'purchasing', label: 'المشتريات', icon: 'cart', items: [
    { href: '/inventory/purchases', label: 'الفواتير والمرتجعات', perm: ['inventory.purchases', 'inventory.post'], feature: 'purchasing' },
    { href: '/supply/purchase-orders', label: 'أوامر الشراء للفروع', perm: ['inventory.purchases', 'supply.receive', 'supply.request'], feature: 'purchasing' },
    { href: '/inventory/suppliers', label: 'الموردون والسداد', perm: ['inventory.suppliers', 'inventory.payments'], feature: 'purchasing' },
  ] },
  { key: 'inventory', label: 'المخزون والتصنيع', icon: 'box', items: [
    { href: '/inventory', label: 'الأصناف والأرصدة', perm: ['inventory.items'], feature: 'inventory' },
    { href: '/inventory/production', label: 'التصنيع', perm: ['inventory.production'], feature: 'production' },
    { href: '/inventory/stock', label: 'الجرد والتحويل والهالك', perm: ['inventory.stock', 'inventory.post'], feature: 'inventory' },
    { href: '/inventory/reports', label: 'التقارير والقيود', perm: ['inventory.reports'], feature: 'inventory' },
  ] },
  { key: 'supply', label: 'التوريد للفروع', icon: 'moves', items: [
    { href: '/supply', label: 'طلبات التوريد', perm: ['supply.request', 'supply.review', 'supply.approve', 'supply.issue', 'supply.receive'], feature: 'inventory' },
    { href: '/supply/petty', label: 'المشتريات النقدية من الفروع', perm: ['inventory.purchases', 'supply.approve', 'supply.receive'], feature: 'inventory' },
    { href: '/supply/expiry', label: 'الصلاحية والدفعات', perm: ['supply.issue', 'supply.receive', 'supply.request', 'supply.settings'], feature: 'inventory' },
  ] },
  { key: 'fleet', label: 'التوزيع والأسطول', icon: 'channels', items: [
    { href: '/supply/trips', label: 'رحلات التوزيع', perm: ['supply.issue', 'fleet.manage'], feature: 'inventory' },
    { href: '/supply/fleet', label: 'المركبات والسائقون', perm: ['fleet.manage', 'supply.settings'], feature: 'inventory' },
  ] },
  { key: 'franchise', label: 'الامتياز', icon: 'store', items: [
    { href: '/franchise-fees', label: 'مستحقات الامتياز', perm: ['franchise.fees'] },
    { href: '/supply/compliance', label: 'التزام الامتياز بالتوريد', perm: ['franchise.fees', 'supply.settings'], feature: 'inventory' },
  ] },
  { key: 'closing', label: 'الإقفال والفوترة', icon: 'lock', items: [
    { href: '/days', label: 'نهاية اليوم', perm: ['reports.view', 'periods.close'] },
    { href: '/periods', label: 'إقفال الأشهر والمزامنة', perm: ['periods.close'] },
    { href: '/zatca', label: 'الفوترة الإلكترونية', perm: ['zatca.view', 'zatca.manage'], feature: 'zatca' },
  ] },
  { key: 'admin', label: 'الإعدادات', icon: 'settings', items: [
    { href: '/settings', label: 'بيانات المنشأة', perm: ['org.settings'] },
    { href: '/branches', label: 'الفروع والأجهزة', perm: ['org.branches'] },
    { href: '/users', label: 'الموظفون والصلاحيات', perm: ['org.users'] },
    { href: '/customers', label: 'العملاء والولاء', perm: ['customers.manage'] },
    { href: '/payment-methods', label: 'طرق الدفع', perm: ['org.settings'] },
    // الأسباب: شاشة واحدة بتبويبين (الإلغاء والمرتجع، النقص والرفض)
    { href: '/order-reasons', label: 'الأسباب', perm: ['org.settings'], match: ['/reasons'] },
    { href: '/reasons', label: 'الأسباب', perm: ['supply.settings', 'org.settings'], feature: 'inventory', unless: ['org.settings'] },
    { href: '/supply/settings', label: 'إعدادات التوريد', perm: ['supply.settings'], feature: 'inventory' },
    { href: '/audit', label: 'سجل التدقيق', perm: ['audit.view'] },
    { href: '/import', label: 'استيراد البيانات', perm: ['import.data'], feature: 'import' },
  ] },
];
/** صفحات متاحة لكل مستخدم ولا تظهر في الأقسام: حسابي، الدليل، الدعم */
export const PERSONAL_ITEMS: NavItem[] = [
  { href: '/account', label: 'حسابي', perm: [] },
  { href: '/guide', label: 'دليل الاستخدام', perm: [] },
  { href: '/support', label: 'الدعم الفني', perm: [] },
];
export const ALL_ITEMS = [...NAV_GROUPS.flatMap((g) => g.items), ...PERSONAL_ITEMS];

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
  /** بعد تعديل الحساب: تحديث الجلسة المحفوظة (ورمز جديد عند تغيير كلمة المرور) */
  updateSession: (s: Session, token?: string) => void;
}
const FrameContext = createContext<Frame>({ session: null, groups: [], openMenu: () => undefined, updateSession: () => undefined });
export const useFrame = () => useContext(FrameContext);

/**
 * الإطار الثابت للتطبيق: يُبنى مرة واحدة ويبقى أثناء التنقل بين الصفحات،
 * فلا تُعاد القائمة ولا يُعاد جلب الجلسة، وتبقى الأقسام المفتوحة كما هي.
 */
export default function AppFrame({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  // الصفحة الرئيسية لزائر غير مسجّل = الصفحة التعريفية (ومنها الدخول والنسخة التجريبية)
  const [authed, setAuthed] = useState<boolean | null>(null);
  useEffect(() => { setAuthed(!!getToken()); }, [path]);
  const landing = path === '/' && authed === false;
  const bare = landing || path === '/login' || path === '/support-session' || path.startsWith('/platform') || path.startsWith('/demo') || path === '/m' || path === '/j' || path === '/driver'
    || path === '/forgot-password' || path === '/reset-password' || path === '/terms' || path === '/privacy';
  // الصفحات العامة (التعريفية، الدخول، التجربة، إدارة المنصة) لا تحمل شعار أي شركة: أيقونة المتصفح لشعار الشركة داخل حسابها فقط
  useEffect(() => {
    if (!bare) return;
    setFavicon(ZIMAM_FAVICON);
    // صفحات المنصة تضبط عنوانها بنفسها (دخول إدارة المنصة / إدارة المنصة)
    if (!path.startsWith('/platform') && path !== '/terms' && path !== '/privacy') document.title = 'زمام';
  }, [bare, path]);
  // آخر شاشة فتحها المستخدم قبل صفحة الدعم (تُرسل مع التذكرة ليعرف الفريق من أين جاء)
  useEffect(() => {
    if (path === '/support' || bare) return;
    try { sessionStorage.setItem('pos_last_page', path); } catch { /* التخزين غير متاح */ }
  }, [path, bare]);
  const [session, setSession] = useState<Session | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [rail, setRail] = useState(false);
  const [theme, setTheme] = useState<Theme>('light');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [pending, setPending] = useState<string | null>(null);
  const [supportWaiting, setSupportWaiting] = useState(0);
  const [demo, setDemo] = useState<{ seedState?: string; trialEndsAt?: string | null } | null>(null);
  const [granted, setGranted] = useState<{ id: string; mode: string; expiresAt: string; lastUsedAt: string | null; lastUsedBy: string | null } | null>(null);

  // الجلسة: مرة عند التحميل، ومرة عند العودة من صفحة الدخول
  useEffect(() => {
    if (bare) return;
    if (!getToken()) {
      if (path !== '/') router.replace('/login');
      return;
    }
    setSession(getSession());
    setRail(store.get('pos.rail') === '1');
    setTheme((store.get('pos.theme') as Theme) || 'light');
    api<Session>('/auth/me')
      .then((fresh) => { saveSession(getToken()!, fresh); setSession(fresh); })
      .catch(() => undefined);
  }, [bare, router]);

  // كلمة مرور مؤقتة: «حسابي» فقط حتى تُغيَّر (والخادم يمنع غيرها أيضًا)
  useEffect(() => {
    const tfaSetup = session?.user.twoFactor?.required && !session.user.twoFactor.enabled && !session.support;
    if (!bare && (session?.user.mustChangePassword || tfaSetup) && path !== '/account') router.replace('/account');
  }, [bare, session, path, router]);

  // أخطاء المتصفح تُرسل للوحة المنصة لتُكتشف قبل أن يبلغ عنها العميل
  useEffect(() => {
    const app = path.startsWith('/platform') ? 'platform' : 'dashboard';
    const token = () => (app === 'platform' ? (() => { try { return localStorage.getItem('pos_platform_token'); } catch { return null; } })() : getToken());
    const onError = (e: ErrorEvent) => {
      if (!e.message || /ResizeObserver loop/.test(e.message)) return;
      reportClientError({ message: e.message, stack: e.error?.stack, source: `${e.filename}:${e.lineno}`, app, token: token() });
    };
    const onRejection = (e: PromiseRejectionEvent) => {
      const r = e.reason as { message?: string; stack?: string; status?: number } | undefined;
      // أخطاء الطلبات المعروفة (صلاحية، تحقق) تظهر للمستخدم أصلًا — نسجّل غير المتوقع فقط
      if (r && typeof r.status === 'number' && r.status > 0 && r.status < 500) return;
      reportClientError({ message: r?.message ?? String(e.reason), stack: r?.stack, app, token: token() });
    };
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => { window.removeEventListener('error', onError); window.removeEventListener('unhandledrejection', onRejection); };
  }, [path]);

  // ردود الدعم التي تنتظر المستخدم (شارة في القائمة)
  useEffect(() => {
    if (bare || !session) return;
    const load = () => api<{ waiting: number }>('/support/badge').then((r) => setSupportWaiting(r.waiting)).catch(() => undefined);
    load();
    const t = setInterval(load, 120_000);
    return () => clearInterval(t);
  }, [bare, session, path]);

  // النسخة التجريبية: شريط بالمدة المتبقية، ومتابعة تجهيز البيانات بعد التسجيل
  useEffect(() => {
    if (bare || !session?.company.isDemo) { setDemo(null); return; }
    let timer: ReturnType<typeof setTimeout>;
    let first = true;
    const check = () => api<{ isDemo: boolean; seedState?: string; trialEndsAt?: string }>('/demo/status').then((r) => {
      if (!r.isDemo) { setDemo(null); return; }
      setDemo((prev) => {
        // اكتمل التجهيز أثناء فتح الصفحة: نعيد تحميلها لتظهر البيانات
        if (!first && prev?.seedState === 'PENDING' && r.seedState === 'READY') window.location.reload();
        return r;
      });
      first = false;
      if (r.seedState === 'PENDING') timer = setTimeout(check, 5000);
    }).catch(() => undefined);
    check();
    return () => clearTimeout(timer);
  }, [bare, session?.company.isDemo]);

  // إذن دخول الدعم الساري: تنبيه دائم لمن يملك إدارة الموظفين حتى لا يُنسى إذن مفتوح
  useEffect(() => {
    if (bare || !session || session.support || !canAny(session, ['org.users'])) { setGranted(null); return; }
    const load = () => api<{ active: typeof granted }>('/admin/support-access/status').then((r) => setGranted(r.active)).catch(() => undefined);
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [bare, session, path]);

  // انتهى التنقل
  useEffect(() => { setPending(null); setMenuOpen(false); }, [path]);

  const groups = useMemo(() => (session ? NAV_GROUPS
    .map((g) => ({ ...g, items: g.items.filter((i) => canAny(session, i.perm) && hasFeature(session, i.feature) && !(i.unless && canAny(session, i.unless))) }))
    .filter((g) => g.items.length) : []), [session]);

  // الصفحة الرئيسية للوحة القيادة: من لا يملك التقارير (مثل مدير المشتريات) يُفتح على أول شاشة مسموحة له
  useEffect(() => {
    if (bare || path !== '/' || !session || session.user.mustChangePassword || canAny(session, ['reports.view'])) return;
    if (session.user.twoFactor?.required && !session.user.twoFactor.enabled) return;
    const first = groups[0]?.items[0];
    if (first && first.href !== '/') router.replace(first.href);
  }, [bare, path, session, groups, router]);

  const openMenu = useCallback(() => setMenuOpen(true), []);
  const updateSession = useCallback((s: Session, token?: string) => { saveSession(token ?? getToken()!, s); setSession(s); }, []);
  const ctx = useMemo(() => ({ session, groups, openMenu, updateSession }), [session, groups, openMenu, updateSession]);

  if (landing) return <Landing />;
  if (bare) return <>{children}</>;
  if (path === '/' && authed === null) return null;

  const target = pending ?? path;
  const activeGroup = groups.find((g) => g.items.some((i) => itemMatches(i, target)));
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
                        <Link key={i.href} href={i.href} className={itemMatches(i, target) ? 'active' : ''}
                          aria-current={path === i.href ? 'page' : undefined} onClick={() => go(i.href)}>{i.label}</Link>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </nav>
          <div className="sidebar-help">
            <Link href="/guide" className={path === '/guide' ? 'active' : ''} onClick={() => go('/guide')} title="دليل الاستخدام">
              <Icon name="help" size={16} /> <span className="nav-label">دليل الاستخدام</span>
            </Link>
            <Link href="/support" className={path.startsWith('/support') ? 'active' : ''} onClick={() => go('/support')} title="الدعم الفني">
              <Icon name="support" size={16} /> <span className="nav-label">الدعم الفني</span>
              {supportWaiting > 0 && <span className="nav-badge" aria-label={`${supportWaiting} رد بانتظارك`}>{supportWaiting}</span>}
            </Link>
          </div>
          <div className="sidebar-foot">
            <Link href="/account" className="who-link" onClick={() => go('/account')} title="حسابي" aria-current={path === '/account' ? 'page' : undefined}>
              <span className="avatar" aria-hidden>{session?.user.name.trim().charAt(0) ?? ''}</span>
              <div className="who">
                <div className="small">{session?.user.name}</div>
                <div className="small faint">{session?.user.role}</div>
                {session?.user.scope && session.user.scope.type !== 'ALL' && (
                  <div className="small faint" title="البيانات المعروضة محصورة في هذا النطاق">نطاق: {session.user.scope.label}</div>
                )}
              </div>
            </Link>
            <button className="btn ghost small icon" onClick={cycleTheme} title={`المظهر: ${themeLabel}`} aria-label={`المظهر: ${themeLabel}`}>
              <Icon name={theme === 'light' ? 'sun' : theme === 'dark' ? 'moon' : 'auto'} />
            </button>
            <button className="btn ghost small icon" onClick={logout} title="تسجيل الخروج" aria-label="تسجيل الخروج"><Icon name="logout" /></button>
          </div>
        </aside>
        <main className={`content ${pending ? 'is-pending' : ''}`}>
          {session?.support && <SupportBar s={session.support} company={session.company.name} />}
          {granted && (
            <div className="support-bar granted" role="note">
              <span>
                <strong>فريق الدعم الفني لديه إذن دخول</strong> ({modeLabel(granted.mode)}) حتى {new Date(granted.expiresAt).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'short', timeStyle: 'short' })}
                {granted.lastUsedAt ? ` · آخر دخول: ${granted.lastUsedBy ?? ''}` : ' · لم يدخل بعد'}
              </span>
              <Link href="/support" className="btn small">إدارة الإذن</Link>
            </div>
          )}
          {demo && <DemoBar seedState={demo.seedState} trialEndsAt={demo.trialEndsAt} />}
          <TableSort />
          {children}
        </main>
      </div>
    </FrameContext.Provider>
  );
}

/** جلسة الدعم الفني: شريط ثابت بالمنشأة ونوع الإذن ووقت الانتهاء، وزر إنهاء */
function SupportBar({ s, company }: { s: NonNullable<Session['support']>; company: string }) {
  const end = () => logout();
  return (
    <div className="support-bar" role="status">
      <span>
        <strong>وضع الدعم الفني</strong> · أنت داخل حساب «{company}» باسم {s.adminName} · {modeLabel(s.mode)}
        {' '}· تنتهي الجلسة {new Date(s.expiresAt).toLocaleTimeString('ar-SA-u-nu-latn', { timeStyle: 'short' })} · كل ما تفعله يُسجَّل للمنشأة
      </span>
      <button className="btn small" onClick={end}>إنهاء جلسة الدعم</button>
    </div>
  );
}

/** شريط النسخة التجريبية أعلى الصفحات */
function DemoBar({ seedState, trialEndsAt }: { seedState?: string; trialEndsAt?: string | null }) {
  const days = trialEndsAt ? Math.max(0, Math.ceil((Date.parse(trialEndsAt) - Date.now()) / 86400_000)) : null;
  if (seedState === 'PENDING') {
    return (
      <div className="demo-bar preparing" role="status">
        <span className="spinner" aria-hidden /> نجهّز لك بيانات مقهى تجريبي: منيو ومخزون ومشتريات ومبيعات 3 أسابيع. يستغرق بضع دقائق، وتظهر تلقائيًا دون تحديث الصفحة. تستطيع التجول في النظام خلالها.
      </div>
    );
  }
  return (
    <div className="demo-bar" role="note">
      <span><strong>نسخة تجريبية</strong>{days != null ? ` · متبقٍ ${arDays(days)}` : ''}{seedState === 'FAILED' ? ' · تعذّر تجهيز البيانات التجريبية، فريقنا سيتواصل معك' : ' · البيانات المعروضة لمقهى تجريبي'}</span>
      <Link href="/support" className="btn small">تحدث معنا للاشتراك</Link>
    </div>
  );
}
