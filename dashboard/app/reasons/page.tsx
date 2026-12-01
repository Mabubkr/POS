'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import { api, post, put } from '../../lib/api';

interface Reason { id: string; code: string; label: string; requiresNote: boolean; sortOrder: number; isActive: boolean }
interface Kind { key: string; label: string }
interface Form { id?: string; code: string; label: string; requiresNote: boolean; isActive: boolean }

/**
 * قوائم الأسباب: يختار منها من يستلم البضاعة (من المستودع أو المورد) بدل الكتابة الحرة،
 * فتُجمَّع التقارير بالسبب. الكود ثابت بعد الإنشاء؛ الاسم والترتيب والتفعيل قابلة للتعديل، ولا حذف حتى لا تنكسر السجلات السابقة.
 */
export default function ReasonsPage() {
  const [kinds, setKinds] = useState<Kind[]>([]);
  const [kind, setKind] = useState('RECEIPT_SHORT');
  const [list, setList] = useState<Reason[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { api<Kind[]>('/admin/reasons/kinds').then(setKinds).catch(() => undefined); }, []);
  const load = useCallback(() => api<Reason[]>(`/admin/reasons?kind=${kind}&all=1`).then(setList).catch((e) => setError(e.message)), [kind]);
  useEffect(() => { load(); }, [load]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setError(null);
    try { await fn(); setForm(null); await load(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const save = () => form && run(() => (form.id
    ? put(`/admin/reasons/${form.id}`, { label: form.label, requiresNote: form.requiresNote, isActive: form.isActive })
    : post('/admin/reasons', { kind, code: form.code.trim().toUpperCase(), label: form.label, requiresNote: form.requiresNote })));
  // التحريك لأعلى/لأسفل يبدّل ترتيب سببين متجاورين
  const swap = (i: number, j: number) => run(async () => {
    const a = list[i], b = list[j];
    await put(`/admin/reasons/${a.id}`, { sortOrder: b.sortOrder === a.sortOrder ? a.sortOrder + (j > i ? 1 : -1) : b.sortOrder });
    await put(`/admin/reasons/${b.id}`, { sortOrder: a.sortOrder });
  });

  return (
    <Shell title="أسباب النقص والرفض" actions={<button className="btn primary" onClick={() => setForm({ code: '', label: '', requiresNote: false, isActive: true })}>+ سبب</button>}>
      <p className="muted small" style={{ marginTop: 0 }}>
        يختار منها الكاشير ومستلم التوريد سبب النقص أو الرفض بلمسة بدل الكتابة، فتظهر مجمّعة في تقرير{' '}
        <Link href="/reports?id=57">«المرفوض والناقص عند الاستلام»</Link>. السبب الموقوف لا يظهر في الاختيار ويبقى في السجلات السابقة.
        يصل التعديل لأجهزة الكاشير عند مزامنتها التالية.
      </p>
      {kinds.length > 1 && (
        <div className="seg" role="tablist" style={{ marginBottom: 12 }}>
          {kinds.map((k) => <button key={k.key} className={`btn small ${kind === k.key ? 'on' : ''}`} onClick={() => setKind(k.key)}>{k.label}</button>)}
        </div>
      )}
      <ErrorBox error={form ? null : error} />
      <div className="card">
        <h2>{kinds.find((k) => k.key === kind)?.label ?? 'أسباب النقص والرفض عند الاستلام'}</h2>
        <table>
          <thead><tr><th style={{ width: 70 }}>الترتيب</th><th>السبب</th><th>الكود</th><th>يتطلب توضيحًا</th><th>الحالة</th><th></th></tr></thead>
          <tbody>
            {list.map((r, i) => (
              <tr key={r.id} className={r.isActive ? '' : 'dim'}>
                <td>
                  <button className="btn ghost small icon" disabled={busy || i === 0} aria-label="لأعلى" onClick={() => swap(i, i - 1)}>▲</button>
                  <button className="btn ghost small icon" disabled={busy || i === list.length - 1} aria-label="لأسفل" onClick={() => swap(i, i + 1)}>▼</button>
                </td>
                <td><strong>{r.label}</strong></td>
                <td className="mono small" dir="ltr">{r.code}</td>
                <td>{r.requiresNote ? 'نعم' : '—'}</td>
                <td>{r.isActive ? <span className="badge b-ok">مفعّل</span> : <span className="badge b-wait">موقوف</span>}</td>
                <td className="row-actions">
                  <button className="btn small" onClick={() => setForm({ id: r.id, code: r.code, label: r.label, requiresNote: r.requiresNote, isActive: r.isActive })}>تعديل</button>
                  <button className="btn ghost small" disabled={busy} onClick={() => run(() => put(`/admin/reasons/${r.id}`, { isActive: !r.isActive }))}>{r.isActive ? 'إيقاف' : 'تفعيل'}</button>
                </td>
              </tr>
            ))}
            {!list.length && <tr><td colSpan={6} className="muted">جارٍ التحميل…</td></tr>}
          </tbody>
        </table>
      </div>

      {form && (
        <Modal title={form.id ? 'تعديل سبب' : 'سبب جديد'} onClose={() => setForm(null)}
          footer={<>
            <ErrorBox error={error} />
            <button className="btn" onClick={() => setForm(null)}>إلغاء</button>
            <button className="btn primary" disabled={busy || form.label.trim().length < 2 || (!form.id && !/^[A-Z][A-Z0-9_]{1,29}$/.test(form.code.trim()))} onClick={save}>حفظ</button>
          </>}>
          <div className="fields">
            <label>اسم السبب كما يظهر للمستلم
              <input value={form.label} maxLength={80} autoFocus onChange={(e) => setForm({ ...form, label: e.target.value })} placeholder="مثل: عبوة مفتوحة" />
            </label>
            <label>الكود (للتقارير والتكامل — لا يتغير بعد الحفظ)
              <input dir="ltr" value={form.code} disabled={!!form.id} maxLength={30} placeholder="OPEN_PACK"
                onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '') })} />
            </label>
            <label className="inline check"><input type="checkbox" checked={form.requiresNote} onChange={(e) => setForm({ ...form, requiresNote: e.target.checked })} /> يتطلب كتابة توضيح (مثل «أخرى»)</label>
            {form.id && <label className="inline check"><input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} /> مفعّل</label>}
          </div>
        </Modal>
      )}
    </Shell>
  );
}
