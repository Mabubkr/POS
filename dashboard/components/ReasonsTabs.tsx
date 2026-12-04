'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { canAny, getSession, hasFeature } from '../lib/api';

/** شاشة «الأسباب» بتبويبين: كل تبويب يظهر لمن يملك صلاحيته */
export default function ReasonsTabs() {
  const path = usePathname();
  const s = getSession();
  if (!s) return null;
  const tabs = [
    { href: '/order-reasons', label: 'الإلغاء والمرتجع (الكاشير)', show: canAny(s, ['org.settings']) },
    { href: '/reasons', label: 'النقص والرفض (الاستلام)', show: canAny(s, ['supply.settings', 'org.settings']) && hasFeature(s, 'inventory') },
  ].filter((t) => t.show);
  if (tabs.length < 2) return null;
  return (
    <div className="tabs underline" role="tablist" aria-label="نوع الأسباب">
      {tabs.map((t) => (
        <Link key={t.href} href={t.href} role="tab" aria-selected={path === t.href} className={`tab ${path === t.href ? 'on' : ''}`} style={{ textDecoration: 'none' }}>{t.label}</Link>
      ))}
    </div>
  );
}
