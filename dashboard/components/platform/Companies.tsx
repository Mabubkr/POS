'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ErrorBox, ExportMenu, Modal } from '../Shell';
import { sar } from '../../lib/api';
import { PCompany, PMe, PPlan, ago, canDo, daysLeft, fmtDate, papi, pdownload, ppost, pput, strongPassword } from '../../lib/platform';
import { arDays } from '../../lib/arabic';

const today = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const toNum = (v: string) => (v.trim() ? Number(v) : null);

interface CreateForm {
  name: string; nameEn: string; vatNumber: string; crNumber: string; branchName: string;
  adminName: string; adminEmail: string; adminPassword: string;
  planCode: string; maxBranches: string; maxDevices: string; maxUsers: string; subscriptionEndsAt: string; platformNotes: string;
}
interface EditForm {
  id: string; name: string; planCode: string; maxBranches: string; maxDevices: string; maxUsers: string;
  subscriptionEndsAt: string; platformNotes: string; isDemo: boolean;
}
interface Detail {
  id: string; name: string; status: string; isDemo: boolean; plan: string | null; createdAt: string;
  branches: { id: string; name: string; isActive: boolean; devices: { id: string; name: string; linked: boolean; lastSeenAt: string | null; lastSyncAt: string | null; pendingCount: number; oldestPendingAt: string | null; zatcaStatus: string }[] }[];
  users: { id: string; name: string; email: string | null; isActive: boolean; lastLoginAt: string | null; role: string; dashboard: boolean; cashier: boolean }[];
  daily: { day: string; orders: number; sales: number }[];
  errors: { id: string; source: string; message: string; count: number; lastAt: string; resolvedAt: string | null }[];
  tickets: { id: string; number: number; subject: string; status: string; updatedAt: string }[];
}

