'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { FormEvent, Suspense, useCallback, useEffect, useState } from 'react';
import Icon from '../../components/Icon';
import { ErrorBox, Modal } from '../../components/Shell';
import { PMe, canDo, needsSetup, needsTfa, papi, platformLogout, platformToken, ppost, pput, setPlatformToken } from '../../lib/platform';
import { TwoFactorSetup } from '../../components/TwoFactor';
import Overview from '../../components/platform/Overview';
import Companies from '../../components/platform/Companies';
import Demo from '../../components/platform/Demo';
import Contact from '../../components/platform/Contact';
import Support from '../../components/platform/Support';
import Plans from '../../components/platform/Plans';
import Team from '../../components/platform/Team';
import Resources from '../../components/platform/Resources';
import System from '../../components/platform/System';

/** أقسام لوحة المنصة (شريط جانبي) ومن يراها حسب دوره */
const TABS: { key: string; label: string; icon: string; ability?: string; ownerOnly?: boolean }[] = [
  { key: 'overview', label: 'نظرة عامة', icon: 'pulse' },
  { key: 'companies', label: 'الشركات', icon: 'store' },
  { key: 'plans', label: 'الباقات', icon: 'tag' },
  { key: 'demo', label: 'طلبات الديمو', icon: 'spark', ability: 'demo' },
  { key: 'contact', label: 'رسائل التواصل', icon: 'mail', ability: 'contact' },
  { key: 'support', label: 'الدعم الفني', icon: 'support', ability: 'support' },
  { key: 'resources', label: 'موارد الخادم', icon: 'gauge' },
  { key: 'system', label: 'النظام', icon: 'shield' },
  { key: 'team', label: 'فريق المنصة', icon: 'team', ability: 'team.manage' },
];
const GROUPS: [string, string[]][] = [
  ['المنصة', ['overview', 'companies', 'plans']],
  ['التواصل والدعم', ['demo', 'contact', 'support']],
  ['الخادم', ['resources', 'system']],
  ['الإدارة', ['team']],
];

