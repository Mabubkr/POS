'use client';

import { useCallback, useEffect, useState } from 'react';
import { ErrorBox } from '../Shell';
import Icon from '../Icon';
import { PMe, ago, canDo, fmtDate, papi, pdownload } from '../../lib/platform';
import Errors from './Errors';
import { Health, kb, statusLabel, uptime } from './health';

/** النظام: حالة الخادم والنسخ الاحتياطي وأخطاء الواجهة، في عمود واحد من الأعلى للأسفل */
export default function System({ me, go }: { me: PMe; go?: (tab: string) => void }) {
  const [h, setH] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [open, setOpen] = useState({ server: true, backup: true, errors: true });
  const toggle = (k: keyof typeof open) => setOpen((o) => ({ ...o, [k]: !o[k] }));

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
  const sec = (k: keyof typeof open, icon: string, title: string, desc: string, badge: number | null, body: React.ReactNode) => (
    <section className="card sys-sec">
      <button className="sys-head" onClick={() => toggle(k)} aria-expanded={open[k]}>
        <Icon name={icon} size={18} />
        <span className="sys-title"><strong>{title}</strong>{badge != null && badge > 0 && <span className="tab-badge">{badge}</span>}<span className="faint small">{desc}</span></span>
        <span className="rs-caret">{open[k] ? '▾' : '◂'}</span>
      </button>
      {open[k] && <div className="sys-body">{body}</div>}
    </section>
  );

  return (
    <div className="sys">
      <ErrorBox error={error} />
      <section className={`status-banner s-${h.status}`}>
        <span className="dot" aria-hidden />
        <div>
          <strong>{statusLabel(h.status)}</strong>
          <div className="small">يعمل منذ {uptime(h.server.uptimeS)}{h.server.commit ? ` · الإصدار ${h.server.commit}` : ''}</div>
        </div>
        <button className="btn small" onClick={load}>إعادة الفحص</button>
      </section>
      {h.warnings.length > 0 && <ul className="warn-list">{h.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}

      <section className="kpis">
        <button className="kpi as-link" onClick={() => go?.('companies')}>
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
        <div className={`kpi ${errTotal ? 'warn' : ''}`}>
          <div className="kpi-label">أخطاء مفتوحة (7 أيام)</div>
          <div className="kpi-value">{errTotal}</div>
        </div>
      </section>

      {sec('server', 'pulse', 'حالة الخادم وقاعدة البيانات', 'الاستجابة والحجم والإصدار', null, (
        <dl className="facts">
          <dt>قاعدة البيانات</dt><dd>{h.db.ok ? <span className="pos">تعمل · {h.db.ms} مللي ثانية</span> : <span className="neg">لا تستجيب</span>}</dd>
          <dt>حجم البيانات</dt><dd>{h.db.sizeMb != null ? `${h.db.sizeMb} م.ب` : '—'}{h.db.version ? ` · PostgreSQL ${h.db.version}` : ''}</dd>
          <dt>الذاكرة</dt><dd>{h.server.memoryMb} م.ب</dd>
          <dt>البيئة</dt><dd>{h.server.env === 'production' ? 'الإنتاج' : 'تطوير محلي'}{h.server.host ? ` · ${h.server.host}` : ''}</dd>
          <dt>آخر تحديث للجداول</dt><dd dir="ltr" className="small sys-wrap">{h.server.migration ?? '—'}</dd>
          <dt>Node</dt><dd dir="ltr">{h.server.node}</dd>
          <dt>أجهزة الكاشير</dt><dd>{h.devices.online} متصل من {h.devices.total}{h.devices.silent > 0 ? ` · ${h.devices.silent} صامت أكثر من يوم` : ''}{h.devices.pending > 0 ? ` · ${h.devices.pending} طلبًا لم يصل بعد` : ''}</dd>
          <dt>الفوترة الإلكترونية</dt><dd>{h.zatca.pending} بانتظار الإرسال · {h.zatca.failed7} مرفوضة/متعثرة (7 أيام)</dd>
        </dl>
      ))}

      {sec('backup', 'shield', 'النسخ الاحتياطي', h.backup.last ? `آخر نسخة ${ago(h.backup.last.at)}` : 'لم تؤخذ أي نسخة من هنا بعد', null, (
        <>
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
        </>
      ))}

      {sec('errors', 'bug', 'الأخطاء', 'ما ظهر من أخطاء في الخادم والواجهة وأجهزة الكاشير، مجمّعة حسب النوع', errTotal, <Errors me={me} />)}
    </div>
  );
}
