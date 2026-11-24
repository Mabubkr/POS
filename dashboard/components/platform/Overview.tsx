'use client';

import { useCallback, useEffect, useState } from 'react';
import { ErrorBox } from '../Shell';
import Icon from '../Icon';
import { PMe, ago, canDo, fmtDate, papi, pdownload } from '../../lib/platform';
import { arDays } from '../../lib/arabic';

interface Health {
  status: 'ok' | 'warn' | 'down';
  warnings: string[];
  server: { uptimeS: number; node: string; env: string; memoryMb: number; heapMb: number; commit: string | null; host: string | null; migration: string | null };
  db: { ok: boolean; ms: number | null; sizeMb: number | null; version: string | null };
  backup: { last: { at: string; bytes: number; rows: number; by: string } | null; ageDays: number | null; managed: boolean };
  companies: Record<string, number>;
  devices: { total: number; online: number; silent: number; pending: number; oldest: string | null };
  orders24: number;
  zatca: { pending: number; failed7: number };
  errors: Record<string, { open: number; hits: number }>;
}

const uptime = (s: number) => (s < 3600 ? `${Math.round(s / 60)} دقيقة` : s < 86400 ? `${Math.round(s / 3600)} ساعة` : arDays(Math.round(s / 86400)));
const kb = (b: number) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} م.ب` : `${Math.round(b / 1024)} ك.ب`);
const SOURCE: Record<string, string> = { SERVER: 'الخادم', DASHBOARD: 'لوحة التحكم', CASHIER: 'أجهزة الكاشير', PLATFORM: 'لوحة المنصة' };

export default function Overview({ me, go }: { me: PMe; go: (tab: string) => void }) {
  const [h, setH] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(() => papi<Health>('/health').then(setH).catch((e) => setError(e.message)), []);
  useEffect(() => {
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);

  const backup = async () => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const r = await pdownload('/backup');
      setNote(`تم تنزيل ${r.name} (${kb(r.bytes)}). احفظه خارج هذا الجهاز (مثل Google Drive أو قرص خارجي).`);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!h) return <><ErrorBox error={error} />{!error && <div className="empty">جارٍ فحص النظام…</div>}</>;
  const errTotal = Object.values(h.errors).reduce((s, e) => s + e.open, 0);
  const label = h.status === 'ok' ? 'كل شيء يعمل' : h.status === 'warn' ? 'يعمل، مع ملاحظات' : 'قاعدة البيانات لا تستجيب';

  return (
    <div className="p-overview">
      <ErrorBox error={error} />
      <section className={`status-banner s-${h.status}`}>
        <span className="dot" aria-hidden />
        <div>
          <strong>{label}</strong>
          <div className="small">آخر فحص الآن · يعمل منذ {uptime(h.server.uptimeS)}{h.server.commit ? ` · الإصدار ${h.server.commit}` : ''}</div>
        </div>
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
        <button className={`kpi as-link ${errTotal ? 'warn' : ''}`} onClick={() => go('errors')}>
          <div className="kpi-label">أخطاء مفتوحة (7 أيام)</div>
          <div className="kpi-value">{errTotal}</div>
          <div className="kpi-sub">{Object.entries(h.errors).map(([k, v]) => `${SOURCE[k] ?? k}: ${v.open}`).join(' · ') || 'لا شيء'}</div>
        </button>
      </section>

      <div className="cards mt">
        <section className="card">
          <div className="card-head"><h2><Icon name="shield" size={18} /> النسخ الاحتياطي</h2></div>
          {h.backup.last ? (
            <p className={h.backup.ageDays! > 7 ? 'warn-text' : ''} style={{ marginTop: 0 }}>
              آخر نسخة {ago(h.backup.last.at)} ({fmtDate(h.backup.last.at)}) بواسطة {h.backup.last.by} · {h.backup.last.rows.toLocaleString('en-US')} صف · {kb(h.backup.last.bytes)}
            </p>
          ) : <p className="warn-text" style={{ marginTop: 0 }}>لم تؤخذ أي نسخة من هنا بعد.</p>}
          <p className="muted small">
            {h.backup.managed
              ? 'قاعدة البيانات على خطة تأخذ نسخًا تلقائية يومية لدى مزود الاستضافة. النسخة من هنا إضافية تحفظها عندك.'
              : 'قاعدة البيانات الحالية (الخطة المجانية) لا تأخذ نسخًا تلقائية. نزّل نسخة دوريًا واحفظها خارج الخادم، أو رقِّ قاعدة البيانات لخطة بنسخ يومي.'}
          </p>
          <p className="faint small">الملف يحتوي كل الشركات وكل البيانات، فاحفظه في مكان آمن. الاستعادة تكون إلى قاعدة جديدة بالأمر الموضح في ملف scripts/restore-backup.ts.</p>
          {note && <div className="ok-box">{note}</div>}
          {canDo(me, 'backup')
            ? <button className="btn primary" disabled={busy} onClick={backup}><Icon name="download" size={16} /> {busy ? 'جارٍ التجهيز…' : 'تنزيل نسخة كاملة الآن'}</button>
            : <p className="faint small">تنزيل النسخة لمالك المنصة فقط.</p>}
        </section>

        <section className="card">
          <div className="card-head"><h2><Icon name="pulse" size={18} /> الخادم وقاعدة البيانات</h2></div>
          <dl className="facts">
            <dt>قاعدة البيانات</dt><dd>{h.db.ok ? <span className="pos">تعمل · {h.db.ms} مللي ثانية</span> : <span className="neg">لا تستجيب</span>}</dd>
            <dt>حجم البيانات</dt><dd>{h.db.sizeMb != null ? `${h.db.sizeMb} م.ب` : '—'}{h.db.version ? ` · PostgreSQL ${h.db.version}` : ''}</dd>
            <dt>الذاكرة</dt><dd>{h.server.memoryMb} م.ب</dd>
            <dt>البيئة</dt><dd>{h.server.env === 'production' ? 'الإنتاج' : 'تطوير محلي'}{h.server.host ? ` · ${h.server.host}` : ''}</dd>
            <dt>آخر تحديث للجداول</dt><dd dir="ltr" className="small">{h.server.migration ?? '—'}</dd>
            <dt>Node</dt><dd dir="ltr">{h.server.node}</dd>
          </dl>
        </section>
      </div>
    </div>
  );
}