export default function Companies({ me }: { me: PMe }) {
  const [list, setList] = useState<PCompany[]>([]);
  const [plans, setPlans] = useState<PPlan[]>([]);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'' | 'ACTIVE' | 'SUSPENDED' | 'EXPIRING' | 'ATTENTION' | 'DEMO'>('');
  const [create, setCreate] = useState<CreateForm | null>(null);
  const [edit, setEdit] = useState<EditForm | null>(null);
  const [reset, setReset] = useState<{ c: PCompany; password: string; done?: string } | null>(null);
  const [created, setCreated] = useState<{ name: string; email: string; password: string } | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [features, setFeatures] = useState<PCompany | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const manage = canDo(me, 'companies.manage');

  const load = useCallback(async () => {
    try {
      const [c, p] = await Promise.all([papi<PCompany[]>('/companies'), papi<{ plans: PPlan[] }>('/plans')]);
      setList(c);
      setPlans(p.plans);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const shown = useMemo(() => list.filter((c) => {
    if (q && !`${c.name} ${c.nameEn ?? ''} ${c.owner?.email ?? ''} ${c.vatNumber ?? ''}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (filter === 'EXPIRING') { const d = daysLeft(c.subscriptionEndsAt); return d !== null && d <= 14; }
    if (filter === 'ATTENTION') return c.flags.length > 0 || c.openTickets > 0;
    if (filter === 'DEMO') return c.isDemo;
    return !filter || c.status === filter;
  }), [list, q, filter]);

  const totals = useMemo(() => ({
    active: list.filter((c) => c.status === 'ACTIVE' && !c.isDemo).length,
    demo: list.filter((c) => c.isDemo).length,
    attention: list.filter((c) => c.flags.length > 0 || c.openTickets > 0).length,
    orders: list.reduce((s, c) => s + c.orders30, 0),
    today: list.reduce((s, c) => s + c.ordersToday, 0),
    sales: list.reduce((s, c) => s + c.sales30, 0),
  }), [list]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const planOf = (code: string) => plans.find((p) => p.code === code);

  const submitCreate = () => create && run(async () => {
    await ppost('/companies', {
      name: create.name, nameEn: create.nameEn || undefined, vatNumber: create.vatNumber || undefined, crNumber: create.crNumber || undefined,
      branchName: create.branchName || undefined, adminName: create.adminName, adminEmail: create.adminEmail, adminPassword: create.adminPassword,
      planCode: create.planCode || undefined, maxBranches: toNum(create.maxBranches) ?? undefined, maxDevices: toNum(create.maxDevices) ?? undefined,
      maxUsers: toNum(create.maxUsers) ?? undefined, subscriptionEndsAt: create.subscriptionEndsAt || undefined, platformNotes: create.platformNotes || undefined,
    });
    setCreated({ name: create.name, email: create.adminEmail, password: create.adminPassword });
    setCreate(null);
    await load();
  });

  const submitEdit = () => edit && run(async () => {
    await pput(`/companies/${edit.id}`, {
      name: edit.name, planCode: edit.planCode || null, maxBranches: toNum(edit.maxBranches), maxDevices: toNum(edit.maxDevices), maxUsers: toNum(edit.maxUsers),
      subscriptionEndsAt: edit.subscriptionEndsAt || null, platformNotes: edit.platformNotes || null, isDemo: edit.isDemo,
    });
    setEdit(null);
    await load();
  });

  const toggle = (c: PCompany) => {
    const suspend = c.status === 'ACTIVE';
    if (!confirm(suspend
      ? `إيقاف "${c.name}"؟\n• لن يستطيع موظفوها دخول لوحة التحكم\n• أجهزة الكاشير تستمر في البيع دون اتصال لكن لا تتزامن\n• لا تُحذف أي بيانات، ويمكن إعادة التفعيل في أي وقت`
      : `إعادة تفعيل "${c.name}"؟ ستتزامن الأجهزة تلقائيًا بما باعته أثناء الإيقاف.`)) return;
    run(async () => { await pput(`/companies/${c.id}`, { status: suspend ? 'SUSPENDED' : 'ACTIVE' }); await load(); });
  };

  const submitReset = () => reset && run(async () => {
    const r = await ppost<{ email: string }>(`/companies/${reset.c.id}/reset-owner-password`, { password: reset.password });
    setReset({ ...reset, done: r.email });
  });

  const openDetail = (c: PCompany) => run(async () => setDetail(await papi<Detail>(`/companies/${c.id}`)));

  // اختيار الباقة يملأ حدودها تلقائيًا (ويمكن تعديلها للشركة)
  const pickPlan = <T extends { planCode: string; maxBranches: string; maxDevices: string; maxUsers: string }>(f: T, code: string): T => {
    const p = planOf(code);
    return p ? { ...f, planCode: code, maxBranches: p.maxBranches?.toString() ?? '', maxDevices: p.maxDevices?.toString() ?? '', maxUsers: p.maxUsers?.toString() ?? '' } : { ...f, planCode: code };
  };

  const limit = (n: number, max: number | null) => (
    <span className={max != null && n > max ? 'neg' : max != null && n === max ? 'warn-text' : ''}>{n}{max != null ? <span className="faint"> / {max}</span> : ''}</span>
  );
  const planSelect = (value: string, onChange: (v: string) => void) => (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">بدون باقة (كل الخصائص)</option>
      {plans.filter((p) => !p.archived || p.code === value).map((p) => <option key={p.code} value={p.code}>{p.name}{p.isTrial ? ' (تجريبية)' : ''}</option>)}
    </select>
  );

  return (
    <>
      <ErrorBox error={create || edit || reset ? null : error} />
      <section className="kpis">
        <div className="kpi"><div className="kpi-label">شركات مشتركة نشطة</div><div className="kpi-value">{totals.active}</div>{totals.demo > 0 && <div className="kpi-sub">+ {totals.demo} تجريبية</div>}</div>
        <button className={`kpi as-link ${totals.attention ? 'warn' : ''}`} onClick={() => setFilter('ATTENTION')}><div className="kpi-label">تحتاج متابعة</div><div className="kpi-value">{totals.attention}</div></button>
        <div className="kpi"><div className="kpi-label">طلبات اليوم</div><div className="kpi-value">{totals.today.toLocaleString('en-US')}</div></div>
        <div className="kpi"><div className="kpi-label">طلبات آخر 30 يومًا</div><div className="kpi-value">{totals.orders.toLocaleString('en-US')}</div></div>
        <div className="kpi"><div className="kpi-label">مبيعات 30 يومًا (كل الشركات)</div><div className="kpi-value">{sar(totals.sales)}</div></div>
      </section>

      <div className="toolbar mt">
        <input placeholder="بحث بالاسم أو البريد أو الرقم الضريبي" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 260 }} />
        <div className="seg">
          {([['', 'الكل'], ['ACTIVE', 'نشطة'], ['ATTENTION', 'تحتاج متابعة'], ['EXPIRING', 'تنتهي قريبًا'], ['DEMO', 'تجريبية'], ['SUSPENDED', 'موقوفة']] as const).map(([v, l]) => (
            <button key={v} className={`btn small ${filter === v ? 'on' : ''}`} onClick={() => setFilter(v)}>{l}</button>
          ))}
        </div>
        <div style={{ marginInlineStart: 'auto', display: 'flex', gap: 8 }}>
          <ExportMenu getRoot={() => document.querySelector<HTMLElement>('.companies-table')} title="الشركات المشتركة" />
          {manage && (
            <button className="btn primary" onClick={() => setCreate({
              name: '', nameEn: '', vatNumber: '', crNumber: '', branchName: '', adminName: '', adminEmail: '', adminPassword: strongPassword(),
              planCode: '', maxBranches: '', maxDevices: '', maxUsers: '', subscriptionEndsAt: '', platformNotes: '',
            })}>+ منشأة جديدة</button>
          )}
        </div>
      </div>

      <div className="card companies-table">
        <table>
          <thead><tr>
            <th>المنشأة</th><th>الباقة</th><th>الاستخدام</th><th>الطلبات</th><th>آخر نشاط</th><th>الاشتراك</th><th>يحتاج متابعة</th><th></th>
          </tr></thead>
          <tbody>
            {shown.map((c) => {
              const d = daysLeft(c.subscriptionEndsAt);
              return (
                <tr key={c.id} className={c.status === 'SUSPENDED' ? 'dim' : ''}>
                  <td>
                    <button className="link-btn" onClick={() => openDetail(c)}><strong>{c.name}</strong></button>
                    {c.status === 'SUSPENDED' && <span className="badge b-err">موقوفة</span>}
                    {c.isDemo && <span className="badge b-warn">تجريبية</span>}
                    <div className="faint small" dir="ltr" style={{ textAlign: 'start' }}>{c.owner?.email ?? 'بدون مدير'}</div>
                  </td>
                  <td className="small">
                    {c.plan ?? <span className="faint">—</span>}
                    {!!c.overrides?.length && (
                      <span className="badge b-info" title={c.overrides.map((o) => `${o.mode === 'ADD' ? '+' : '−'} ${o.feature}${o.expiresAt ? ` حتى ${o.expiresAt.slice(0, 10)}` : ''}`).join('\n')}>مخصّصة</span>
                    )}
                  </td>
                  {/* الفروع والأجهزة والمستخدمون في عمود واحد حتى يتسع الجدول للشاشة دون تمرير أفقي */}
                  <td className="small nowrap">
                    <div>فروع {limit(c.branches, c.maxBranches)}</div>
                    <div>أجهزة {limit(c.devices.active, c.maxDevices)}{c.devices.online > 0 && <span className="pos"> · ● {c.devices.online} متصل</span>}</div>
                    <div>مستخدمون {limit(c.users, c.maxUsers)} <span className="faint">· دخول {ago(c.lastLoginAt, 'لم يدخل')}</span></div>
                  </td>
                  <td className="small nowrap">
                    <div>اليوم <strong>{c.ordersToday.toLocaleString('en-US')}</strong></div>
                    <div>30 يومًا {c.orders30.toLocaleString('en-US')}</div>
                    <div className="faint">{sar(c.sales30)}</div>
                  </td>
                  <td className="small nowrap">{ago(c.lastOrderAt, 'لا مبيعات')}</td>
                  <td className="small nowrap">
                    {c.subscriptionEndsAt
                      ? <span className={d! < 0 ? 'neg' : d! <= 14 ? 'warn-text' : ''}>{c.subscriptionEndsAt.slice(0, 10)}{d! < 0 ? ' (منتهٍ)' : d! <= 14 ? ` (${arDays(d!)})` : ''}</span>
                      : <span className="faint">مفتوح</span>}
                  </td>
                  <td className="small flags-cell">
                    {c.flags.length || c.openTickets ? (
                      <ul className="flags">
                        {c.flags.map((f) => <li key={f}>{f}</li>)}
                        {c.openTickets > 0 && <li>{c.openTickets} تذكرة دعم مفتوحة</li>}
                      </ul>
                    ) : <span className="pos">✓ سليمة</span>}
                  </td>
                  <td className="row-actions wrap">
                    <button className="btn small" onClick={() => openDetail(c)}>تفاصيل</button>
                    {manage && <button className="btn small" onClick={() => setEdit({
                      id: c.id, name: c.name, planCode: c.planCode ?? '', maxBranches: c.maxBranches?.toString() ?? '', maxDevices: c.maxDevices?.toString() ?? '',
                      maxUsers: c.maxUsers?.toString() ?? '', subscriptionEndsAt: c.subscriptionEndsAt?.slice(0, 10) ?? '', platformNotes: c.platformNotes ?? '', isDemo: c.isDemo,
                    })}>تعديل</button>}
                    {manage && <button className="btn small" onClick={() => setFeatures(c)}>الخصائص</button>}
                    {canDo(me, 'companies.password') && <button className="btn small" disabled={!c.owner} onClick={() => setReset({ c, password: strongPassword() })}>كلمة مرور المدير</button>}
                    {manage && <button className={`btn small ${c.status === 'ACTIVE' ? 'ghost' : 'primary'}`} disabled={busy} onClick={() => toggle(c)}>
                      {c.status === 'ACTIVE' ? 'إيقاف' : 'تفعيل'}
                    </button>}
                  </td>
                </tr>
              );
            })}
            {!shown.length && <tr><td colSpan={8} className="empty">{list.length ? 'لا توجد نتائج' : 'لا توجد شركات بعد'}</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="faint small">«يحتاج متابعة» يُحسب من البيانات: أجهزة صامتة أو طلبات معلّقة عليها، فواتير مرفوضة، أخطاء مرصودة، توقف المبيعات، أو اقتراب نهاية الاشتراك.</p>

      {detail && (
        <Modal size="wide" title={detail.name} onClose={() => setDetail(null)} exportName={`متابعة ${detail.name}`}>
          <p className="muted small" style={{ marginTop: 0 }}>
            {detail.plan ?? 'بدون باقة'} · أُنشئت {fmtDate(detail.createdAt)}{detail.isDemo ? ' · تجريبية' : ''}
          </p>
          {canDo(me, 'companies.access') && <SupportEntry companyId={detail.id} />}
          {manage && <DataBox company={detail} onDeleted={async () => { setDetail(null); await load(); }} />}
          <h3>الأجهزة وحالة المزامنة</h3>
          <table>
            <thead><tr><th>الفرع</th><th>الجهاز</th><th>آخر اتصال</th><th>آخر مزامنة</th><th>معلّق على الجهاز</th><th>الفوترة</th></tr></thead>
            <tbody>
              {detail.branches.flatMap((b) => (b.devices.length ? b.devices : [null]).map((d, i) => (
                <tr key={`${b.id}-${d?.id ?? i}`} className={!b.isActive ? 'dim' : ''}>
                  <td>{i === 0 ? b.name : ''}</td>
                  <td>{d ? <>{d.name}{!d.linked && <span className="badge b-wait">غير مربوط</span>}</> : <span className="faint">لا أجهزة</span>}</td>
                  <td className="small">{d ? ago(d.lastSeenAt, 'لم يتصل') : ''}</td>
                  <td className="small">{d ? ago(d.lastSyncAt, '—') : ''}</td>
                  <td>{d ? (d.pendingCount ? <span className="warn-text">{d.pendingCount} منذ {ago(d.oldestPendingAt)}</span> : <span className="pos">0</span>) : ''}</td>
                  <td className="small">{d ? ({ NONE: 'غير مربوط', COMPLIANCE: 'قيد الربط', ACTIVE: 'مربوط', FAILED: 'تعثّر الربط' } as Record<string, string>)[d.zatcaStatus] ?? d.zatcaStatus : ''}</td>
                </tr>
              )))}
            </tbody>
          </table>
          <h3>المبيعات آخر 14 يومًا</h3>
          {detail.daily.length ? (
            <div className="mini-bars" role="img" aria-label="الطلبات اليومية">
              {detail.daily.map((d) => {
                const max = Math.max(...detail.daily.map((x) => x.orders), 1);
                return <div key={d.day} title={`${d.day}: ${d.orders} طلب · ${sar(d.sales)}`}><span style={{ height: `${Math.max(4, (d.orders / max) * 100)}%` }} /><small>{d.day.slice(8)}</small></div>;
              })}
            </div>
          ) : <p className="faint">لا مبيعات خلال 14 يومًا.</p>}
          <h3>المستخدمون</h3>
          <table>
            <thead><tr><th>الاسم</th><th>الدور</th><th>الدخول</th><th>آخر دخول للوحة</th></tr></thead>
            <tbody>
              {detail.users.map((u) => (
                <tr key={u.id} className={!u.isActive ? 'dim' : ''}>
                  <td>{u.name}<div className="faint small" dir="ltr" style={{ textAlign: 'start' }}>{u.email ?? ''}</div></td>
                  <td className="small">{u.role}</td>
                  <td className="small">{[u.dashboard && 'لوحة التحكم', u.cashier && 'كاشير'].filter(Boolean).join(' + ') || '—'}</td>
                  <td className="small">{u.dashboard ? ago(u.lastLoginAt, 'لم يدخل') : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {(detail.errors.length > 0 || detail.tickets.length > 0) && (
            <div className="row-2">
              <div>
                <h3>آخر الأخطاء</h3>
                <ul className="plain-list">{detail.errors.slice(0, 8).map((e) => <li key={e.id} className={e.resolvedAt ? 'faint' : ''}>{e.message} <span className="faint small">×{e.count} · {ago(e.lastAt)}</span></li>)}</ul>
              </div>
              <div>
                <h3>تذاكر الدعم</h3>
                <ul className="plain-list">{detail.tickets.map((t) => <li key={t.id}>#{t.number} {t.subject} <span className="faint small">· {ago(t.updatedAt)}</span></li>)}</ul>
              </div>
            </div>
          )}
        </Modal>
      )}

      {create && (
        <Modal size="wide" title="منشأة جديدة" onClose={() => setCreate(null)}
          footer={<><ErrorBox error={error} /><button className="btn" onClick={() => setCreate(null)}>إلغاء</button>
            <button className="btn primary" disabled={busy || !create.name || !create.adminName || !create.adminEmail || create.adminPassword.length < 10} onClick={submitCreate}>إنشاء المنشأة</button></>}>
          <h3 style={{ marginTop: 0 }}>بيانات المنشأة</h3>
          <div className="row-4">
            <label>الاسم *<input value={create.name} onChange={(e) => setCreate({ ...create, name: e.target.value })} /></label>
            <label>الاسم بالإنجليزية<input dir="ltr" value={create.nameEn} onChange={(e) => setCreate({ ...create, nameEn: e.target.value })} /></label>
            <label>الرقم الضريبي<input dir="ltr" inputMode="numeric" maxLength={15} value={create.vatNumber} onChange={(e) => setCreate({ ...create, vatNumber: e.target.value })} placeholder="3xxxxxxxxxxxxx3" /></label>
            <label>السجل التجاري<input dir="ltr" value={create.crNumber} onChange={(e) => setCreate({ ...create, crNumber: e.target.value })} /></label>
          </div>
          <label className="mt">اسم الفرع الأول<input value={create.branchName} onChange={(e) => setCreate({ ...create, branchName: e.target.value })} placeholder="الفرع الرئيسي" /></label>

          <h3>مدير المنشأة (أول دخول للوحة التحكم)</h3>
          <div className="row-3">
            <label>الاسم *<input value={create.adminName} onChange={(e) => setCreate({ ...create, adminName: e.target.value })} /></label>
            <label>البريد الإلكتروني *<input dir="ltr" type="email" value={create.adminEmail} onChange={(e) => setCreate({ ...create, adminEmail: e.target.value })} /></label>
            <label>كلمة مرور مؤقتة * (يغيّرها عند أول دخول)
              <div className="unit-select">
                <input dir="ltr" value={create.adminPassword} onChange={(e) => setCreate({ ...create, adminPassword: e.target.value })} />
                <button type="button" className="btn small" onClick={() => setCreate({ ...create, adminPassword: strongPassword() })}>توليد</button>
              </div>
            </label>
          </div>

          <h3>الباقة والحدود</h3>
          <div className="row-4">
            <label>الباقة{planSelect(create.planCode, (v) => setCreate(pickPlan(create, v)))}</label>
            <label>أقصى عدد فروع<input dir="ltr" inputMode="numeric" value={create.maxBranches} onChange={(e) => setCreate({ ...create, maxBranches: e.target.value })} placeholder="بلا حد" /></label>
            <label>أقصى أجهزة كاشير<input dir="ltr" inputMode="numeric" value={create.maxDevices} onChange={(e) => setCreate({ ...create, maxDevices: e.target.value })} placeholder="بلا حد" /></label>
            <label>أقصى مستخدمين للوحة<input dir="ltr" inputMode="numeric" value={create.maxUsers} onChange={(e) => setCreate({ ...create, maxUsers: e.target.value })} placeholder="بلا حد" /></label>
          </div>
          <div className="row-2 mt">
            <label>نهاية الاشتراك<input type="date" min={today()} value={create.subscriptionEndsAt} onChange={(e) => setCreate({ ...create, subscriptionEndsAt: e.target.value })} /></label>
            <label>ملاحظات داخلية<input value={create.platformNotes} onChange={(e) => setCreate({ ...create, platformNotes: e.target.value })} placeholder="لا يراها العميل" /></label>
          </div>
          <p className="muted small">الخصائص المتاحة تأتي من الباقة، والحدود تُنسخ منها ويمكن تعديلها لهذه المنشأة.</p>
        </Modal>
      )}

      {created && (
        <Modal title="تم إنشاء المنشأة" onClose={() => setCreated(null)} footer={<button className="btn primary" onClick={() => setCreated(null)}>تم</button>}>
          <p>أرسل بيانات الدخول هذه لمدير <strong>{created.name}</strong> بطريقة آمنة، وسيُطلب منه اختيار كلمة مرور خاصة به عند أول دخول قبل أي شاشة:</p>
          <div className="secret">
            <div><span className="muted small">رابط الدخول</span><code>{typeof window !== 'undefined' ? `${window.location.origin}/login` : '/login'}</code></div>
            <div><span className="muted small">البريد</span><code>{created.email}</code></div>
            <div><span className="muted small">كلمة المرور</span><code>{created.password}</code></div>
          </div>
          <p className="warn-text small">لن تظهر كلمة المرور مرة أخرى.</p>
        </Modal>
      )}

      {features && <FeaturesModal company={features} onClose={() => setFeatures(null)} onSaved={load} />}

      {edit && (
        <Modal title="تعديل المنشأة" onClose={() => setEdit(null)}
          footer={<><ErrorBox error={error} /><button className="btn" onClick={() => setEdit(null)}>إلغاء</button><button className="btn primary" disabled={busy} onClick={submitEdit}>حفظ</button></>}>
          <div className="fields">
            <label>الاسم<input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
            <div className="row-2">
              <label>الباقة{planSelect(edit.planCode, (v) => setEdit(pickPlan(edit, v)))}</label>
              <label>نهاية الاشتراك<input type="date" value={edit.subscriptionEndsAt} onChange={(e) => setEdit({ ...edit, subscriptionEndsAt: e.target.value })} /></label>
            </div>
            <div className="row-3">
              <label>أقصى فروع<input dir="ltr" inputMode="numeric" value={edit.maxBranches} onChange={(e) => setEdit({ ...edit, maxBranches: e.target.value })} placeholder="بلا حد" /></label>
              <label>أقصى أجهزة<input dir="ltr" inputMode="numeric" value={edit.maxDevices} onChange={(e) => setEdit({ ...edit, maxDevices: e.target.value })} placeholder="بلا حد" /></label>
              <label>أقصى مستخدمين<input dir="ltr" inputMode="numeric" value={edit.maxUsers} onChange={(e) => setEdit({ ...edit, maxUsers: e.target.value })} placeholder="بلا حد" /></label>
            </div>
            <label>ملاحظات داخلية<textarea rows={3} value={edit.platformNotes} onChange={(e) => setEdit({ ...edit, platformNotes: e.target.value })} /></label>
            <label className="check"><input type="checkbox" checked={edit.isDemo} onChange={(e) => setEdit({ ...edit, isDemo: e.target.checked })} /> شركة تجريبية (تُغلق تلقائيًا عند نهاية الاشتراك)</label>
            <p className="muted small">تقليل الحدود لا يوقف الفروع أو الأجهزة الحالية؛ يمنع فقط إضافة الجديد فوق الحد. تغيير الباقة يسري خلال 30 ثانية.</p>
          </div>
        </Modal>
      )}

      {reset && (
        <Modal title={`كلمة مرور مدير "${reset.c.name}"`} onClose={() => setReset(null)}
          footer={reset.done
            ? <button className="btn primary" onClick={() => setReset(null)}>تم</button>
            : <><ErrorBox error={error} /><button className="btn" onClick={() => setReset(null)}>إلغاء</button>
              <button className="btn primary" disabled={busy || reset.password.length < 10} onClick={submitReset}>تعيين كلمة المرور</button></>}>
          {reset.done ? (
            <>
              <p>تم تعيين كلمة مرور مؤقتة، وخرجت جلساته المفتوحة. أرسلها للمدير بطريقة آمنة، وسيغيّرها عند دخوله التالي:</p>
              <div className="secret">
                <div><span className="muted small">البريد</span><code>{reset.done}</code></div>
                <div><span className="muted small">كلمة المرور</span><code>{reset.password}</code></div>
              </div>
            </>
          ) : (
            <div className="fields">
              <p className="muted">للدعم الفني عندما ينسى مدير المنشأة كلمة مروره ({reset.c.owner?.email}). كلمة المرور القديمة تتوقف فورًا.</p>
              <label>كلمة المرور الجديدة
                <div className="unit-select">
                  <input dir="ltr" value={reset.password} onChange={(e) => setReset({ ...reset, password: e.target.value })} />
                  <button type="button" className="btn small" onClick={() => setReset({ ...reset, password: strongPassword() })}>توليد</button>
                </div>
              </label>
            </div>
          )}
        </Modal>
      )}
    </>
  );
}

interface Grant { id: string; mode: string; reason: string | null; grantedByName: string; expiresAt: string; lastUsedAt: string | null; lastUsedBy: string | null }

/**
 * دخول الدعم الفني: متاح فقط بإذن ساري من المنشأة نفسها (تمنحه من صفحة «الدعم الفني» في لوحتها).
 * يفتح لوحة المنشأة في تبويب جديد بجلسة مؤقتة، دون أي كلمة مرور.
 */
function SupportEntry({ companyId }: { companyId: string }) {
  const [g, setG] = useState<Grant | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    papi<{ active: Grant | null }>(`/companies/${companyId}/support-access`).then((r) => setG(r.active)).catch((e) => setError(e.message));
  }, [companyId]);

  const enter = async () => {
    // التبويب يُفتح قبل الطلب حتى لا يحجبه المتصفح
    const w = window.open('about:blank', '_blank');
    setBusy(true);
    setError(null);
    try {
      const r = await ppost<{ token: string }>(`/companies/${companyId}/support-session`, {});
      if (w) w.location.href = `/support-session#t=${encodeURIComponent(r.token)}`;
      else window.location.href = `/support-session#t=${encodeURIComponent(r.token)}`;
    } catch (e) {
      w?.close();
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (g === undefined && !error) return null;
  const when = (d: string) => new Date(d).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'short', timeStyle: 'short' });
  return (
    <div className="card soft" style={{ marginBottom: 12 }}>
      <ErrorBox error={error} />
      {g ? (
        <div className="notice ok">
          <div>
            <strong>المنشأة منحت فريق الدعم إذن دخول</strong> ({g.mode === 'EDIT' ? 'قراءة وتعديل' : 'قراءة فقط'}) حتى {when(g.expiresAt)} · منحه {g.grantedByName}
            {g.reason && <div className="small">السبب: {g.reason}</div>}
            {g.lastUsedAt && <div className="small">آخر دخول: {g.lastUsedBy} · {when(g.lastUsedAt)}</div>}
          </div>
          <button className="btn primary" disabled={busy} onClick={enter}>دخول إلى حساب المنشأة</button>
        </div>
      ) : (
        <p className="small muted" style={{ margin: 0 }}>
          لا يوجد إذن دخول من المنشأة. للاطلاع على مشكلة من داخل حسابها اطلب من مديرها: «الدعم الفني ← السماح لفريق الدعم بالدخول».
          كل دخول يُسجَّل في سجل تدقيق المنشأة باسمك.
        </p>
      )}
    </div>
  );
}

/**
 * بيانات المنشأة: تصدير كامل (ZIP: ملف CSV لكل جدول + الصور)، وحذف نهائي للشركات التجريبية فقط.
 */
function DataBox({ company, onDeleted }: { company: { id: string; name: string; isDemo: boolean }; onDeleted: () => Promise<void> }) {
  const [last, setLast] = useState<{ at: string; by: string | null; meta: { rows?: number } | null } | null | undefined>(undefined);
  const [confirmName, setConfirmName] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const loadInfo = useCallback(() => papi<{ last: typeof last }>(`/companies/${company.id}/export-info`).then((r) => setLast(r.last)).catch(() => setLast(null)), [company.id]);
  useEffect(() => { loadInfo(); }, [loadInfo]);

  const exportAll = async () => {
    setBusy(true);
    setError(null);
    setNote('جارٍ تجهيز ملف التصدير… قد يستغرق دقائق للمنشآت الكبيرة، لا تغلق الصفحة.');
    try {
      const r = await pdownload(`/companies/${company.id}/export`);
      setNote(`تم تنزيل ${r.name} (${(r.bytes / 1048576).toFixed(1)} م.ب). احفظه في مكان آمن وسلّمه للمنشأة عند الطلب.`);
      await loadInfo();
    } catch (e) {
      setNote(null);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const purge = async () => {
    if (confirmName == null) return;
    setBusy(true);
    setError(null);
    try {
      await ppost(`/companies/${company.id}/purge-demo`, { confirmName });
      setConfirmName(null);
      // يجري الحذف في الخلفية: نتابع حالته بدل انتظار طلب طويل ينقطع
      setNote('جارٍ حذف بيانات المنشأة في الخلفية… قد يستغرق دقيقة أو أكثر، يمكنك البقاء في الصفحة.');
      const started = Date.now();
      for (;;) {
        await new Promise((r) => setTimeout(r, 3000));
        let s: { state: 'running' | 'done' | 'failed' | 'none'; error?: string };
        try { s = await papi(`/companies/${company.id}/purge-status`); } catch { if (Date.now() - started > 600_000) throw new Error('تعذّرت متابعة الحذف، حدّث الصفحة وتحقق من القائمة'); continue; }
        if (s.state === 'done') break;
        if (s.state === 'failed') throw new Error(s.error ?? 'فشل الحذف');
        if (s.state === 'none') throw new Error('لم يكتمل الحذف، أعد المحاولة');
        if (Date.now() - started > 600_000) throw new Error('الحذف ما زال جاريًا، حدّث الصفحة بعد قليل وتحقق من القائمة');
      }
      setNote(null);
      await onDeleted();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card soft" style={{ marginBottom: 12 }}>
      <ErrorBox error={error} />
      <div className="notice">
        <div>
          <strong>بيانات المنشأة</strong>
          <div className="small muted">
            ملف ZIP فيه ملف Excel (CSV) لكل جدول والشعار وصور المنتجات، دون كلمات المرور ومفاتيح الربط. يُسجَّل التصدير في سجل تدقيق المنشأة.
          </div>
          <div className="small">{last === undefined ? '' : last ? `آخر تصدير: ${fmtDate(last.at)} · ${last.by ?? ''}${last.meta?.rows != null ? ` · ${last.meta.rows.toLocaleString('en-US')} سجل` : ''}` : 'لم تُصدَّر بياناتها من قبل.'}</div>
          {note && <div className="small pos">{note}</div>}
        </div>
        <div className="row-actions">
          <button className="btn" disabled={busy} onClick={exportAll}>تصدير كل البيانات</button>
          {company.isDemo && <button className="btn danger" disabled={busy} onClick={() => setConfirmName('')}>حذف الشركة التجريبية</button>}
        </div>
      </div>
      {confirmName != null && (
        <div className="card soft mt">
          <p style={{ marginTop: 0 }}>
            <strong className="neg">حذف نهائي لا يمكن التراجع عنه.</strong> تُحذف كل بيانات «{company.name}»: الفروع والمنيو والطلبات والمخزون والمستخدمون والصور.
            يبقى طلب الديمو في تبويب «الديمو» مع ملاحظة بالحذف.
          </p>
          <label>اكتب اسم المنشأة للتأكيد<input value={confirmName} onChange={(e) => setConfirmName(e.target.value)} placeholder={company.name} /></label>
          <div className="row-actions mt">
            <button className="btn danger" disabled={busy || confirmName.trim() !== company.name.trim()} onClick={purge}>{busy ? 'جارٍ الحذف…' : 'حذف نهائي'}</button>
            <button className="btn" onClick={() => setConfirmName(null)}>إلغاء</button>
          </div>
        </div>
      )}
    </div>
  );
}

interface FeatureState {
  catalog: { key: string; label: string }[];
  plan: { code: string | null; name: string | null; features: string[] };
  overrides: { feature: string; mode: 'ADD' | 'REMOVE'; expiresAt: string | null; note: string | null; by: string; updatedAt: string; active: boolean }[];
  effective: string[];
}
type Row = { mode: '' | 'ADD' | 'REMOVE'; expiresAt: string; note: string };

/**
 * خصائص منشأة فوق باقتها: لكل خاصية «حسب الباقة» أو «تفعيل إضافي» (لما ليس في الباقة) أو «إيقاف» (لما فيها)،
 * مع تاريخ انتهاء اختياري يعود بعده الوضع حسب الباقة تلقائيًا.
 */
function FeaturesModal({ company, onClose, onSaved }: { company: PCompany; onClose: () => void; onSaved: () => Promise<void> | void }) {
  const [st, setSt] = useState<FeatureState | null>(null);
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const apply = (s: FeatureState) => {
    setSt(s);
    setRows(Object.fromEntries(s.catalog.map((f) => {
      const o = s.overrides.find((x) => x.feature === f.key && x.active);
      return [f.key, { mode: o?.mode ?? '', expiresAt: o?.expiresAt?.slice(0, 10) ?? '', note: o?.note ?? '' }];
    })));
  };
  useEffect(() => { papi<FeatureState>(`/companies/${company.id}/features`).then(apply).catch((e) => setError(e.message)); }, [company.id]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const overrides = Object.entries(rows).filter(([, r]) => r.mode).map(([feature, r]) => ({
        feature, mode: r.mode,
        // نهاية اليوم المختار بتوقيت الرياض
        expiresAt: r.expiresAt ? new Date(`${r.expiresAt}T23:59:59+03:00`).toISOString() : null,
        note: r.note.trim() || undefined,
      }));
      apply(await papi<FeatureState>(`/companies/${company.id}/features`, { method: 'PUT', body: JSON.stringify({ overrides }) }));
      await onSaved();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const inPlan = (k: string) => !!st?.plan.features.includes(k);
  const effective = (k: string) => {
    const r = rows[k];
    if (r?.mode === 'ADD') return true;
    if (r?.mode === 'REMOVE') return false;
    return inPlan(k);
  };

  return (
    <Modal size="wide" title={`خصائص ${company.name}`} onClose={onClose}
      footer={<><ErrorBox error={error} /><button className="btn" onClick={onClose}>إلغاء</button><button className="btn primary" disabled={busy || !st} onClick={save}>حفظ</button></>}>
      {!st ? <div className="empty">جارٍ التحميل…</div> : (
        <>
          <p className="muted small" style={{ marginTop: 0 }}>
            الباقة: <strong>{st.plan.name ?? 'بدون باقة (كل الخصائص)'}</strong>. فعّل خاصية ليست في الباقة، أو أوقف خاصية منها، لهذه المنشأة وحدها.
            بعد تاريخ الانتهاء يعود الوضع حسب الباقة تلقائيًا. إيقاف خاصية يخفي شاشاتها ولا يحذف بياناتها. كل تعديل يُسجَّل في سجل تدقيق المنشأة.
          </p>
          <table>
            <thead><tr><th>الخاصية</th><th>في الباقة</th><th>الاستثناء</th><th>ينتهي في (اختياري)</th><th>ملاحظة</th><th>الحالة الفعلية</th></tr></thead>
            <tbody>
              {st.catalog.map((f) => {
                const r = rows[f.key] ?? { mode: '', expiresAt: '', note: '' };
                const set = (patch: Partial<Row>) => setRows({ ...rows, [f.key]: { ...r, ...patch } });
                const on = effective(f.key);
                return (
                  <tr key={f.key}>
                    <td>{f.label}</td>
                    <td>{inPlan(f.key) ? <span className="pos">✓</span> : <span className="faint">—</span>}</td>
                    <td>
                      <select value={r.mode} onChange={(e) => set({ mode: e.target.value as Row['mode'], ...(e.target.value ? {} : { expiresAt: '', note: '' }) })}>
                        <option value="">حسب الباقة</option>
                        {inPlan(f.key) ? <option value="REMOVE">إيقاف لهذه المنشأة</option> : <option value="ADD">تفعيل إضافي</option>}
                      </select>
                    </td>
                    <td><input type="date" disabled={!r.mode} value={r.expiresAt} min={new Date(Date.now() + 3 * 3600_000 + 86400_000).toISOString().slice(0, 10)} onChange={(e) => set({ expiresAt: e.target.value })} /></td>
                    <td><input disabled={!r.mode} value={r.note} maxLength={200} onChange={(e) => set({ note: e.target.value })} placeholder={r.mode === 'ADD' ? 'مثل: تجربة 30 يومًا' : ''} /></td>
                    <td>{on ? <span className="badge b-ok">مفعّلة</span> : <span className="badge b-wait">غير مفعّلة</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {st.overrides.some((o) => !o.active) && (
            <p className="faint small">استثناءات منتهية: {st.overrides.filter((o) => !o.active).map((o) => `${st.catalog.find((c) => c.key === o.feature)?.label ?? o.feature} (انتهت ${o.expiresAt?.slice(0, 10)})`).join('، ')}</p>
          )}
        </>
      )}
    </Modal>
  );
}
