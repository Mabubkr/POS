'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ErrorBox, ExportMenu, Modal } from '../Shell';
import Icon from '../Icon';
import { PMe, ago, daysLeft, fmtDate, papi, ppost, pput } from '../../lib/platform';
import { arDays } from '../../lib/arabic';

interface Req {
  id: string; companyName: string; fullName: string; phone: string; email: string; city: string | null; businessType: string | null;
  branches: number | null; notes: string | null; source: string | null; status: string; salesNotes: string | null; ownerAdminId: string | null;
  owner: string | null; seedState: string; seedError: string | null; lastContactAt: string | null; createdAt: string; lastLoginAt: string | null;
  company: { id: string; status: string; isDemo: boolean; subscriptionEndsAt: string | null } | null;
}
const STATUS: Record<string, [string, string]> = {
  NEW: ['جديد', 'b-warn'], CONTACTED: ['تم التواصل', 'b-wait'], CONVERTED: ['أصبح عميلًا', 'b-ok'], LOST: ['لم يكمل', 'b-err'],
};
const TYPE: Record<string, string> = { COFFEE: 'مقهى', RESTAURANT: 'مطعم', SWEETS: 'حلويات', RETAIL: 'تجزئة', OTHER: 'أخرى' };
const wa = (phone: string) => `https://wa.me/966${phone.replace(/^0/, '')}`;

