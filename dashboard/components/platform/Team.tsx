'use client';

import { useCallback, useEffect, useState } from 'react';
import { ErrorBox, Modal } from '../Shell';
import { PMe, ago, papi, ppost, pput, strongPassword } from '../../lib/platform';

interface Member { id: string; name: string; email: string; phone: string | null; role: string; roleLabel: string; isActive: boolean; lastLoginAt: string | null; createdAt: string; twoFactor?: boolean; mustChangePassword?: boolean }
interface Form { id?: string; name: string; email: string; phone: string; role: string; password: string; isActive: boolean; tfa?: boolean; resetTfa?: boolean }

const ROLES: { key: string; label: string; desc: string }[] = [
  { key: 'OWNER', label: 'مالك', desc: 'كل شيء، بما فيه الفريق والنسخ الاحتياطي' },
  { key: 'MANAGER', label: 'مدير', desc: 'الشركات والباقات والدعم والديمو' },
  { key: 'SUPPORT', label: 'دعم فني', desc: 'تذاكر الدعم، الأخطاء، كلمة مرور مدير الشركة، عرض الشركات' },
  { key: 'SALES', label: 'مبيعات', desc: 'طلبات الديمو ومتابعتها، عرض الشركات' },
];

export default function Team({ me }: { me: PMe }) {
  const [team, setTeam] = useState<Member[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [shown, setShown] = useState<{ email: string; password: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => papi<Member[]>('/team').then(setTeam).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    if (!form) return;
    setBusy(true);
    setError(null);
    try {
      const body = { name: form.name, email: form.email, phone: form.phone || undefined, role: form.role, isActive: form.isActive, password: form.password || undefined, ...(form.resetTfa ? { resetTwoFactor: true } : {}) };
      if (form.id) await pput(`/team/${form.id}`, body); else await ppost('/team', body);
      if (form.password) setShown({ email: form.email, password: form.password });
      setForm(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <ErrorBox error={form ? null : error} />
      <div className="toolbar">
        <p className="muted" style={{ margin: 0, flex: 1 }}>من يدخل لوحة المنصة، وما يستطيع فعله. لا أحد في الفريق يرى بيانات تشغيل الشركات (المبيعات التفصيلية والمنيو)؛ فقط ملخص الاستخدام.</p>
        <button className="btn primary" onClick={() => setForm({ name: '', email: '', phone: '', role: 'SUPPORT', password: strongPassword(), isActive: true })}>+ عضو جديد</button>
      </div>
      <div className="card">
        <table>
          <thead><tr><th>الاسم</th><th>البريد</th><th>الدور</th><th>آخر دخول</th><th></th></tr></thead>
          <tbody>
            {team.map((m) => (
              <tr key={m.id} className={m.isActive ? '' : 'dim'}>
                <td>{m.name}{m.email === me.email && <span className="badge b-wait">أنت</span>}{!m.isActive && <span className="badge b-err">موقوف</span>}{m.mustChangePassword && <span className="badge b-warn" title="لم يغيّر الكلمة التي وضعتها له بعد">كلمة مؤقتة</span>}{m.twoFactor ? <span className="badge b-ok">تحقق ثنائي</span> : <span className="badge b-warn" title="يُطلب منه إعداده عند دخوله التالي">بلا تحقق ثنائي</span>}<div className="faint small" dir="ltr" style={{ textAlign: 'start' }}>{m.phone ?? ''}</div></td>
                <td dir="ltr" style={{ textAlign: 'start' }}>{m.email}</td>
                <td>{m.roleLabel}</td>
                <td className="small">{ago(m.lastLoginAt, 'لم يدخل')}</td>
                <td className="row-actions">
                  <button className="btn small" onClick={() => setForm({ id: m.id, name: m.name, email: m.email, phone: m.phone ?? '', role: m.role, password: '', isActive: m.isActive, tfa: m.twoFactor })}>تعديل</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="cards mt">
        {ROLES.map((r) => <div key={r.key} className="card"><strong>{r.label}</strong><p className="muted small" style={{ margin: '4px 0 0' }}>{r.desc}</p></div>)}
      </div>

      {form && (
        <Modal title={form.id ? 'تعديل عضو' : 'عضو جديد في فريق المنصة'} onClose={() => setForm(null)}
          footer={<><ErrorBox error={error} /><button className="btn" onClick={() => setForm(null)}>إلغاء</button>
            <button className="btn primary" disabled={busy || form.name.trim().length < 2 || !form.email.includes('@') || (!form.id && form.password.length < 10)} onClick={save}>حفظ</button></>}>
          <div className="fields">
            <div className="row-2">
              <label>الاسم *<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
              <label>الجوال<input dir="ltr" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label>
            </div>
            <label>البريد الإلكتروني (للدخول) *<input dir="ltr" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
            <label>الدور
              <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                {ROLES.map((r) => <option key={r.key} value={r.key}>{r.label} — {r.desc}</option>)}
              </select>
            </label>
            <label>{form.id ? 'كلمة مرور جديدة (اتركها فارغة لإبقاء الحالية)' : 'كلمة المرور * (10 أحرف على الأقل)'}
              <div className="unit-select">
                <input dir="ltr" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
                <button type="button" className="btn small" onClick={() => setForm({ ...form, password: strongPassword() })}>توليد</button>
              </div>
            </label>
            {form.id && <label className="check"><input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} /> الحساب نشط</label>}
            {form.id && form.tfa && (
              <label className="check"><input type="checkbox" checked={!!form.resetTfa} onChange={(e) => setForm({ ...form, resetTfa: e.target.checked })} /> إعادة ضبط التحقق الثنائي (فقد جواله) — يعيد إعداده عند دخوله التالي</label>
            )}
            <p className="muted small">تغيير الدور أو كلمة المرور أو الإيقاف يُخرج العضو من جلساته المفتوحة فورًا.</p>
          </div>
        </Modal>
      )}
      {shown && (
        <Modal title="بيانات دخول العضو" onClose={() => setShown(null)} footer={<button className="btn primary" onClick={() => setShown(null)}>تم</button>}>
          <p>أرسلها له بطريقة آمنة، واطلب منه تغيير كلمة المرور بعد الدخول:</p>
          <div className="secret">
            <div><span className="muted small">رابط الدخول</span><code>{typeof window !== 'undefined' ? `${window.location.origin}/platform/login` : ''}</code></div>
            <div><span className="muted small">البريد</span><code>{shown.email}</code></div>
            <div><span className="muted small">كلمة المرور</span><code>{shown.password}</code></div>
          </div>
        </Modal>
      )}
    </>
  );
}
