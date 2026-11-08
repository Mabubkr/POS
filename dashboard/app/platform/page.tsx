'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ErrorBox, ExportMenu, Modal } from '../../components/Shell';
import Icon from '../../components/Icon';
import { sar } from '../../lib/api';
import { PCompany, papi, platformLogout, platformToken, ppost, pput, strongPassword } from '../../lib/platform';

const today = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const daysLeft = (d: string | null) => (d ? Math.ceil((Date.parse(d) - Date.now()) / 86400_000) : null);
const ago = (d: string | null) => {
  if (!d) return 'لا مبيعات';
  const m = Math.round((Date.now() - Date.parse(d)) / 60000);
  if (m < 60) return `قبل ${m} د`;
  if (m < 1440) return `قبل ${Math.round(m / 60)} س`;
  return `قبل ${Math.round(m / 1440)} يوم`;
};

interface CreateForm {
  name: string; nameEn: string; vatNumber: string; crNumber: string; branchName: string;
  adminName: string; adminEmail: string; adminPassword: string;
  plan: string; maxBranches: string; maxDevices: string; subscriptionEndsAt: string; platformNotes: string;
}
interface EditForm { id: string; name: string; plan: string; maxBranches: string; maxDevices: string; subscriptionEndsAt: string; platformNotes: string }

const toNum = (v: string) => (v.trim() ? Number(v) : null);

