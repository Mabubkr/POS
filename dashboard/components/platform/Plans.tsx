'use client';

import { useCallback, useEffect, useState } from 'react';
import { ErrorBox, Modal } from '../Shell';
import { sar } from '../../lib/api';
import { PFeature, PMe, PPlan, canDo, papi, ppost, pput } from '../../lib/platform';
import { arDays } from '../../lib/arabic';

interface Form {
  isNew: boolean; code: string; name: string; description: string; price: string;
  maxBranches: string; maxDevices: string; maxUsers: string; features: string[]; isTrial: boolean; trialDays: string; sort: string;
}
const num = (v: string) => (v.trim() ? Number(v) : null);
const lim = (n: number | null) => (n == null ? 'بلا حد' : n.toLocaleString('en-US'));

export default function Plans({ me }: { me: PMe }) {
  const [plans, setPlans] = useState<PPlan[]>([]);
  const [features, setFeatures] = useState<PFeature[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const manage = canDo(me, 'plans.manage');

  const load = useCallback(() => papi<{ plans: PPlan[]; features: PFeature[] }>('/plans')
    .then((r) => { setPlans(r.plans); setFeatures(r.features); }).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const save = () => form && run(async () => {
    await pput(`/plans/${form.code.trim()}`, {
      name: form.name, description: form.description || undefined, priceMonthly: form.price.trim() ? Math.round(Number(form.price) * 100) : null,
      maxBranches: num(form.maxBranches), maxDevices: num(form.maxDevices), maxUsers: num(form.maxUsers),
      features: form.features, isTrial: form.isTrial, trialDays: form.isTrial ? num(form.trialDays) : null, sort: Number(form.sort) || 100,
    });
    setForm(null);
    await load();
  });

  const archive = (p: PPlan) => run(async () => { await ppost(`/plans/${p.code}/archive`, { archived: !p.archived }); await load(); });
  const applyLimits = (p: PPlan) => {
    if (!confirm(`نسخ حدود باقة "${p.name}" إلى ${p.companies} شركة عليها؟\nأي حدود خاصة عُدّلت لشركة منها ستُستبدل.`)) return;
    run(async () => { const r = await ppost<{ changed: number }>(`/plans/${p.code}/apply-limits`, {}); setMsg(`تم تحديث حدود ${r.changed} شركة`); await load(); });
  };

  const edit = (p?: PPlan) => setForm(p ? {
    isNew: false, code: p.code, name: p.name, description: p.description ?? '', price: p.priceMonthly != null ? String(p.priceMonthly / 100) : '',
    maxBranches: p.maxBranches?.toString() ?? '', maxDevices: p.maxDevices?.toString() ?? '', maxUsers: p.maxUsers?.toString() ?? '',
    features: p.features, isTrial: p.isTrial, trialDays: p.trialDays?.toString() ?? '14', sort: String(p.sort),
  } : { isNew: true, code: '', name: '', description: '', price: '', maxBranches: '', maxDevices: '', maxUsers: '', features: [], isTrial: false, trialDays: '14', sort: '50' });

  return (
    <>
      <ErrorBox error={form ? null : error} />
      {msg && <div className="ok-box">{msg}</div>}
      <div className="toolbar">
        <p className="muted" style={{ margin: 0, flex: 1 }}>
          الباقة تحدد الخصائص المتاحة للشركة وحدودها الافتراضية. الشاشات الأساسية (البيع، المنيو، الفروع، الموظفون، التقارير، الإقفال) متاحة في كل الباقات.
        </p>
        {manage && <button className="btn primary" onClick={() => edit()}>+ باقة جديدة</button>}
      </div>
      <div className="plan-grid">
        {plans.map((p) => (
          <section key={p.code} className={`card plan-card ${p.archived ? 'dim' : ''}`}>
            <div className="card-head">
              <div>
                <h2>{p.name} {p.isTrial && <span className="badge b-warn">تجريبية{p.trialDays != null ? ` · ${arDays(p.trialDays)}` : ''}</span>}{p.archived && <span className="badge b-wait">مؤرشفة</span>}</h2>
                <div className="card-sub" dir="ltr" style={{ textAlign: 'end' }}>{p.code}</div>
              </div>
              <div className="plan-price">{p.priceMonthly != null ? <>{sar(p.priceMonthly)}<small> / شهر</small></> : <span className="faint small">السعر حسب الاتفاق</span>}</div>
            </div>
            {p.description && <p className="muted small">{p.description}</p>}
            <dl className="facts compact">
              <dt>الفروع</dt><dd>{lim(p.maxBranches)}</dd>
              <dt>أجهزة الكاشير</dt><dd>{lim(p.maxDevices)}</dd>
              <dt>مستخدمو اللوحة</dt><dd>{lim(p.maxUsers)}</dd>
            </dl>
            <ul className="feature-list">
              {features.map((f) => {
                const on = p.features.includes(f.key);
                return <li key={f.key} className={on ? 'on' : 'off'}><span aria-hidden>{on ? '✓' : '—'}</span> {f.label}</li>;
              })}
            </ul>
            <div className="plan-foot">
              <span className="small muted">{p.companies} شركة</span>
              {manage && (
                <span className="row-actions">
                  <button className="btn small" onClick={() => edit(p)}>تعديل</button>
                  {p.companies > 0 && <button className="btn small" disabled={busy} onClick={() => applyLimits(p)}>تطبيق الحدود</button>}
                  <button className="btn small ghost" disabled={busy} onClick={() => archive(p)}>{p.archived ? 'استرجاع' : 'أرشفة'}</button>
                </span>
              )}
            </div>
          </section>
        ))}
      </div>

      {form && (
        <Modal title={form.isNew ? 'باقة جديدة' : `تعديل باقة "${form.name}"`} onClose={() => setForm(null)}
          footer={<><ErrorBox error={error} /><button className="btn" onClick={() => setForm(null)}>إلغاء</button>
            <button className="btn primary" disabled={busy || form.name.trim().length < 2 || !/^[a-z0-9-]{2,30}$/.test(form.code)} onClick={save}>حفظ</button></>}>
          <div className="fields">
            <div className="row-2">
              <label>اسم الباقة *<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="احترافية" /></label>
              <label>الرمز * (إنجليزي صغير)<input dir="ltr" disabled={!form.isNew} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })} placeholder="pro" /></label>
            </div>
            <label>الوصف<input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
            <div className="row-4">
              <label>السعر الشهري (ر.س)<input dir="ltr" inputMode="decimal" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} placeholder="حسب الاتفاق" /></label>
              <label>أقصى فروع<input dir="ltr" inputMode="numeric" value={form.maxBranches} onChange={(e) => setForm({ ...form, maxBranches: e.target.value })} placeholder="بلا حد" /></label>
              <label>أقصى أجهزة<input dir="ltr" inputMode="numeric" value={form.maxDevices} onChange={(e) => setForm({ ...form, maxDevices: e.target.value })} placeholder="بلا حد" /></label>
              <label>أقصى مستخدمين<input dir="ltr" inputMode="numeric" value={form.maxUsers} onChange={(e) => setForm({ ...form, maxUsers: e.target.value })} placeholder="بلا حد" /></label>
            </div>
            <fieldset className="feature-pick">
              <legend>الخصائص المشمولة</legend>
              {features.map((f) => (
                <label key={f.key} className="check">
                  <input type="checkbox" checked={form.features.includes(f.key)}
                    onChange={(e) => setForm({ ...form, features: e.target.checked ? [...form.features, f.key] : form.features.filter((x) => x !== f.key) })} />
                  {f.label}
                </label>
              ))}
            </fieldset>
            <div className="row-2">
              <label className="check"><input type="checkbox" checked={form.isTrial} onChange={(e) => setForm({ ...form, isTrial: e.target.checked })} /> باقة تجريبية (تُستخدم لرابط الديمو)</label>
              {form.isTrial && <label>مدة التجربة (أيام)<input dir="ltr" inputMode="numeric" value={form.trialDays} onChange={(e) => setForm({ ...form, trialDays: e.target.value })} /></label>}
            </div>
            <label>ترتيب العرض<input dir="ltr" inputMode="numeric" value={form.sort} onChange={(e) => setForm({ ...form, sort: e.target.value })} /></label>
            <p className="muted small">تغيير الخصائص يسري على شركات الباقة خلال 30 ثانية. الحدود لا تُنسخ للشركات الحالية إلا بزر «تطبيق الحدود».</p>
          </div>
        </Modal>
      )}
    </>
  );
}
