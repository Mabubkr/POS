'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import { api, del, post, put, sar } from '../../lib/api';

/**
 * صيغ ملصقات الموازين (التجزئة): الميزان يطبع باركودًا من 13 رقمًا فيه كود الصنف والوزن أو السعر.
 * بنية البادئات 20-29 تختلف من سوق لآخر ومن ميزان لآخر، فتُضبط هنا، وتُجرَّب على باركود حقيقي قبل الحفظ.
 * قواعد التحقق والقراءة نفسها في الخادم والكاشير: backend/src/retail/measure.ts (وهنا نسخة للمعاينة فقط).
 */

type Kind = 'WEIGHT' | 'PRICE';
interface Format {
  id: string; name: string; prefix: string; identityLength: number; valueKind: Kind;
  valueLength: number; valueDecimals: number; priceCheckDigit: boolean; isActive: boolean;
}
interface Form {
  id?: string; name: string; prefix: string; identityLength: string; valueKind: Kind;
  valueLength: string; valueDecimals: string; priceCheckDigit: boolean; isActive: boolean;
}

/** صيغ شائعة: البادئة وطول كود الصنف قابلان للتعديل بعد الاختيار */
const PRESETS: { label: string; form: Omit<Form, 'isActive'> }[] = [
  { label: 'وزن: 2 + كود 6 + وزن بالجرام', form: { name: 'ميزان (وزن)', prefix: '2', identityLength: '7', valueKind: 'WEIGHT', valueLength: '5', valueDecimals: '3', priceCheckDigit: false } },
  { label: 'سعر: 2 + كود 6 + السعر بالهللة', form: { name: 'ميزان (سعر)', prefix: '2', identityLength: '7', valueKind: 'PRICE', valueLength: '5', valueDecimals: '2', priceCheckDigit: false } },
  { label: 'سعر: 22 + كود 5 + السعر', form: { name: 'ميزان 22 (سعر)', prefix: '22', identityLength: '7', valueKind: 'PRICE', valueLength: '5', valueDecimals: '2', priceCheckDigit: false } },
];

const empty: Form = { name: '', prefix: '2', identityLength: '7', valueKind: 'WEIGHT', valueLength: '5', valueDecimals: '3', priceCheckDigit: false, isActive: true };

function check(data: number[]) {
  let sum = 0;
  for (let i = 0; i < data.length; i++) sum += data[data.length - 1 - i] * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10;
}

/** سبب رفض الصيغة (نفس قواعد الخادم) */
function formatError(f: Form): string | null {
  const id = +f.identityLength, vl = +f.valueLength, dec = +f.valueDecimals;
  if (!/^\d{1,6}$/.test(f.prefix)) return 'البادئة أرقام من 1 إلى 6 خانات';
  if (!(id >= f.prefix.length && id <= 10)) return 'كود الصنف يشمل البادئة ولا يزيد على 10 خانات';
  if (!(vl >= 3 && vl <= 6)) return 'طول القيمة من 3 إلى 6 خانات';
  if (!(dec >= 0 && dec <= (f.valueKind === 'WEIGHT' ? 3 : 2))) return f.valueKind === 'WEIGHT' ? 'كسور الوزن من 0 إلى 3' : 'كسور السعر من 0 إلى 2';
  if (id + (f.priceCheckDigit ? 1 : 0) + vl + 1 !== 13) return `كود الصنف + القيمة + خانة التحقق = ${id + (f.priceCheckDigit ? 1 : 0) + vl + 1} — يجب أن تساوي 13 خانة`;
  return null;
}

/** قراءة باركود تجريبي بالصيغة في النموذج */
function preview(f: Form, code: string): string {
  const c = code.trim();
  if (!c) return '';
  if (!/^\d{13}$/.test(c)) return 'الباركود 13 رقمًا';
  const digits = c.split('').map(Number);
  if (check(digits.slice(0, 12)) !== digits[12]) return 'رقم التحقق (آخر خانة) لا يطابق — تأكد من نسخ الرقم كاملًا';
  if (!c.startsWith(f.prefix)) return `الباركود لا يبدأ بالبادئة ${f.prefix}`;
  if (formatError(f)) return '';
  const id = +f.identityLength;
  const start = id + (f.priceCheckDigit ? 1 : 0);
  const value = +c.slice(start, start + +f.valueLength);
  const dec = +f.valueDecimals;
  const item = c.slice(0, id);
  return f.valueKind === 'WEIGHT'
    ? `كود الصنف ${item} · الوزن ${(value * 10 ** (3 - dec) / 1000).toFixed(3)} كجم`
    : `كود الصنف ${item} · السعر ${sar(value * 10 ** (2 - dec))}`;
}

