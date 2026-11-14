'use client';

import { useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import { api, Category, del, post, put } from '../../lib/api';

const COLORS = ['#0F766E', '#2563EB', '#7C3AED', '#DB2777', '#DC2626', '#EA580C', '#CA8A04', '#16A34A', '#475569'];

interface Form {
  id?: string;
  code: string;
  codeLocked: boolean;
  name: string;
  nameEn: string;
  sortOrder: string;
  color: string;
  isActive: boolean;
}

export default function CategoriesPage() {
  const [list, setList] = useState<Category[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<Category[]>('/admin/menu/categories').then(setList).catch((e) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  async function save() {
    if (!form) return;
    if (!form.name.trim()) return setError('الاسم مطلوب');
    setBusy(true);
    setError(null);
    try {
      const body = {
        name: form.name.trim(),
        ...(form.codeLocked ? {} : { code: form.code.trim() || undefined }),
        nameEn: form.nameEn.trim() || undefined,
        sortOrder: parseInt(form.sortOrder) || 0,
        color: form.color || undefined,
        isActive: form.isActive,
      };
      if (form.id) await put(`/admin/menu/categories/${form.id}`, body);
      else await post('/admin/menu/categories', body);
      setForm(null);
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function deactivate(c: Category) {
    if (!confirm(`إيقاف التصنيف "${c.name}"؟ لن يظهر في الكاشير.`)) return;
    try {
      await del(`/admin/menu/categories/${c.id}`);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <Shell
      title="التصنيفات"
      actions={
        <button className="btn primary" onClick={() =>
          setForm({ code: '', codeLocked: false, name: '', nameEn: '', sortOrder: String(list.length + 1), color: COLORS[list.length % COLORS.length], isActive: true })}>
          + تصنيف جديد
        </button>
      }
    >
      <ErrorBox error={form ? null : error} />
      <div className="card">
        <table>
          <thead><tr><th></th><th>الكود</th><th>الاسم</th><th>بالإنجليزية</th><th>الترتيب</th><th>المنتجات</th><th>الحالة</th><th></th></tr></thead>
          <tbody>
            {list.map((c) => (
              <tr key={c.id} className={c.isActive ? '' : 'dim'}>
                <td><span className="swatch" style={{ background: c.color ?? '#94a3b8' }} /></td>
                <td dir="ltr" className="mono small">{c.code ?? '—'}</td>
                <td><strong>{c.name}</strong></td>
                <td dir="ltr">{c.nameEn}</td>
                <td>{c.sortOrder}</td>
                <td>{c._count?.products ?? 0}</td>
                <td>{c.isActive ? 'نشط' : 'موقوف'}</td>
                <td className="row-actions">
                  <button className="btn small" onClick={() => setForm({
                    id: c.id, code: c.code ?? '', codeLocked: !!c.code, name: c.name, nameEn: c.nameEn ?? '', sortOrder: String(c.sortOrder), color: c.color ?? '', isActive: c.isActive,
                  })}>تعديل</button>
                  {c.isActive && <button className="btn ghost small" onClick={() => deactivate(c)}>إيقاف</button>}
                </td>
              </tr>
            ))}
            {!list.length && <tr><td colSpan={8} className="muted">لا توجد تصنيفات بعد</td></tr>}
          </tbody>
        </table>
      </div>

      {form && (
        <Modal
          title={form.id ? 'تعديل التصنيف' : 'تصنيف جديد'}
          onClose={() => setForm(null)}
          footer={<>
            <ErrorBox error={error} />
            <button className="btn" onClick={() => setForm(null)}>إلغاء</button>
            <button className="btn primary" disabled={busy} onClick={save}>حفظ</button>
          </>}
        >
          <div className="fields">
            <label>كود الفئة {form.codeLocked ? '(ثابت)' : '(اتركه فارغًا للتوليد التلقائي)'}
              <input dir="ltr" value={form.code} disabled={form.codeLocked} placeholder="CAT-0001" maxLength={32}
                onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} />
            </label>
            <label>الاسم بالعربية *<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label>الاسم بالإنجليزية<input dir="ltr" value={form.nameEn} onChange={(e) => setForm({ ...form, nameEn: e.target.value })} /></label>
            <label>ترتيب العرض<input type="number" dir="ltr" value={form.sortOrder} onChange={(e) => setForm({ ...form, sortOrder: e.target.value })} /></label>
            <div>
              <div className="label">لون الزر في الكاشير</div>
              <div className="colors">
                {COLORS.map((c) => (
                  <button key={c} type="button" className={`swatch big ${form.color === c ? 'on' : ''}`}
                    style={{ background: c }} onClick={() => setForm({ ...form, color: c })} aria-label={c} />
                ))}
              </div>
            </div>
            <label className="inline check">
              <input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} /> نشط
            </label>
          </div>
        </Modal>
      )}
    </Shell>
  );
}
