'use client';

import { useCallback, useEffect, useState } from 'react';
import { ErrorBox } from '../Shell';
import { PMe, papi } from '../../lib/platform';
import { Health, statusLabel, uptime } from './health';

const SOURCE: Record<string, string> = { SERVER: 'الخادم', DASHBOARD: 'لوحة التحكم', CASHIER: 'أجهزة الكاشير', PLATFORM: 'لوحة المنصة' };

export default function Overview({ me, go }: { me: PMe; go: (tab: string) => void }) {
  const [h, setH] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => papi<Health>('/health').then(setH).catch((e) => setError(e.message)), []);
  useEffect(() => {
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);

  if (!h) return <><ErrorBox error={error} />{!error && <div className="empty">جارٍ فحص النظام…</div>}</>;
  const errTotal = Object.values(h.errors).reduce((s, e) => s + e.open, 0);
  const label = statusLabel(h.status);

  return (
    <div className="p-overview">
      <ErrorBox error={error} />
      <section className={`status-banner s-${h.status}`}>
        <span className="dot" aria-hidden />
        <div>
          <strong>{label}</strong>
          <div className="small">آخر فحص الآن · يعمل منذ {uptime(h.server.uptimeS)}{h.server.commit ? ` · الإصدار ${h.server.commit}` : ''}</div>
        </div>
        <button className="btn small" onClick={() => go('system')}>تفاصيل النظام</button>
        <button className="btn small" onClick={load}>إعادة الفحص</button>
      </section>
      {h.warnings.length > 0 && (
        <ul className="warn-list">{h.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
      )}

      <section className="kpis mt">
        <button className="kpi as-link" onClick={() => go('companies')}>
          <div className="kpi-label">شركات نشطة</div>
          <div className="kpi-value">{h.companies.ACTIVE ?? 0}</div>
          {(h.companies.SUSPENDED ?? 0) > 0 && <div className="kpi-sub">{h.companies.SUSPENDED} موقوفة</div>}
        </button>
        <div className="kpi">
          <div className="kpi-label">أجهزة الكاشير</div>
          <div className="kpi-value">{h.devices.online}<small>/ {h.devices.total} متصل</small></div>
          {h.devices.silent > 0 && <div className="kpi-sub warn-text">{h.devices.silent} صامت أكثر من يوم</div>}
        </div>
        <div className="kpi">
          <div className="kpi-label">طلبات آخر 24 ساعة</div>
          <div className="kpi-value">{h.orders24.toLocaleString('en-US')}</div>
          {h.devices.pending > 0 && <div className="kpi-sub">{h.devices.pending} على الأجهزة لم تصل بعد</div>}
        </div>
        <div className={`kpi ${h.zatca.failed7 ? 'warn' : ''}`}>
          <div className="kpi-label">الفوترة الإلكترونية</div>
          <div className="kpi-value">{h.zatca.failed7}<small>مرفوضة/متعثرة (7 أيام)</small></div>
          <div className="kpi-sub">{h.zatca.pending} بانتظار الإرسال</div>
        </div>
        <button className={`kpi as-link ${errTotal ? 'warn' : ''}`} onClick={() => go('system')}>
          <div className="kpi-label">أخطاء مفتوحة (7 أيام)</div>
          <div className="kpi-value">{errTotal}</div>
          <div className="kpi-sub">{Object.entries(h.errors).map(([k, v]) => `${SOURCE[k] ?? k}: ${v.open}`).join(' · ') || 'لا شيء'}</div>
        </button>
      </section>
    </div>
  );
}
