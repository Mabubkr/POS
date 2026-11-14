'use client';

import { useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import { api, post, put } from '../../lib/api';

interface Tender {
  id: string; code: string; name: string; nameEn: string | null; kind: Kind; glAccount: string | null;
  requiresRef: boolean; isActive: boolean; sortOrder: number; used: boolean;
}
type Kind = 'CASH' | 'CARD' | 'ONLINE' | 'OTHER';
interface Form { id?: string; code: string; name: string; nameEn: string; kind: Kind; glAccount: string; requiresRef: boolean; isActive: boolean; sortOrder: string; used: boolean }

const KINDS: Record<Kind, { label: string; hint: string }> = {
  CASH: { label: 'نقد', hint: 'يدخل درج الوردية ويُحسب في النقد المتوقع، ويقبل الباقي' },
  CARD: { label: 'بطاقة', hint: 'جهاز نقاط البيع: مدى، فيزا، ماستركارد، أمريكان إكسبريس' },
  ONLINE: { label: 'أونلاين', hint: 'مدفوع مسبقًا: تطبيقات التوصيل، رابط دفع، STC Pay' },
  OTHER: { label: 'أخرى', hint: 'قسائم، بطاقات هدايا، حساب آجل' },
};
const empty: Form = { code: '', name: '', nameEn: '', kind: 'CARD', glAccount: '', requiresRef: false, isActive: true, sortOrder: '', used: false };
/** اقتراحات شائعة في السوق السعودي */
const SUGGEST: [string, string, Kind][] = [
  ['AMEX', 'أمريكان إكسبريس', 'CARD'], ['STCPAY', 'STC Pay', 'ONLINE'], ['APPLEPAY', 'Apple Pay', 'CARD'],
  ['TAMARA', 'تمارا', 'ONLINE'], ['TABBY', 'تابي', 'ONLINE'], ['GIFT', 'بطاقة هدية', 'OTHER'],
];

export default function PaymentMethodsPage() {
  const [list, setList] = useState<Tender[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api<Tender[]>('/admin/tenders').then(setList).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const edit = (t: Tender) => setForm({ ...t, nameEn: t.nameEn ?? '', glAccount: t.glAccount ?? '', sortOrder: String(t.sortOrder) });

  async function save() {
    if (!form) return;
    setError(null);
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$/.test(form.code)) return setError('الكود حروف إنجليزية وأرقام (مثل MADA)');
    if (!form.name.trim()) return setError('الاسم مطلوب');
    setBusy(true);
    try {
      const body = {
        code: form.code.toUpperCase(), name: form.name, nameEn: form.nameEn || undefined, kind: form.kind,
        glAccount: form.glAccount || undefined, requiresRef: form.requiresRef, isActive: form.isActive,
        sortOrder: form.sortOrder === '' ? list.length : parseInt(form.sortOrder) || 0,
      };
      if (form.id) await put(`/admin/tenders/${form.id}`, body); else await post('/admin/tenders', body);
      setForm(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const unused = SUGGEST.filter(([c]) => !list.some((t) => t.code === c));
  return (
    <Shell title="طرق الدفع" actions={<button className="btn primary" onClick={() => setForm({ ...empty })}>+ طريقة دفع</button>}>
      <p className="muted small" style={{ marginTop: 0 }}>
        كل طريقة لها كود ثابت تظهر به في التقارير وإقفال اليوم، ويُرحَّل به صافيها إلى حسابها في SAP.
        تظهر الطرق المفعّلة في الكاشير بهذا الترتيب، ويمكن تقسيم الطلب الواحد على أكثر من طريقة.
      </p>
      <ErrorBox error={form ? null : error} />
      <div className="card">
        <table>
          <thead><tr><th>الكود</th><th>الطريقة</th><th>التصنيف</th><th>حساب SAP</th><th>رقم العملية</th><th>الحالة</th><th></th></tr></thead>
          <tbody>
            {list.map((t) => (
              <tr key={t.id} className={t.isActive ? '' : 'dim'}>
                <td className="mono">{t.code}</td>
                <td><strong>{t.name}</strong>{t.nameEn && <div className="muted small" dir="ltr">{t.nameEn}</div>}</td>
                <td className="small">{KINDS[t.kind].label}</td>
                <td className="mono small">{t.glAccount ?? <span className="faint">—</span>}</td>
                <td className="small">{t.requiresRef ? 'مطلوب' : '—'}</td>
                <td>{t.isActive ? <span className="badge b-ok">مفعّلة</span> : <span className="badge">موقوفة</span>}</td>
                <td><button className="btn small" onClick={() => edit(t)}>تعديل</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {unused.length > 0 && (
        <p className="muted small">
          إضافة سريعة:{' '}
          {unused.map(([c, n, k]) => (
            <button key={c} className="btn ghost small" onClick={() => setForm({ ...empty, code: c, name: n, kind: k })}>{n}</button>
          ))}
        </p>
      )}

      {form && (
        <Modal title={form.id ? `تعديل: ${form.name}` : 'طريقة دفع جديدة'} onClose={() => setForm(null)}
          footer={<>
            <ErrorBox error={error} />
            <button className="btn" onClick={() => setForm(null)}>إلغاء</button>
            <button className="btn primary" disabled={busy} onClick={save}>حفظ</button>
          </>}>
          <div className="fields">
            <div className="row-2">
              <label>الكود *
                <input dir="ltr" value={form.code} readOnly={!!form.id} title={form.id ? 'الكود ثابت لا يتغير' : ''} placeholder="MADA"
                  onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} />
              </label>
              <label>التصنيف *
                <select value={form.kind} disabled={form.used} title={form.used ? 'استُخدمت في طلبات' : ''} onChange={(e) => setForm({ ...form, kind: e.target.value as Kind })}>
                  {Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                </select>
              </label>
            </div>
            <p className="muted small" style={{ margin: 0 }}>{KINDS[form.kind].hint}</p>
            <div className="row-2">
              <label>الاسم في الكاشير والإيصال *<input value={form.name} maxLength={30} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
              <label>بالإنجليزية<input dir="ltr" value={form.nameEn} onChange={(e) => setForm({ ...form, nameEn: e.target.value })} /></label>
            </div>
            <div className="row-2">
              <label>حساب الأستاذ في SAP<input dir="ltr" value={form.glAccount} placeholder="مثل 110205 (وسيط مدى)" onChange={(e) => setForm({ ...form, glAccount: e.target.value })} /></label>
              <label>ترتيب الظهور<input dir="ltr" type="number" value={form.sortOrder} onChange={(e) => setForm({ ...form, sortOrder: e.target.value })} /></label>
            </div>
            <label className="inline check">
              <input type="checkbox" checked={form.requiresRef} onChange={(e) => setForm({ ...form, requiresRef: e.target.checked })} />
              يطلب رقم العملية من الكاشير (رقم الإيصال من جهاز الشبكة أو التطبيق)
            </label>
            <label className="inline check">
              <input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} /> مفعّلة في الكاشير
            </label>
          </div>
        </Modal>
      )}
    </Shell>
  );
}