function Console() {
  const router = useRouter();
  const params = useSearchParams();
  const [me, setMe] = useState<PMe | null>(null);
  const [badges, setBadges] = useState<{ support: number; demo: number; contact: number }>({ support: 0, demo: 0, contact: 0 });
  const [pw, setPw] = useState<{ current: string; next: string; error?: string; done?: boolean } | null>(null);
  // روابط قديمة: قسم الأخطاء صار داخل «النظام»
  const rawTab = params.get('tab') ?? 'overview';
  const tab = rawTab === 'errors' ? 'system' : rawTab;
  const go = (k: string) => router.replace(`/platform?tab=${k}`, { scroll: false });

  // العنوان يُعاد ضبطه عند كل تبديل تبويب (التنقل من جهة العميل يعيد عنوان الصفحة الافتراضي)
  useEffect(() => { document.title = 'إدارة المنصة'; }, [tab]);
  useEffect(() => {
    if (!platformToken()) { router.replace('/login'); return; }
    papi<PMe>('/me').then(setMe).catch(() => undefined);
  }, [router]);

  // الشارات: تذاكر تنتظر الرد، وطلبات ديمو جديدة
  const loadBadges = useCallback(async () => {
    if (!me || needsSetup(me)) return;
    const [s, d, c] = await Promise.all([
      canDo(me, 'support') ? papi<{ needsUs: number }>('/support/badge').catch(() => ({ needsUs: 0 })) : { needsUs: 0 },
      canDo(me, 'demo') ? papi<{ requests: { status: string }[] }>('/demo').then((r) => ({ n: r.requests.filter((x) => x.status === 'NEW').length })).catch(() => ({ n: 0 })) : { n: 0 },
      canDo(me, 'contact') ? papi<{ counts: Record<string, number> }>('/contact').then((r) => ({ n: r.counts.NEW ?? 0 })).catch(() => ({ n: 0 })) : { n: 0 },
    ]);
    setBadges({ support: s.needsUs, demo: d.n, contact: c.n });
  }, [me]);
  useEffect(() => {
    loadBadges();
    const t = setInterval(loadBadges, 60_000);
    return () => clearInterval(t);
  }, [loadBadges]);

  const tabs = me && needsSetup(me) ? [] : TABS.filter((t) => !t.ability || canDo(me, t.ability));
  const current = tabs.find((t) => t.key === tab) ? tab : 'overview';

  const changePassword = async () => {
    if (!pw) return;
    try {
      const r = await pput<{ token: string }>('/me/password', { current: pw.current, next: pw.next });
      setPlatformToken(r.token);
      setPw({ current: '', next: '', done: true });
    } catch (e) {
      setPw({ ...pw, error: (e as Error).message });
    }
  };

  return (
    <div className="platform ps-shell">
      <aside className="ps-side">
        <div className="platform-brand">
          <span className="brand-logo mark" aria-hidden>⌂</span>
          <div><strong>إدارة المنصة</strong><div className="small faint">الشركات والاشتراكات والدعم</div></div>
        </div>
        <nav className="ps-nav" aria-label="أقسام المنصة">
          {GROUPS.map(([title, keys]) => {
            const items = tabs.filter((t) => keys.includes(t.key));
            if (!items.length) return null;
            return (
              <div key={title} className="ps-group">
                <div className="ps-group-title">{title}</div>
                {items.map((t) => {
                  const n = t.key === 'support' ? badges.support : t.key === 'demo' ? badges.demo : t.key === 'contact' ? badges.contact : 0;
                  return (
                    <button key={t.key} className={current === t.key ? 'on' : ''} aria-current={current === t.key ? 'page' : undefined} onClick={() => go(t.key)}>
                      <Icon name={t.icon} size={17} /> <span>{t.label}</span>
                      {n > 0 && <span className="tab-badge">{n}</span>}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>
        <div className="ps-user">
          {me && <div className="small muted">{me.name} · {me.roleLabel}</div>}
          <div className="ps-user-actions">
            <button className="btn ghost small" onClick={() => setPw({ current: '', next: '' })}>كلمة المرور</button>
            <button className="btn ghost small icon" title="تسجيل الخروج" aria-label="تسجيل الخروج" onClick={platformLogout}><Icon name="logout" /></button>
          </div>
        </div>
      </aside>
      <main className="platform-body">
        {me && !needsSetup(me) && !me.mustChangePassword && !needsTfa(me) && <h1 className="ps-title">{tabs.find((t) => t.key === current)?.label}</h1>}
        {me?.mustChangePassword ? (
          <section className="card narrow-card">
            <h2>غيّر كلمة المرور المؤقتة</h2>
            <p className="muted" style={{ marginTop: 0 }}>
              كلمة المرور الحالية وضعها غيرك (عند تشغيل الخادم أول مرة أو من مالك المنصة). اختر كلمة خاصة بك، ثم تفعّل التحقق الثنائي.
            </p>
            <TempPassword onDone={(token, admin) => { setPlatformToken(token); setMe(admin); }} />
          </section>
        ) : me && needsTfa(me) ? (
          <section className="card narrow-card">
            <h2>فعّل التحقق الثنائي للمتابعة</h2>
            <p className="muted" style={{ marginTop: 0 }}>
              حساب المنصة يصل لكل الشركات المشتركة، لذلك يُشترط رمز من تطبيق على جوالك بعد كلمة المرور لكل أعضاء الفريق.
            </p>
            <TwoFactorSetup post={ppost} base="/me/2fa" account={me.email}
              onEnabled={(token) => { setPlatformToken(token); papi<PMe>('/me').then(setMe).catch(() => undefined); }} />
          </section>
        ) : !me ? <div className="empty">جارٍ التحميل…</div> : (
          <>
            {current === 'overview' && <Overview me={me} go={go} />}
            {current === 'companies' && <Companies me={me} />}
            {current === 'demo' && <Demo me={me} onChange={loadBadges} />}
            {current === 'contact' && <Contact me={me} onChange={loadBadges} />}
            {current === 'support' && <Support me={me} onChange={loadBadges} />}
            {current === 'resources' && <Resources />}
            {current === 'system' && <System me={me} />}
            {current === 'plans' && <Plans me={me} />}
            {current === 'team' && <Team me={me} />}
          </>
        )}
      </main>

      {pw && (
        <Modal title="تغيير كلمة مرور حسابك في المنصة" onClose={() => setPw(null)}
          footer={pw.done
            ? <button className="btn primary" onClick={() => setPw(null)}>تم</button>
            : <><ErrorBox error={pw.error ?? null} /><button className="btn" onClick={() => setPw(null)}>إلغاء</button>
              <button className="btn primary" disabled={!pw.current || pw.next.length < 10} onClick={changePassword}>تغيير</button></>}>
          {pw.done ? <p>تم تغيير كلمة المرور. خرجت جلساتك على الأجهزة الأخرى.</p> : (
            <div className="fields">
              <label>كلمة المرور الحالية<input type="password" dir="ltr" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></label>
              <label>الجديدة (10 أحرف على الأقل)<input type="password" dir="ltr" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></label>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}

export default function PlatformPage() {
  return <Suspense fallback={null}><Console /></Suspense>;
}

/** تغيير كلمة المرور المؤقتة قبل أي شاشة في المنصة */
function TempPassword({ onDone }: { onDone: (token: string, admin: PMe) => void }) {
  const [f, setF] = useState({ current: '', next: '', confirm: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mismatch = !!f.confirm && f.next !== f.confirm;
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await pput<{ token: string; admin: PMe }>('/me/password', { current: f.current, next: f.next });
      onDone(r.token, r.admin);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="fields" onSubmit={save}>
      <label>كلمة المرور المؤقتة<input type="password" dir="ltr" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></label>
      <label>كلمة المرور الجديدة (10 أحرف على الأقل)<input type="password" dir="ltr" autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></label>
      <label>تأكيدها<input type="password" dir="ltr" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></label>
      {mismatch && <p className="warn-text small" style={{ margin: 0 }}>التأكيد لا يطابق الكلمة الجديدة</p>}
      <ErrorBox error={error} />
      <div><button className="btn primary" disabled={busy || !f.current || f.next.length < 10 || f.next !== f.confirm}>{busy ? 'جارٍ الحفظ…' : 'حفظ والمتابعة'}</button></div>
    </form>
  );
}
