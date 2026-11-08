'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, Branch, canAny, getSession } from '../lib/api';

interface Step { key: string; title: string; hint: string; href: string; done: boolean }

const KEY = 'pos.setupGuide.hidden';

/**
 * دليل البدء لمنشأة جديدة: يظهر لمن يدير المنشأة حتى تكتمل الخطوات الأساسية،
 * ويختفي تلقائيًا بعد اكتمالها (أو يُخفى يدويًا).
 */
export default function SetupGuide() {
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [hidden, setHidden] = useState(true);

  useEffect(() => {
    const s = getSession();
    if (!s || !canAny(s, ['org.settings'])) return;
    try { setHidden(localStorage.getItem(KEY) === '1'); } catch { setHidden(false); }
    const safe = <T,>(p: Promise<T>, d: T) => p.catch(() => d);
    Promise.all([
      safe(api<{ vatNumber: string | null; crNumber: string | null }>('/admin/company'), null),
      safe(api<Branch[]>('/admin/branches'), []),
      safe(api<unknown[]>('/admin/menu/products'), []),
      safe(api<{ hasPin: boolean; isActive: boolean }[]>('/admin/users'), []),
    ]).then(([company, branches, products, users]) => {
      const branchReady = branches.some((b) => b.city && b.district && b.street && b.buildingNumber && b.postalCode);
      const devices = branches.flatMap((b) => b.devices);
      setSteps([
        { key: 'company', title: 'بيانات المنشأة', hint: 'الاسم والرقم الضريبي والسجل التجاري والشعار — تظهر في الفاتورة', href: '/settings', done: !!company?.vatNumber && !!company?.crNumber },
        { key: 'branch', title: 'عنوان الفرع', hint: 'المدينة والحي والشارع ورقم المبنى والرمز البريدي — مطلوبة للفوترة الإلكترونية', href: '/branches', done: branchReady },
        { key: 'menu', title: 'المنيو', hint: 'أضف المنتجات يدويًا أو استوردها من Excel', href: '/products', done: products.length > 0 },
        { key: 'staff', title: 'الكاشير', hint: 'موظف برمز PIN ليفتح الوردية ويبيع', href: '/users', done: users.some((u) => u.isActive && u.hasPin) },
        { key: 'device', title: 'ربط جهاز الكاشير', hint: 'أنشئ جهازًا للفرع وأدخل بياناته في تطبيق الكاشير', href: '/branches', done: devices.some((d) => d.lastSeenAt) },
      ]);
    });
  }, []);

  if (!steps || hidden) return null;
  const done = steps.filter((s) => s.done).length;
  if (done === steps.length) return null;
  const next = steps.find((s) => !s.done)!;

  return (
    <section className="setup card" aria-label="خطوات البدء">
      <div className="card-head">
        <div>
          <h2>جهّز منشأتك للبيع</h2>
          <div className="card-sub">{done} من {steps.length} خطوات مكتملة</div>
        </div>
        <button className="btn ghost small" onClick={() => { try { localStorage.setItem(KEY, '1'); } catch { /* تجاهل */ } setHidden(true); }}>إخفاء</button>
      </div>
      <div className="setup-bar" aria-hidden><span style={{ width: `${(done / steps.length) * 100}%` }} /></div>
      <ol className="setup-steps">
        {steps.map((s) => (
          <li key={s.key} className={s.done ? 'done' : s === next ? 'next' : ''}>
            <span className="dot" aria-hidden>{s.done ? '✓' : ''}</span>
            <div className="txt">
              <strong>{s.title}</strong>
              <span>{s.hint}</span>
            </div>
            {!s.done && <Link className={`btn small ${s === next ? 'primary' : ''}`} href={s.href}>{s === next ? 'ابدأ' : 'فتح'}</Link>}
          </li>
        ))}
      </ol>
    </section>
  );
}