export default function ScaleLabelsPage() {
  const [list, setList] = useState<Format[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [sample, setSample] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api<Format[]>('/admin/retail/label-formats').then(setList).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const edit = (f: Format) => setForm({
    id: f.id, name: f.name, prefix: f.prefix, identityLength: String(f.identityLength), valueKind: f.valueKind,
    valueLength: String(f.valueLength), valueDecimals: String(f.valueDecimals), priceCheckDigit: f.priceCheckDigit, isActive: f.isActive,
  });
  const problem = useMemo(() => (form ? formatError(form) : null), [form]);

  async function save() {
    if (!form) return;
    setError(null);
    if (!form.name.trim()) return setError('اسم الصيغة مطلوب');
    if (problem) return setError(problem);
    setBusy(true);
    try {
      const body = {
        name: form.name.trim(), prefix: form.prefix, identityLength: +form.identityLength, valueKind: form.valueKind,
        valueLength: +form.valueLength, valueDecimals: +form.valueDecimals, priceCheckDigit: form.priceCheckDigit, isActive: form.isActive,
      };
      if (form.id) await put(`/admin/retail/label-formats/${form.id}`, body); else await post('/admin/retail/label-formats', body);
      setForm(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!form?.id || !confirm(`حذف صيغة «${form.name}»؟ ملصقاتها لن تُقرأ في الكاشير.`)) return;
    setBusy(true);
    try {
      await del(`/admin/retail/label-formats/${form.id}`);
      setForm(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const set = <K extends keyof Form>(k: K, v: Form[K]) => form && setForm({ ...form, [k]: v });

  return (
    <Shell title="ملصقات الموازين" actions={<button className="btn primary" onClick={() => { setSample(''); setForm({ ...empty }); }}>+ صيغة</button>}>
      <p className="muted small" style={{ marginTop: 0 }}>
        الميزان يطبع على الكيس باركودًا من 13 رقمًا فيه كود الصنف والوزن أو السعر. أضف صيغة ميزانك، واكتب في كل صنف
        يُباع بالوزن «كود الميزان» كما يطبعه الميزان (مثل 2260028). إن تعدّدت الموازين فالبادئة الأطول تُقرأ أولًا.
      </p>
      <ErrorBox error={form ? null : error} />
      <div className="card">
        {list.length ? (
          <table>
            <thead><tr><th>الصيغة</th><th>البادئة</th><th>كود الصنف</th><th>القيمة</th><th>الحالة</th><th></th></tr></thead>
            <tbody>
              {list.map((f) => (
                <tr key={f.id} className={f.isActive ? '' : 'dim'}>
                  <td><strong>{f.name}</strong></td>
                  <td className="mono">{f.prefix}</td>
                  <td className="small">{f.identityLength} خانات</td>
                  <td className="small">{f.valueKind === 'WEIGHT' ? 'الوزن' : 'السعر'} ({f.valueLength} خانات)</td>
                  <td>{f.isActive ? <span className="badge b-ok">مفعّلة</span> : <span className="badge">موقوفة</span>}</td>
                  <td><button className="btn small" onClick={() => { setSample(''); edit(f); }}>تعديل</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className="muted small">لا توجد صيغ بعد. اختر صيغة شائعة ثم جرّبها على باركود من ملصق ميزانك.</p>}
      </div>

      {form && (
        <Modal title={form.id ? `تعديل: ${form.name}` : 'صيغة ملصق جديدة'} onClose={() => setForm(null)}
          footer={<>
            <ErrorBox error={error} />
            {form.id && <button className="btn ghost" disabled={busy} onClick={remove}>حذف</button>}
            <button className="btn" onClick={() => setForm(null)}>إلغاء</button>
            <button className="btn primary" disabled={busy || !!problem} onClick={save}>حفظ</button>
          </>}>
          {!form.id && (
            <p className="muted small" style={{ marginTop: 0 }}>
              صيغ شائعة:{' '}
              {PRESETS.map((p) => (
                <button key={p.label} className="btn ghost small" onClick={() => setForm({ ...p.form, isActive: true })}>{p.label}</button>
              ))}
            </p>
          )}
          <div className="fields">
            <label>اسم الصيغة *<input value={form.name} placeholder="مثل: ميزان اللحوم" onChange={(e) => set('name', e.target.value)} /></label>
            <div className="row-2">
              <label>البادئة (أول الباركود)<input dir="ltr" value={form.prefix} inputMode="numeric" onChange={(e) => set('prefix', e.target.value.replace(/\D/g, '').slice(0, 6))} /></label>
              <label>طول كود الصنف شاملًا البادئة<input dir="ltr" type="number" min="1" max="10" value={form.identityLength} onChange={(e) => set('identityLength', e.target.value)} /></label>
            </div>
            <div className="row-2">
              <label>بعد كود الصنف
                <select value={form.valueKind} onChange={(e) => set('valueKind', e.target.value as Kind)}>
                  <option value="WEIGHT">الوزن</option>
                  <option value="PRICE">السعر</option>
                </select>
              </label>
              <label>عدد خانات القيمة<input dir="ltr" type="number" min="3" max="6" value={form.valueLength} onChange={(e) => set('valueLength', e.target.value)} /></label>
            </div>
            <div className="row-2">
              <label>{form.valueKind === 'WEIGHT' ? 'كسور الكيلو (3 = جرام)' : 'كسور الريال (2 = هللة)'}
                <input dir="ltr" type="number" min="0" max={form.valueKind === 'WEIGHT' ? 3 : 2} value={form.valueDecimals} onChange={(e) => set('valueDecimals', e.target.value)} />
              </label>
              <label className="inline check">
                <input type="checkbox" checked={form.priceCheckDigit} onChange={(e) => set('priceCheckDigit', e.target.checked)} /> خانة تحقق للسعر بعد كود الصنف
              </label>
            </div>
            {problem ? <p className="error small">{problem}</p> : (
              <p className="muted small" dir="ltr" style={{ textAlign: 'end' }}>
                {`${form.prefix}${'X'.repeat(Math.max(0, +form.identityLength - form.prefix.length))}${form.priceCheckDigit ? 'V' : ''}${(form.valueKind === 'WEIGHT' ? 'W' : 'P').repeat(+form.valueLength || 0)}C`}
              </p>
            )}
            <label>جرّب باركودًا من ملصق حقيقي
              <input dir="ltr" value={sample} inputMode="numeric" placeholder="2260028010346" onChange={(e) => setSample(e.target.value.replace(/\D/g, '').slice(0, 13))} />
            </label>
            {sample && <p className="small"><strong>{preview(form, sample)}</strong></p>}
            <label className="inline check">
              <input type="checkbox" checked={form.isActive} onChange={(e) => set('isActive', e.target.checked)} /> مفعّلة في الكاشير
            </label>
          </div>
        </Modal>
      )}
    </Shell>
  );
}
