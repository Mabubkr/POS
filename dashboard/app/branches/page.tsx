'use client';

import { useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import { API_ORIGIN, api, Branch, del, post, put } from '../../lib/api';

interface BranchForm {
  id?: string; name: string; nameEn: string; address: string; city: string; isActive: boolean;
  district: string; street: string; buildingNumber: string; postalCode: string;
}
const emptyBranch: BranchForm = {
  name: '', nameEn: '', address: '', city: '', isActive: true, district: '', street: '', buildingNumber: '', postalCode: '',
};
interface NewToken { deviceId: string; name: string; token: string }

const fmtSeen = (iso: string | null) => {
  if (!iso) return 'لم يتصل بعد';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 2) return 'متصل الآن';
  if (mins < 60) return `آخر اتصال قبل ${mins} دقيقة`;
  if (mins < 1440) return `آخر اتصال قبل ${Math.round(mins / 60)} ساعة`;
  return `آخر اتصال ${new Date(iso).toLocaleDateString('en-GB')}`;
};

export default function BranchesPage() {
  const [list, setList] = useState<Branch[]>([]);
  const [form, setForm] = useState<BranchForm | null>(null);
  const [token, setToken] = useState<NewToken | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<Branch[]>('/admin/branches').then(setList).catch((e) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  async function saveBranch() {
    if (!form) return;
    if (!form.name.trim()) return setError('اسم الفرع مطلوب');
    const body = {
      name: form.name.trim(), nameEn: form.nameEn.trim() || undefined,
      address: form.address.trim() || undefined, city: form.city.trim() || undefined, isActive: form.isActive,
      district: form.district.trim() || undefined, street: form.street.trim() || undefined,
      buildingNumber: form.buildingNumber.trim() || undefined, postalCode: form.postalCode.trim() || undefined,
    };
    await run(async () => {
      if (form.id) await put(`/admin/branches/${form.id}`, body);
      else await post('/admin/branches', body);
      setForm(null);
    });
  }

  async function addDevice(b: Branch) {
    const name = prompt('اسم الجهاز (مثل: كاشير 2)', `كاشير ${b.devices.length + 1}`);
    if (!name) return;
    await run(async () => {
      const res = await post<{ id: string; name: string; token: string }>('/admin/devices', { branchId: b.id, type: 'CASHIER', name });
      setToken({ deviceId: res.id, name: res.name, token: res.token });
    });
  }

  async function resetToken(id: string, name: string) {
    if (!confirm(`إنشاء رمز جديد للجهاز "${name}"؟ سيتوقف الجهاز حتى تُدخل الرمز الجديد فيه.`)) return;
    await run(async () => {
      const res = await post<{ id: string; token: string }>(`/admin/devices/${id}/token`, {});
      setToken({ deviceId: res.id, name, token: res.token });
    });
  }

  async function addTable(b: Branch) {
    const name = prompt('رقم/اسم الطاولة', `T${b.tables.length + 1}`);
    if (!name) return;
    await run(() => post(`/admin/branches/${b.id}/tables`, { name }));
  }

  return (
    <Shell
      title="الفروع والأجهزة"
      actions={<button className="btn primary" onClick={() => setForm({ ...emptyBranch })}>+ فرع جديد</button>}
    >
      <ErrorBox error={form ? null : error} />
      <div className="cards">
        {list.map((b) => (
          <div key={b.id} className={`card ${b.isActive ? '' : 'dim'}`}>
            <div className="card-head">
              <div>
                <h2>{b.name}</h2>
                <span className="muted small">{[b.city, b.district, b.street].filter(Boolean).join(' — ') || 'بدون عنوان'}{b.isActive ? '' : ' · موقوف'}</span>
                {!(b.street && b.buildingNumber && b.postalCode && b.district) && (
                  <div className="warn-text small">⚠ العنوان التفصيلي ناقص (مطلوب في فاتورة ZATCA)</div>
                )}
              </div>
              <button className="btn small" onClick={() => setForm({
                id: b.id, name: b.name, nameEn: b.nameEn ?? '', address: b.address ?? '', city: b.city ?? '', isActive: b.isActive,
                district: b.district ?? '', street: b.street ?? '', buildingNumber: b.buildingNumber ?? '', postalCode: b.postalCode ?? '',
              })}>تعديل</button>
            </div>

            <h3>الأجهزة</h3>
            <ul className="list">
              {b.devices.map((d) => (
                <li key={d.id} className={d.active ? '' : 'dim'}>
                  <div>
                    <strong>{d.name}</strong> <span className="muted small">{d.type === 'KDS' ? 'شاشة مطبخ' : 'كاشير'}</span>
                    <div className="muted small">{d.active ? fmtSeen(d.lastSeenAt) : 'موقوف'}</div>
                  </div>
                  <div className="row-actions">
                    <button className="btn ghost small" onClick={() => resetToken(d.id, d.name)}>{d.active ? 'رمز جديد' : 'تفعيل'}</button>
                    {d.active && (
                      <button className="btn ghost small" onClick={() =>
                        confirm(`إيقاف "${d.name}"؟`) && run(() => del(`/admin/devices/${d.id}`))}>إيقاف</button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            <button className="btn small" onClick={() => addDevice(b)}>+ جهاز كاشير</button>

            <h3>الطاولات ({b.tables.length})</h3>
            <div className="chips">
              {b.tables.map((t) => (
                <span key={t.id} className="chip">
                  {t.name}
                  <button className="chip-x" aria-label="حذف" onClick={() =>
                    confirm(`حذف الطاولة ${t.name}؟`) && run(() => del(`/admin/tables/${t.id}`))}>✕</button>
                </span>
              ))}
              <button className="btn small" onClick={() => addTable(b)}>+ طاولة</button>
            </div>
          </div>
        ))}
      </div>

      {form && (
        <Modal title={form.id ? 'تعديل الفرع' : 'فرع جديد'} onClose={() => setForm(null)}
          footer={<>
            <ErrorBox error={error} />
            <button className="btn" onClick={() => setForm(null)}>إلغاء</button>
            <button className="btn primary" onClick={saveBranch}>حفظ</button>
          </>}>
          <div className="fields">
            <label>اسم الفرع *<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label>بالإنجليزية<input dir="ltr" value={form.nameEn} onChange={(e) => setForm({ ...form, nameEn: e.target.value })} /></label>
            <label>العنوان المختصر (يظهر في رأس الفاتورة)<input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></label>
            <h3>العنوان الوطني (مطلوب في فاتورة ZATCA)</h3>
            <div className="row-2">
              <label>المدينة<input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></label>
              <label>الحي<input value={form.district} onChange={(e) => setForm({ ...form, district: e.target.value })} /></label>
            </div>
            <label>الشارع<input value={form.street} onChange={(e) => setForm({ ...form, street: e.target.value })} /></label>
            <div className="row-2">
              <label>رقم المبنى (4 أرقام)<input dir="ltr" inputMode="numeric" maxLength={4} value={form.buildingNumber}
                onChange={(e) => setForm({ ...form, buildingNumber: e.target.value.replace(/\D/g, '') })} /></label>
              <label>الرمز البريدي (5 أرقام)<input dir="ltr" inputMode="numeric" maxLength={5} value={form.postalCode}
                onChange={(e) => setForm({ ...form, postalCode: e.target.value.replace(/\D/g, '') })} /></label>
            </div>
            <label className="inline check">
              <input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} /> الفرع نشط
            </label>
          </div>
        </Modal>
      )}

      {token && (
        <Modal title={`بيانات ربط الجهاز: ${token.name}`} onClose={() => setToken(null)}
          footer={<button className="btn primary" onClick={() => setToken(null)}>تم الحفظ</button>}>
          <p>أدخل هذه البيانات في شاشة إعداد تطبيق الكاشير. <strong>الرمز يظهر مرة واحدة فقط.</strong></p>
          <div className="secret">
            <div><span className="muted small">عنوان الخادم</span><code>{API_ORIGIN}/api/v1</code></div>
            <div><span className="muted small">DEVICE_ID</span><code>{token.deviceId}</code></div>
            <div><span className="muted small">DEVICE_TOKEN</span><code>{token.token}</code></div>
          </div>
          <p className="muted small">على جهاز آخر في الشبكة استبدل localhost بعنوان IP لهذا الجهاز.</p>
        </Modal>
      )}
    </Shell>
  );
}