export default function PlatformPage() {
  const router = useRouter();
  const [me, setMe] = useState<{ name: string; email: string } | null>(null);
  const [list, setList] = useState<PCompany[]>([]);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<'' | 'ACTIVE' | 'SUSPENDED' | 'EXPIRING'>('');
  const [create, setCreate] = useState<CreateForm | null>(null);
  const [edit, setEdit] = useState<EditForm | null>(null);
  const [reset, setReset] = useState<{ c: PCompany; password: string; done?: string } | null>(null);
  const [created, setCreated] = useState<{ name: string; email: string; password: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setList(await papi<PCompany[]>('/companies'));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    document.title = 'إدارة المنصة';
    if (!platformToken()) { router.replace('/platform/login'); return; }
    papi<{ name: string; email: string }>('/me').then(setMe).catch(() => undefined);
    load();
  }, [load, router]);

  const shown = useMemo(() => list.filter((c) => {
    if (q && !`${c.name} ${c.nameEn ?? ''} ${c.owner?.email ?? ''} ${c.vatNumber ?? ''}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (status === 'EXPIRING') { const d = daysLeft(c.subscriptionEndsAt); return d !== null && d <= 14; }
    return !status || c.status === status;
  }), [list, q, status]);

  const totals = useMemo(() => ({
    active: list.filter((c) => c.status === 'ACTIVE').length,
    suspended: list.filter((c) => c.status === 'SUSPENDED').length,
    devices: list.reduce((s, c) => s + c.devices.active, 0),
    online: list.reduce((s, c) => s + c.devices.online, 0),
    orders: list.reduce((s, c) => s + c.orders30, 0),
    sales: list.reduce((s, c) => s + c.sales30, 0),
    expiring: list.filter((c) => { const d = daysLeft(c.subscriptionEndsAt); return d !== null && d <= 14; }).length,
  }), [list]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const submitCreate = () => create && run(async () => {
    await ppost('/companies', {
      name: create.name, nameEn: create.nameEn || undefined, vatNumber: create.vatNumber || undefined, crNumber: create.crNumber || undefined,
      branchName: create.branchName || undefined, adminName: create.adminName, adminEmail: create.adminEmail, adminPassword: create.adminPassword,
      plan: create.plan || undefined, maxBranches: toNum(create.maxBranches) ?? undefined, maxDevices: toNum(create.maxDevices) ?? undefined,
      subscriptionEndsAt: create.subscriptionEndsAt || undefined, platformNotes: create.platformNotes || undefined,
    });
    setCreated({ name: create.name, email: create.adminEmail, password: create.adminPassword });
    setCreate(null);
    await load();
  });

  const submitEdit = () => edit && run(async () => {
    await pput(`/companies/${edit.id}`, {
      name: edit.name, plan: edit.plan || null, maxBranches: toNum(edit.maxBranches), maxDevices: toNum(edit.maxDevices),
      subscriptionEndsAt: edit.subscriptionEndsAt || null, platformNotes: edit.platformNotes || null,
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

  const limit = (n: number, max: number | null) => (
    <span className={max != null && n >= max ? 'neg' : ''}>{n}{max != null ? <span className="faint"> / {max}</span> : ''}</span>
  );

  return (
    <div className="platform">
      <header className="platform-head">
        <div className="platform-brand">
          <span className="brand-logo mark" aria-hidden>⌂</span>
          <div><strong>إدارة المنصة</strong><div className="small faint">الشركات المشتركة في النظام</div></div>
        </div>
        <div className="actions">
          <ExportMenu getRoot={() => document.querySelector<HTMLElement>('.platform-body')} title="الشركات المشتركة" />
          <button className="btn primary" onClick={() => setCreate({
            name: '', nameEn: '', vatNumber: '', crNumber: '', branchName: '', adminName: '', adminEmail: '', adminPassword: strongPassword(),
            plan: '', maxBranches: '', maxDevices: '', subscriptionEndsAt: '', platformNotes: '',
          })}>+ منشأة جديدة</button>
          <span className="small muted">{me?.email}</span>
          <button className="btn ghost small icon" title="تسجيل الخروج" aria-label="تسجيل الخروج" onClick={platformLogout}><Icon name="logout" /></button>
        </div>
      </header>

      <main className="platform-body">
        <ErrorBox error={create || edit || reset ? null : error} />
        <section className="kpis">
          <div className="kpi"><div className="kpi-label">شركات نشطة</div><div className="kpi-value">{totals.active}</div>{totals.suspended > 0 && <div className="kpi-sub">{totals.suspended} موقوفة</div>}</div>
          <div className="kpi"><div className="kpi-label">أجهزة كاشير نشطة</div><div className="kpi-value">{totals.devices}</div><div className="kpi-sub">{totals.online} متصلة الآن</div></div>
          <div className="kpi"><div className="kpi-label">طلبات آخر 30 يومًا</div><div className="kpi-value">{totals.orders.toLocaleString('en-US')}</div></div>
          <div className="kpi"><div className="kpi-label">مبيعات آخر 30 يومًا (كل الشركات)</div><div className="kpi-value">{sar(totals.sales)}</div></div>
          <div className={`kpi ${totals.expiring ? 'warn' : ''}`}><div className="kpi-label">اشتراكات تنتهي خلال 14 يومًا</div><div className="kpi-value">{totals.expiring}</div></div>
        </section>

        <div className="toolbar mt">
          <input placeholder="بحث بالاسم أو البريد أو الرقم الضريبي" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 280 }} />
          <div className="seg">
            {([['', 'الكل'], ['ACTIVE', 'نشطة'], ['SUSPENDED', 'موقوفة'], ['EXPIRING', 'تنتهي قريبًا']] as const).map(([v, l]) => (
              <button key={v} className={`btn small ${status === v ? 'on' : ''}`} onClick={() => setStatus(v)}>{l}</button>
            ))}
          </div>
        </div>

        <div className="card">
          <table>
            <thead><tr>
              <th>المنشأة</th><th>الحالة</th><th>الباقة</th><th>الفروع</th><th>أجهزة الكاشير</th><th>المستخدمون</th>
              <th>طلبات 30 يومًا</th><th>مبيعات 30 يومًا</th><th>آخر بيع</th><th>نهاية الاشتراك</th><th></th>
            </tr></thead>
            <tbody>
              {shown.map((c) => {
                const d = daysLeft(c.subscriptionEndsAt);
                return (
                  <tr key={c.id} className={c.status === 'SUSPENDED' ? 'dim' : ''}>
                    <td>
                      <strong>{c.name}</strong>
                      <div className="faint small" dir="ltr" style={{ textAlign: 'start' }}>{c.owner?.email ?? 'بدون مدير'}</div>
                    </td>
                    <td>{c.status === 'ACTIVE' ? <span className="badge b-ok">نشطة</span> : <span className="badge b-err">موقوفة</span>}</td>
                    <td className="small">{c.plan ?? <span className="faint">—</span>}</td>
                    <td>{limit(c.branches, c.maxBranches)}</td>
                    <td>{limit(c.devices.active, c.maxDevices)}{c.devices.online > 0 && <div className="small pos">● {c.devices.online} متصل</div>}</td>
                    <td>{c.users}</td>
                    <td>{c.orders30.toLocaleString('en-US')}</td>
                    <td className="nowrap">{sar(c.sales30)}</td>
                    <td className="small nowrap">{ago(c.lastOrderAt)}</td>
                    <td className="small nowrap">
                      {c.subscriptionEndsAt
                        ? <span className={d! < 0 ? 'neg' : d! <= 14 ? 'warn-text' : ''}>{c.subscriptionEndsAt.slice(0, 10)}{d! < 0 ? ' (منتهٍ)' : d! <= 14 ? ` (${d} يوم)` : ''}</span>
                        : <span className="faint">مفتوح</span>}
                    </td>
                    <td className="row-actions">
                      <button className="btn small" onClick={() => setEdit({
                        id: c.id, name: c.name, plan: c.plan ?? '', maxBranches: c.maxBranches?.toString() ?? '', maxDevices: c.maxDevices?.toString() ?? '',
                        subscriptionEndsAt: c.subscriptionEndsAt?.slice(0, 10) ?? '', platformNotes: c.platformNotes ?? '',
                      })}>تعديل</button>
                      <button className="btn small" disabled={!c.owner} onClick={() => setReset({ c, password: strongPassword() })}>كلمة مرور المدير</button>
                      <button className={`btn small ${c.status === 'ACTIVE' ? 'ghost' : 'primary'}`} disabled={busy} onClick={() => toggle(c)}>
                        {c.status === 'ACTIVE' ? 'إيقاف' : 'تفعيل'}
                      </button>
                    </td>
                  </tr>
                );
              })}
              {!shown.length && <tr><td colSpan={11} className="empty">{list.length ? 'لا توجد نتائج' : 'لا توجد شركات بعد — أضف أول منشأة بزر "+ منشأة جديدة"'}</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="faint small">الإيقاف لا يحذف أي بيانات: يمنع دخول لوحة التحكم ومزامنة الأجهزة، والكاشير يستمر في البيع دون اتصال حتى إعادة التفعيل.</p>
      </main>

      {create && (
        <Modal size="wide" title="منشأة جديدة" onClose={() => setCreate(null)}
          footer={<><ErrorBox error={error} /><button className="btn" onClick={() => setCreate(null)}>إلغاء</button>
            <button className="btn primary" disabled={busy || !create.name || !create.adminName || !create.adminEmail || create.adminPassword.length < 10} onClick={submitCreate}>إنشاء المنشأة</button></>}>
          <h3 style={{ marginTop: 0 }}>بيانات المنشأة</h3>
          <div className="row-4">
            <label>الاسم *<input value={create.name} onChange={(e) => setCreate({ ...create, name: e.target.value })} placeholder="مطاعم …" /></label>
            <label>الاسم بالإنجليزية<input dir="ltr" value={create.nameEn} onChange={(e) => setCreate({ ...create, nameEn: e.target.value })} /></label>
            <label>الرقم الضريبي<input dir="ltr" inputMode="numeric" maxLength={15} value={create.vatNumber} onChange={(e) => setCreate({ ...create, vatNumber: e.target.value })} placeholder="3xxxxxxxxxxxxx3" /></label>
            <label>السجل التجاري<input dir="ltr" value={create.crNumber} onChange={(e) => setCreate({ ...create, crNumber: e.target.value })} /></label>
          </div>
          <label className="mt">اسم الفرع الأول<input value={create.branchName} onChange={(e) => setCreate({ ...create, branchName: e.target.value })} placeholder="الفرع الرئيسي" /></label>

          <h3>مدير المنشأة (أول دخول للوحة التحكم)</h3>
          <div className="row-3">
            <label>الاسم *<input value={create.adminName} onChange={(e) => setCreate({ ...create, adminName: e.target.value })} /></label>
            <label>البريد الإلكتروني *<input dir="ltr" type="email" value={create.adminEmail} onChange={(e) => setCreate({ ...create, adminEmail: e.target.value })} /></label>
            <label>كلمة المرور * (10 أحرف على الأقل)
              <div className="unit-select">
                <input dir="ltr" value={create.adminPassword} onChange={(e) => setCreate({ ...create, adminPassword: e.target.value })} />
                <button type="button" className="btn small" onClick={() => setCreate({ ...create, adminPassword: strongPassword() })}>توليد</button>
              </div>
            </label>
          </div>

          <h3>الباقة والحدود</h3>
          <div className="row-4">
            <label>اسم الباقة<input value={create.plan} onChange={(e) => setCreate({ ...create, plan: e.target.value })} placeholder="أساسية / احترافية" /></label>
            <label>أقصى عدد فروع<input dir="ltr" inputMode="numeric" value={create.maxBranches} onChange={(e) => setCreate({ ...create, maxBranches: e.target.value })} placeholder="بلا حد" /></label>
            <label>أقصى أجهزة كاشير<input dir="ltr" inputMode="numeric" value={create.maxDevices} onChange={(e) => setCreate({ ...create, maxDevices: e.target.value })} placeholder="بلا حد" /></label>
            <label>نهاية الاشتراك<input type="date" min={today()} value={create.subscriptionEndsAt} onChange={(e) => setCreate({ ...create, subscriptionEndsAt: e.target.value })} /></label>
          </div>
          <label className="mt">ملاحظات داخلية<input value={create.platformNotes} onChange={(e) => setCreate({ ...create, platformNotes: e.target.value })} placeholder="لا يراها العميل" /></label>
          <p className="muted small">تُنشأ المنشأة بفرع واحد ودوري "مدير النظام" و"كاشير". الفوترة الإلكترونية تبدأ موقوفة حتى يربطها العميل من لوحته.</p>
        </Modal>
      )}

      {created && (
        <Modal title="تم إنشاء المنشأة" onClose={() => setCreated(null)} footer={<button className="btn primary" onClick={() => setCreated(null)}>تم</button>}>
          <p>أرسل بيانات الدخول هذه لمدير <strong>{created.name}</strong> بطريقة آمنة، واطلب منه تغيير كلمة المرور بعد أول دخول:</p>
          <div className="secret">
            <div><span className="muted small">رابط الدخول</span><code>{typeof window !== 'undefined' ? `${window.location.origin}/login` : '/login'}</code></div>
            <div><span className="muted small">البريد</span><code>{created.email}</code></div>
            <div><span className="muted small">كلمة المرور</span><code>{created.password}</code></div>
          </div>
          <p className="warn-text small">لن تظهر كلمة المرور مرة أخرى.</p>
        </Modal>
      )}

      {edit && (
        <Modal title="تعديل المنشأة" onClose={() => setEdit(null)}
          footer={<><ErrorBox error={error} /><button className="btn" onClick={() => setEdit(null)}>إلغاء</button><button className="btn primary" disabled={busy} onClick={submitEdit}>حفظ</button></>}>
          <div className="fields">
            <label>الاسم<input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
            <div className="row-2">
              <label>اسم الباقة<input value={edit.plan} onChange={(e) => setEdit({ ...edit, plan: e.target.value })} /></label>
              <label>نهاية الاشتراك<input type="date" value={edit.subscriptionEndsAt} onChange={(e) => setEdit({ ...edit, subscriptionEndsAt: e.target.value })} /></label>
            </div>
            <div className="row-2">
              <label>أقصى عدد فروع (فارغ = بلا حد)<input dir="ltr" inputMode="numeric" value={edit.maxBranches} onChange={(e) => setEdit({ ...edit, maxBranches: e.target.value })} /></label>
              <label>أقصى أجهزة كاشير (فارغ = بلا حد)<input dir="ltr" inputMode="numeric" value={edit.maxDevices} onChange={(e) => setEdit({ ...edit, maxDevices: e.target.value })} /></label>
            </div>
            <label>ملاحظات داخلية<textarea rows={3} value={edit.platformNotes} onChange={(e) => setEdit({ ...edit, platformNotes: e.target.value })} /></label>
            <p className="muted small">تقليل الحدود لا يوقف الفروع أو الأجهزة الحالية؛ يمنع فقط إضافة الجديد فوق الحد.</p>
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
              <p>تم تعيين كلمة المرور الجديدة. أرسلها للمدير بطريقة آمنة:</p>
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
    </div>
  );
}
