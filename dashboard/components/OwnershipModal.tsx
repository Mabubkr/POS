'use client';

import { useCallback, useEffect, useState } from 'react';
import { ErrorBox, Modal } from './Shell';
import { Branch, Franchisee, api, businessToday, del, post } from '../lib/api';

interface Rec {
  id: string; ownership: 'OWNED' | 'FRANCHISE'; franchisee: { id: string; code: string; name: string; vatNumber: string | null } | null;
  from: string | null; to: string | null; approvalRef: string | null; notes: string | null; createdAt: string; createdBy: string | null;
}

/** سجل ملكية الفرع ونقله لمالك آخر من تاريخ يوم عمل (لا بأثر رجعي) */
export default function OwnershipModal({ branch, franchisees, onClose, onDone }: {
  branch: Branch; franchisees: Franchisee[]; onClose: () => void; onDone: () => void;
}) {
  const today = businessToday();
  const [data, setData] = useState<{ zatcaDevices: number; history: Rec[] } | null>(null);
  const [owner, setOwner] = useState('');
  const [date, setDate] = useState(today);
  const [ref, setRef] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<{ zatcaDevices: number; history: Rec[] }>(`/admin/branches/${branch.id}/ownership`).then(setData).catch((e) => setError(e.message));
  }, [branch.id]);
  useEffect(load, [load]);

  const name = (r: Rec) => (r.ownership === 'OWNED' ? 'المنشأة (مملوك)' : r.franchisee ? `${r.franchisee.name} (${r.franchisee.code})` : 'امتياز');
  const scheduled = data?.history.find((r) => r.from && r.from > today) ?? null;
  const current = data?.history.find((r) => (!r.from || r.from <= today) && (!r.to || r.to >= today)) ?? null;
  const currentKey = current ? (current.ownership === 'OWNED' ? 'OWNED' : current.franchisee?.id ?? '') : '';
  const target = franchisees.find((f) => f.id === owner);

  async function submit() {
    setError(null);
    if (!owner) return setError('اختر المالك الجديد');
    if (owner === currentKey) return setError('الفرع مملوك أصلًا لنفس الجهة');
    if (ref.trim().length < 2) return setError('أدخل مرجع موافقة الشركة على النقل');
    if (date < today) return setError('لا يمكن النقل بأثر رجعي');
    if (!confirm(`نقل ${branch.name} إلى ${owner === 'OWNED' ? 'المنشأة' : target?.name} من يوم ${date}؟`)) return;
    setBusy(true);
    try {
      await post(`/admin/branches/${branch.id}/transfer`, {
        ownership: owner === 'OWNED' ? 'OWNED' : 'FRANCHISE', franchiseeId: owner === 'OWNED' ? null : owner,
        effectiveDate: date, approvalRef: ref.trim(), notes: notes.trim() || undefined,
      });
      setOwner(''); setRef(''); setNotes('');
      load(); onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function cancel(r: Rec) {
    if (!confirm(`إلغاء النقل المجدول إلى ${name(r)} من ${r.from}؟`)) return;
    setError(null);
    try {
      await del(`/admin/branches/${branch.id}/transfer/${r.id}`);
      load(); onDone();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <Modal title={`ملكية الفرع ${branch.code ?? ''} ${branch.name}`} onClose={onClose}
      footer={<>
        <ErrorBox error={error} />
        <button className="btn" onClick={onClose}>إغلاق</button>
        {!scheduled && <button className="btn primary" disabled={busy} onClick={submit}>{busy ? 'جارٍ النقل…' : 'تسجيل النقل'}</button>}
      </>}>
      <h3 style={{ marginTop: 0 }}>سجل الملكية</h3>
      <table>
        <thead><tr><th>المالك</th><th>من</th><th>إلى</th><th>مرجع الموافقة</th><th>سجّله</th><th></th></tr></thead>
        <tbody>
          {data?.history.map((r) => (
            <tr key={r.id}>
              <td>
                <strong>{name(r)}</strong>
                {r.franchisee?.vatNumber && <div className="muted small mono" dir="ltr">{r.franchisee.vatNumber}</div>}
                {r === current && <span className="badge b-ok">الحالي</span>}
                {r === scheduled && <span className="badge b-warn">مجدول</span>}
              </td>
              <td dir="ltr" className="small">{r.from ?? <span className="muted">البداية</span>}</td>
              <td dir="ltr" className="small">{r.to ?? <span className="muted">حتى الآن</span>}</td>
              <td className="small">{r.approvalRef ?? '—'}{r.notes && <div className="muted">{r.notes}</div>}</td>
              <td className="small muted">{r.createdBy ?? '—'}</td>
              <td>{r === scheduled && <button className="btn small danger" onClick={() => cancel(r)}>إلغاء</button>}</td>
            </tr>
          ))}
          {!data && <tr><td colSpan={6} className="muted">جارٍ التحميل…</td></tr>}
        </tbody>
      </table>

      {scheduled ? (
        <p className="muted small">يوجد نقل مجدول من {scheduled.from}. ألغه أولًا إن أردت تسجيل نقل مختلف.</p>
      ) : (
        <>
          <h3>نقل الملكية</h3>
          <div className="fields">
            <div className="row-2">
              <label>المالك الجديد *
                <select value={owner} onChange={(e) => setOwner(e.target.value)}>
                  <option value="">— اختر —</option>
                  {currentKey !== 'OWNED' && <option value="OWNED">المنشأة (يعود مملوكًا 100%)</option>}
                  {franchisees.filter((f) => f.isActive && f.id !== currentKey).map((f) => <option key={f.id} value={f.id}>{f.name} ({f.code})</option>)}
                </select>
              </label>
              <label>من يوم العمل *
                <input type="date" dir="ltr" min={today} value={date} onChange={(e) => setDate(e.target.value)} />
              </label>
            </div>
            <div className="row-2">
              <label>مرجع موافقة الشركة *<input value={ref} maxLength={60} placeholder="رقم خطاب الموافقة أو القرار" onChange={(e) => setRef(e.target.value)} /></label>
              <label>ملاحظات<input value={notes} maxLength={300} onChange={(e) => setNotes(e.target.value)} /></label>
            </div>
            {target && !target.vatNumber && <div className="warn-box small">شركة الامتياز «{target.name}» بلا رقم ضريبي: أكمل بياناتها قبل تاريخ النقل، فالفاتورة تصدر باسمها.</div>}
            <ul className="muted small" style={{ margin: 0, paddingInlineStart: 18 }}>
              <li>مبيعات ما قبل التاريخ تبقى للمالك السابق: في كشف مستحقاته، وفي فواتيرها (الاسم والرقم الضريبي).</li>
              <li>من التاريخ: الإيصال يُطبع باسم المالك الجديد، وكشف الشهر يُقسم بين الشركتين حسب الأيام، وحد الدعاية يتناسب مع أيام كل منهما.</li>
              <li>مستخدمو المالك السابق لا يرون الفرع بعد النقل، ومستخدمو الجديد لا يرون مبيعاته قبل تاريخ الشراء.</li>
              <li>لا يمكن النقل بتاريخ سابق، لأن فواتير الأيام الماضية صدرت باسم المالك السابق.</li>
            </ul>
            {!!data?.zatcaDevices && (
              <div className="warn-box small">
                {data.zatcaDevices} جهاز في هذا الفرع مربوط بالهيئة بالرقم الضريبي للمالك الحالي. بعد تاريخ النقل أعد ربطها من «الفوترة الإلكترونية» برمز OTP من بوابة «فاتورة» الخاصة بالمالك الجديد.
              </div>
            )}
          </div>
        </>
      )}
    </Modal>
  );
}
