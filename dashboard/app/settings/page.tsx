'use client';

import { useEffect, useState } from 'react';
import Shell, { ErrorBox } from '../../components/Shell';
import { api, del, imageSrc, put } from '../../lib/api';

interface Company { name: string; nameEn: string | null; vatNumber: string | null; crNumber: string | null; logoUrl: string | null }

export default function SettingsPage() {
  const [form, setForm] = useState({ name: '', nameEn: '', vatNumber: '', crNumber: '' });
  const [logo, setLogo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Company>('/admin/company')
      .then((c) => {
        setForm({ name: c.name, nameEn: c.nameEn ?? '', vatNumber: c.vatNumber ?? '', crNumber: c.crNumber ?? '' });
        setLogo(c.logoUrl);
      })
      .catch((e) => setError(e.message));
  }, []);

  async function save() {
    setError(null);
    setSaved(false);
    try {
      await put('/admin/company', {
        name: form.name.trim(),
        nameEn: form.nameEn.trim() || undefined,
        vatNumber: form.vatNumber.trim() || undefined,
        crNumber: form.crNumber.trim() || undefined,
      });
      setSaved(true);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  /** بعد تغيير الشعار نعيد تحميل الصفحة ليتحدّث شعار القائمة وأيقونة التبويب */
  async function uploadLogo(file?: File) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      await api('/admin/company/logo', { method: 'POST', body: fd });
      window.location.reload();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  async function removeLogo() {
    if (!confirm('حذف شعار المنشأة؟')) return;
    try {
      await del('/admin/company/logo');
      window.location.reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <Shell title="بيانات المنشأة">
      <div className="card narrow-card">
        <h2>الشعار</h2>
        <div className="logo-field">
          <div className="logo-box">
            {logo ? <img src={imageSrc(logo)!} alt="شعار المنشأة" /> : <span className="muted small">بدون شعار</span>}
          </div>
          <div className="fields">
            <label className="btn">
              {busy ? 'جارٍ الرفع…' : logo ? 'تغيير الشعار' : 'رفع شعار'}
              <input type="file" hidden accept="image/png,image/jpeg" disabled={busy}
                onChange={(e) => uploadLogo(e.target.files?.[0])} />
            </label>
            {logo && <button className="btn ghost small" onClick={removeLogo}>حذف الشعار</button>}
            <span className="muted small">
              PNG بخلفية شفافة ومربع (512×512 مثالي)، حتى 1 ميجابايت. يظهر في أيقونة المتصفح، والقائمة،
              وشاشة الكاشير، ورأس الفاتورة المطبوعة.
            </span>
          </div>
        </div>
      </div>

      <div className="card narrow-card mt">
        <h2>البيانات النظامية</h2>
        <p className="muted small">تظهر في رأس الفاتورة وفي رمز QR وملفات الفوترة الإلكترونية.</p>
        <div className="fields">
          <label>اسم المنشأة (كما في السجل) *<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label>الاسم بالإنجليزية<input dir="ltr" value={form.nameEn} onChange={(e) => setForm({ ...form, nameEn: e.target.value })} /></label>
          <label>الرقم الضريبي (15 رقمًا)<input dir="ltr" inputMode="numeric" maxLength={15} value={form.vatNumber}
            onChange={(e) => setForm({ ...form, vatNumber: e.target.value.replace(/\D/g, '') })} /></label>
          <label>رقم السجل التجاري<input dir="ltr" value={form.crNumber} onChange={(e) => setForm({ ...form, crNumber: e.target.value })} /></label>
        </div>
        <ErrorBox error={error} />
        {saved && <div className="ok-box">تم الحفظ — تصل للكاشير خلال 5 دقائق أو عند إعادة تشغيله</div>}
        <button className="btn primary" onClick={save}>حفظ</button>
      </div>
    </Shell>
  );
}
