'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import PromotionForm from '../../components/PromotionForm';
import { api, del, post, put, sar } from '../../lib/api';
import {
  offerText, PromoOptions, Promotion, PromoStat, PromoStatus, STATUS_CLASS, STATUS_LABEL, targetText, whenChips,
} from '../../lib/promotions';

type Filter = 'ALL' | PromoStatus;
const FILTERS: [Filter, string][] = [['ALL', 'الكل'], ['ACTIVE', 'ساري'], ['SCHEDULED', 'مجدول'], ['PAUSED', 'موقوف'], ['ENDED', 'منتهي']];

export default function PromotionsPage() {
  const [list, setList] = useState<Promotion[] | null>(null);
  const [options, setOptions] = useState<PromoOptions | null>(null);
  const [stats, setStats] = useState<Record<string, PromoStat>>({});
  const [filter, setFilter] = useState<Filter>('ALL');
  const [form, setForm] = useState<{ promo: Promotion | null } | null>(null);
  const [confirmDel, setConfirmDel] = useState<Promotion | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [l, o, s] = await Promise.all([
        api<Promotion[]>('/admin/promotions'),
        api<PromoOptions>('/admin/promotions/options'),
        api<{ items: PromoStat[] }>('/admin/promotions/stats?days=30'),
      ]);
      setList(l);
      setOptions(o);
      setStats(Object.fromEntries(s.items.map((x) => [x.id, x])));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { ALL: list?.length ?? 0 };
    for (const p of list ?? []) c[p.status] = (c[p.status] ?? 0) + 1;
    return c;
  }, [list]);
  const totals = useMemo(() => Object.values(stats).reduce((a, s) => ({ uses: a.uses + s.uses, amount: a.amount + s.amount }), { uses: 0, amount: 0 }), [stats]);
  const shown = (list ?? []).filter((p) => filter === 'ALL' || p.status === filter);

  async function act(id: string, fn: () => Promise<unknown>) {
    setBusy(id);
    setError(null);
    try { await fn(); await load(); } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  }

  return (
    <Shell title="العروض" actions={<button className="btn primary" disabled={!options} onClick={() => setForm({ promo: null })}>+ عرض جديد</button>}>
      <ErrorBox error={form || confirmDel ? null : error} />

      <p className="muted pr-intro">
        عروض تُطبَّق تلقائيًا في الكاشير (حتى بدون إنترنت) على أصناف أو فئات أو <strong>مقاسات</strong> محددة، في أيام وساعات وفروع تختارها.
        لكل صنف يُطبَّق أفضل عرض واحد فقط، والخصم اليدوي يُحسب بعدها.
      </p>

      <div className="kpis pr-kpis">
        <div className="kpi"><div className="kpi-label">عروض سارية الآن</div><div className="kpi-value">{counts.ACTIVE ?? 0}</div></div>
        <div className="kpi"><div className="kpi-label">مجدولة</div><div className="kpi-value">{counts.SCHEDULED ?? 0}</div></div>
        <div className="kpi"><div className="kpi-label">مرات الاستخدام (30 يومًا)</div><div className="kpi-value">{totals.uses.toLocaleString('en-US')}</div></div>
        <div className="kpi"><div className="kpi-label">إجمالي الخصم (30 يومًا)</div><div className="kpi-value">{sar(totals.amount)}</div></div>
      </div>

      <div className="toolbar pr-bar">
        <div className="seg">
          {FILTERS.map(([k, label]) => (
            <button key={k} className={`btn small ${filter === k ? 'on' : ''}`} onClick={() => setFilter(k)}>
              {label}{counts[k] ? <span className="pr-count">{counts[k]}</span> : null}
            </button>
          ))}
        </div>
      </div>

      {!list || !options ? (
        <div className="empty">جارٍ التحميل…</div>
      ) : shown.length === 0 ? (
        <div className="empty-state">
          <strong>{list.length ? 'لا توجد عروض بهذه الحالة' : 'لم تُنشئ أي عرض بعد'}</strong>
          <span className="muted">{list.length ? 'جرّب تغيير التصفية.' : 'ابدأ بعرض بسيط: مثلًا «خصم 20% على المقاس الصغير في العصر».'}</span>
          {!list.length && <button className="btn primary" onClick={() => setForm({ promo: null })}>+ أنشئ أول عرض</button>}
        </div>
      ) : (
        <div className="cards pr-cards">
          {shown.map((p) => {
            const st = stats[p.id];
            const chips = whenChips(p, options);
            return (
              <article key={p.id} className={`card pr-card ${p.status === 'ACTIVE' ? '' : 'dim'}`}>
                <div className="pr-top">
                  <div>
                    <h3>{p.name}</h3>
                    <div className="pr-offer">{offerText(p)}</div>
                  </div>
                  <span className={`badge ${STATUS_CLASS[p.status]}`}>{STATUS_LABEL[p.status]}</span>
                </div>
                <div className="pr-target">{targetText(p, options)}</div>
                {chips.length > 0 && <div className="chips">{chips.map((c) => <span key={c} className="chip">{c}</span>)}</div>}
                <div className="pr-stat">
                  {st ? <><strong>{st.uses.toLocaleString('en-US')}</strong> استخدام · خصم <strong>{sar(st.amount)}</strong> <span className="muted">(30 يومًا)</span></> : <span className="muted">لا استخدام في آخر 30 يومًا</span>}
                </div>
                <div className="pr-actions">
                  <label className="switch" title={p.isActive ? 'إيقاف العرض' : 'تفعيل العرض'}>
                    <input type="checkbox" checked={p.isActive} disabled={busy === p.id} onChange={(e) => act(p.id, () => put(`/admin/promotions/${p.id}/active`, { isActive: e.target.checked }))} />
                    {p.isActive ? 'مفعّل' : 'موقوف'}
                  </label>
                  <span className="pr-spacer" />
                  <button className="btn small" onClick={() => setForm({ promo: p })}>تعديل</button>
                  <button className="btn small" disabled={busy === p.id} onClick={() => act(p.id, () => post(`/admin/promotions/${p.id}/duplicate`, {}))}>نسخ</button>
                  <button className="btn small ghost" onClick={() => setConfirmDel(p)}>حذف</button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {form && options && (
        <PromotionForm promo={form.promo} options={options} onClose={() => setForm(null)} onSaved={() => { setForm(null); load(); }} />
      )}

      {confirmDel && (
        <Modal title="حذف العرض" onClose={() => setConfirmDel(null)}
          footer={<>
            <ErrorBox error={error} />
            <button className="btn" onClick={() => setConfirmDel(null)}>إلغاء</button>
            <button className="btn danger" onClick={async () => { await act(confirmDel.id, () => del(`/admin/promotions/${confirmDel.id}`)); setConfirmDel(null); }}>حذف نهائيًا</button>
          </>}>
          <p>سيتوقف تطبيق «{confirmDel.name}» في الكاشير عند المزامنة التالية. الطلبات السابقة تحتفظ باسم العرض وقيمته في التقارير.</p>
          <p className="muted small">لإيقاف مؤقت استخدم مفتاح «موقوف» بدل الحذف.</p>
        </Modal>
      )}
    </Shell>
  );
}