export default function Demo({ me, onChange }: { me: PMe; onChange: () => void }) {
  const [list, setList] = useState<Req[]>([]);
  const [team, setTeam] = useState<{ id: string; name: string }[]>([]);
  const [trialDays, setTrialDays] = useState(14);
  const [filter, setFilter] = useState<'' | 'NEW' | 'CONTACTED' | 'CONVERTED' | 'LOST' | 'MINE'>('');
  const [open, setOpen] = useState<Req | null>(null);
  const [notes, setNotes] = useState('');
  const [ref, setRef] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await papi<{ requests: Req[]; team: { id: string; name: string }[]; trialDays: number }>('/demo');
      setList(r.requests);
      setTeam(r.team);
      setTrialDays(r.trialDays);
      return r.requests;
    } catch (e) {
      setError((e as Error).message);
      return [];
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const myId = team.find((t) => t.name === me.name)?.id;
  const shown = useMemo(() => list.filter((r) => !filter || (filter === 'MINE' ? r.ownerAdminId === myId : r.status === filter)), [list, filter, myId]);
  const counts = useMemo(() => Object.fromEntries(Object.keys(STATUS).map((k) => [k, list.filter((r) => r.status === k).length])), [list]);
  const link = typeof window !== 'undefined' ? `${window.location.origin}/demo${ref.trim() ? `?ref=${encodeURIComponent(ref.trim())}` : ''}` : '/demo';

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      const fresh = await load();
      if (open) setOpen(fresh.find((r) => r.id === open.id) ?? null);
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const update = (r: Req, body: object) => act(() => pput(`/demo/${r.id}`, body));

  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* المتصفح منع النسخ */ }
  };

  return (
    <>
      <ErrorBox error={open ? null : error} />
      <section className="card share-card">
        <div>
          <h2 style={{ marginBottom: 4 }}><Icon name="link" size={18} /> رابط الديمو للمشاركة</h2>
          <p className="muted small" style={{ margin: 0 }}>
            من يفتح الرابط يسجل بياناته، فتُفتح له شركة تجريبية بقائمة مقهى ومبيعات ومشتريات 3 أسابيع، لمدة {arDays(trialDays)}. أضف رمز مصدر لتعرف من أين جاء (مثل اسم المندوب أو الحملة).
          </p>
        </div>
        <div className="share-row">
          <input dir="ltr" readOnly value={link} onFocus={(e) => e.target.select()} />
          <input placeholder="رمز المصدر (اختياري)" value={ref} onChange={(e) => setRef(e.target.value.replace(/\s/g, '-'))} style={{ maxWidth: 180 }} />
          <button className="btn primary" onClick={copy}><Icon name="copy" size={16} /> {copied ? 'تم النسخ' : 'نسخ'}</button>
          <a className="btn" href={link} target="_blank" rel="noreferrer">فتح</a>
        </div>
      </section>

      <div className="toolbar mt">
        <div className="seg">
          <button className={`btn small ${filter === '' ? 'on' : ''}`} onClick={() => setFilter('')}>الكل ({list.length})</button>
          {Object.entries(STATUS).map(([k, [l]]) => <button key={k} className={`btn small ${filter === k ? 'on' : ''}`} onClick={() => setFilter(k as typeof filter)}>{l} ({counts[k] ?? 0})</button>)}
          {myId && <button className={`btn small ${filter === 'MINE' ? 'on' : ''}`} onClick={() => setFilter('MINE')}>المسندة لي</button>}
        </div>
        <div style={{ marginInlineStart: 'auto' }}><ExportMenu getRoot={() => document.querySelector<HTMLElement>('.demo-table')} title="طلبات الديمو" /></div>
      </div>

      <div className="card demo-table">
        <table>
          <thead><tr><th>المنشأة</th><th>صاحب الطلب</th><th>النشاط</th><th>الحالة</th><th>استخدم الديمو</th><th>التجربة</th><th>المسؤول</th><th>وصل</th><th></th></tr></thead>
          <tbody>
            {shown.map((r) => {
              const d = daysLeft(r.company?.subscriptionEndsAt ?? null);
              return (
                <tr key={r.id}>
                  <td><button className="link-btn" onClick={() => { setOpen(r); setNotes(r.salesNotes ?? ''); }}><strong>{r.companyName}</strong></button>
                    {r.source && <div className="faint small">المصدر: {r.source}</div>}</td>
                  <td>{r.fullName}<div className="small" dir="ltr" style={{ textAlign: 'start' }}><a href={wa(r.phone)} target="_blank" rel="noreferrer">{r.phone}</a></div></td>
                  <td className="small">{[r.businessType && TYPE[r.businessType], r.city, r.branches && `${r.branches} فرع`].filter(Boolean).join(' · ') || '—'}</td>
                  <td><span className={`badge ${STATUS[r.status]?.[1]}`}>{STATUS[r.status]?.[0] ?? r.status}</span>
                    {r.seedState === 'FAILED' && <div className="small neg">تعذّر تجهيز البيانات</div>}
                    {r.seedState === 'PENDING' && <div className="small faint">يُجهَّز…</div>}</td>
                  <td className="small">{ago(r.lastLoginAt, 'لم يدخل')}</td>
                  <td className="small">{d == null ? '—' : d < 0 ? <span className="neg">انتهت</span> : <span className={d <= 3 ? 'warn-text' : ''}>{arDays(d)}</span>}</td>
                  <td className="small">{r.owner ?? <span className="faint">—</span>}</td>
                  <td className="small nowrap">{ago(r.createdAt)}</td>
                  <td className="row-actions"><button className="btn small" onClick={() => { setOpen(r); setNotes(r.salesNotes ?? ''); }}>متابعة</button></td>
                </tr>
              );
            })}
            {!shown.length && <tr><td colSpan={9} className="empty">{list.length ? 'لا توجد طلبات بهذا التصنيف' : 'لا طلبات بعد — شارك الرابط أعلاه'}</td></tr>}
          </tbody>
        </table>
      </div>

      {open && (
        <Modal size="wide" title={open.companyName} onClose={() => setOpen(null)}>
          <ErrorBox error={error} />
          <div className="row-2">
            <dl className="facts">
              <dt>الاسم</dt><dd>{open.fullName}</dd>
              <dt>الجوال</dt><dd dir="ltr" style={{ textAlign: 'start' }}><a href={wa(open.phone)} target="_blank" rel="noreferrer">{open.phone}</a> · <a href={`tel:${open.phone}`}>اتصال</a></dd>
              <dt>البريد</dt><dd dir="ltr" style={{ textAlign: 'start' }}><a href={`mailto:${open.email}`}>{open.email}</a></dd>
              <dt>النشاط</dt><dd>{[open.businessType && TYPE[open.businessType], open.city, open.branches && `${open.branches} فرع`].filter(Boolean).join(' · ') || '—'}</dd>
              <dt>وصل</dt><dd>{fmtDate(open.createdAt)}{open.source ? ` · المصدر ${open.source}` : ''}</dd>
              <dt>آخر دخول للديمو</dt><dd>{ago(open.lastLoginAt, 'لم يدخل')}</dd>
              <dt>آخر تواصل</dt><dd>{ago(open.lastContactAt, 'لا يوجد')}</dd>
              <dt>نهاية التجربة</dt><dd>{fmtDate(open.company?.subscriptionEndsAt)}</dd>
            </dl>
            <div className="fields">
              {open.notes && <div className="quote"><span className="faint small">ملاحظته عند التسجيل</span><p style={{ margin: '4px 0 0' }}>{open.notes}</p></div>}
              <label>الحالة
                <select value={open.status} disabled={busy} onChange={(e) => update(open, { status: e.target.value })}>
                  {Object.entries(STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </label>
              <label>المسؤول
                <select value={open.ownerAdminId ?? ''} disabled={busy} onChange={(e) => update(open, { ownerAdminId: e.target.value || null })}>
                  <option value="">بدون</option>
                  {team.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </label>
              <label>ملاحظات المبيعات<textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="ما الذي يهمه، ما الذي اتفقنا عليه، الخطوة التالية…" /></label>
              <div className="row-actions">
                <button className="btn primary" disabled={busy || notes === (open.salesNotes ?? '')} onClick={() => update(open, { salesNotes: notes })}>حفظ الملاحظات</button>
                <button className="btn" disabled={busy} onClick={() => update(open, { contactedNow: true })}>سجّلت تواصلًا الآن</button>
                <button className="btn" disabled={busy || !open.company} onClick={() => act(() => ppost(`/demo/${open.id}/extend`, { days: 7 }))}>تمديد 7 أيام</button>
              </div>
              {open.seedError && <p className="small neg">سبب تعذّر التجهيز: {open.seedError}</p>}
              <p className="faint small">لتحويله لعميل فعلي: أنشئ له منشأة جديدة نظيفة من تبويب «الشركات» ثم غيّر الحالة إلى «أصبح عميلًا». الشركة التجريبية تُغلق تلقائيًا عند نهاية التجربة.</p>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
