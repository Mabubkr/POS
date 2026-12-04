'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { canAny, getSession, hasFeature, imageSrc, Session } from '../lib/api';
import { ALL_ITEMS, itemMatches, useFrame } from './AppFrame';
import Icon from './Icon';
import { collectTables, exportExcel, exportPdf } from '../lib/exportTables';
import { guideFor } from '../lib/guide';

/** أيقونة تبويب المتصفح = شعار المنشأة */
export function applyBranding(s: Session | null, pageTitle?: string) {
  if (typeof document === 'undefined' || !s) return;
  const src = imageSrc(s.company.logoUrl);
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (src) {
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    link.href = src;
  } else if (link) {
    link.remove();
  }
  document.title = pageTitle ? `${pageTitle} — ${s.company.name}` : s.company.name;
}

/** رأس الصفحة ومحتواها. القائمة الجانبية في AppFrame وتبقى ثابتة بين الصفحات */
export default function Shell({ title, actions, children, exportInfo, noExport }: {
  title: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  /** سطر يظهر في الملف المصدَّر، مثل الفترة والفرع */
  exportInfo?: string;
  noExport?: boolean;
}) {
  const path = usePathname();
  const { session, groups, openMenu } = useFrame();
  const bodyRef = useRef<HTMLDivElement>(null);
  const [hasTables, setHasTables] = useState(false);

  useEffect(() => applyBranding(session, title), [session, title]);
  // على الشاشات الضيقة: التبويب الحالي يظهر في الشريط ولو كان في آخره
  useEffect(() => {
    document.querySelector('.subnav a.on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [path, session]);
  // زر التصدير يظهر فقط حين تحتوي الشاشة جداول
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const check = () => setHasTables(!!el.querySelector('table'));
    check();
    const mo = new MutationObserver(check);
    mo.observe(el, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [session]);
  if (!session) return null;

  const current = ALL_ITEMS.find((n) => n.href === path);
  const inPlan = !current || hasFeature(session, current.feature);
  const allowed = inPlan && (!current || canAny(session, current.perm));
  const activeGroup = groups.find((g) => g.items.some((i) => itemMatches(i, path)));
  const firstAllowed = groups[0]?.items[0];

  return (
    <>
      <header className="page-head">
        <button className="btn ghost menu-btn icon" onClick={openMenu} aria-label="القائمة"><Icon name="menu" /></button>
        <div className="title-block">
          {activeGroup && activeGroup.items.length > 1 && <div className="crumb">{activeGroup.label}</div>}
          <h1>{title}</h1>
        </div>
        <div className="actions">
          {actions}
          {guideFor(path) && (
            <Link className="btn ghost icon help-btn" href={`/guide#${guideFor(path)!.id}`} title="شرح هذه الشاشة" aria-label="شرح هذه الشاشة">
              <Icon name="help" />
            </Link>
          )}
          {allowed && !noExport && hasTables && <ExportMenu getRoot={() => bodyRef.current} title={title} info={exportInfo} session={session} />}
        </div>
      </header>
      {activeGroup && activeGroup.items.length > 1 && (
        <nav className="subnav" aria-label={activeGroup.label}>
          {activeGroup.items.map((i) => (
            <Link key={i.href} href={i.href} className={itemMatches(i, path) ? 'on' : ''} aria-current={itemMatches(i, path) ? 'page' : undefined}>{i.label}</Link>
          ))}
        </nav>
      )}
      <div ref={bodyRef} className="page-body">
        {allowed ? children : (
          <div className="card narrow-card">
            {inPlan ? (
              <>
                <h2>لا تملك صلاحية هذه الصفحة</h2>
                <p className="muted">اطلب من مدير النظام إضافة الصلاحية لدورك من شاشة الموظفين والصلاحيات.</p>
              </>
            ) : (
              <>
                <h2>هذه الشاشة غير مشمولة في باقتك</h2>
                <p className="muted">للترقية تواصل معنا من <Link href="/support">الدعم الفني</Link>، وتظهر الشاشة فور تفعيلها.</p>
              </>
            )}
            {firstAllowed && <Link className="btn" href={firstAllowed.href}>الانتقال إلى {firstAllowed.label}</Link>}
          </div>
        )}
      </div>
    </>
  );
}

/** قائمة التصدير: تقرأ الجداول الظاهرة داخل الجذر */
export function ExportMenu({ getRoot, title, info, session }: {
  getRoot: () => HTMLElement | null; title: string; info?: string; session?: Session | null;
}) {
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const run = (kind: 'xlsx' | 'pdf') => {
    setOpen(false);
    const root = getRoot();
    const tables = root ? collectTables(root, title) : [];
    if (!tables.length) {
      setMsg('لا توجد جداول في هذه الشاشة للتصدير');
      setTimeout(() => setMsg(null), 2500);
      return;
    }
    const s = session ?? getSession();
    const meta = { company: s?.company.name, logo: imageSrc(s?.company.logoUrl), info, user: s?.user.name };
    if (kind === 'xlsx') {
      setMsg('جارٍ تجهيز ملف Excel…');
      exportExcel(tables, title, meta)
        .then(() => setMsg(null))
        .catch((e) => { setMsg(`تعذّر التصدير: ${(e as Error).message}`); setTimeout(() => setMsg(null), 4000); });
    } else exportPdf(tables, title, meta);
  };

  return (
    <div className="menu-wrap" ref={ref}>
      <button className="btn" onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}>
        <Icon name="download" size={16} /> تصدير
      </button>
      {open && (
        <div className="menu" role="menu">
          <button role="menuitem" onClick={() => run('xlsx')}><span className="menu-ic xl">XLS</span> Excel</button>
          <button role="menuitem" onClick={() => run('pdf')}><span className="menu-ic pdf">PDF</span> PDF / طباعة</button>
        </div>
      )}
      {msg && <div className="toast">{msg}</div>}
    </div>
  );
}

/** نافذة منبثقة: الرأس والتذييل ثابتان والمحتوى يتمرر */
export function Modal({ title, onClose, children, footer, size, exportName }: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** wide للنماذج التي تحتوي جداول أسطر (فواتير، مستندات) */
  size?: 'md' | 'wide';
  /** عند تمريره يظهر زر تصدير لجداول النافذة */
  exportName?: string;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    document.body.classList.add('no-scroll');
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.classList.remove('no-scroll');
    };
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${size === 'wide' ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <div className="row-actions">
            {exportName && <ExportMenu getRoot={() => bodyRef.current} title={exportName} />}
            <button className="btn ghost small icon" onClick={onClose} aria-label="إغلاق">✕</button>
          </div>
        </div>
        <div className="modal-body" ref={bodyRef}>{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function ErrorBox({ error }: { error: string | null }) {
  return error ? <div className="error-box">{error}</div> : null;
}
