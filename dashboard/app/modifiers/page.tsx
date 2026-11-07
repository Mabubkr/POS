'use client';

import { useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import { api, ModifierGroup, post, put, sar, toHalalas, toRiyals } from '../../lib/api';

interface ModRow { id?: string; name: string; nameEn: string; price: string }
interface Form {
  id?: string;
  name: string;
  nameEn: string;
  minSelect: string;
  maxSelect: string;
  modifiers: ModRow[];
}

export default function ModifiersPage() {
  const [list, setList] = useState<ModifierGroup[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<ModifierGroup[]>('/admin/menu/modifier-groups').then(setList).catch((e) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const edit = (g: ModifierGroup) => setForm({
    id: g.id, name: g.name, nameEn: g.nameEn ?? '', minSelect: String(g.minSelect), maxSelect: String(g.maxSelect),
    modifiers: g.modifiers.filter((m) => m.isActive !== false)
      .map((m) => ({ id: m.id, name: m.name, nameEn: m.nameEn ?? '', price: toRiyals(m.price) })),
  });

  async function save() {
    if (!form) return;
    setError(null);
    const mods = form.modifiers.filter((m) => m.name.trim());
    if (!form.name.trim()) return setError('اسم المجموعة مطلوب');
    if (!mods.length) return setError('أضف خيارًا واحدًا على الأقل');
    setBusy(true);
    try {
      const body = {
        name: form.name.trim(),
        nameEn: form.nameEn.trim() || undefined,
        minSelect: parseInt(form.minSelect) || 0,
        maxSelect: Math.max(1, parseInt(form.maxSelect) || 1),
        modifiers: mods.map((m) => ({
          ...(m.id ? { id: m.id } : {}),
          name: m.name.trim(),
          nameEn: m.nameEn.trim() || undefined,
          price: toHalalas(m.price),
        })),
      };
      if (form.id) await put(`/admin/menu/modifier-groups/${form.id}`, body);
      else await post('/admin/menu/modifier-groups', body);
      setForm(null);
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const setMod = (i: number, patch: Partial<ModRow>) => form &&
    setForm({ ...form, modifiers: form.modifiers.map((m, j) => (j === i ? { ...m, ...patch } : m)) });

  return (
    <Shell
      title="الإضافات"
      actions={
        <button className="btn primary" onClick={() => setForm({
          name: '', nameEn: '', minSelect: '0', maxSelect: '1', modifiers: [{ name: '', nameEn: '', price: '0' }],
        })}>+ مجموعة جديدة</button>
      }
    >
      <p className="muted">مجموعة الإضافات مثل "الحجم" أو "الصوص" أو "بدون". تُربط بالمنتجات من صفحة المنتجات.</p>
      <ErrorBox error={form ? null : error} />
      <div className="cards">
        {list.map((g) => (
          <div key={g.id} className="card">
            <div className="card-head">
              <h2>{g.name}</h2>
              <button className="btn small" onClick={() => edit(g)}>تعديل</button>
            </div>
            <p className="muted small">
              {g.minSelect > 0 ? `إلزامي (${g.minSelect})` : 'اختياري'} · حتى {g.maxSelect} · مرتبطة بـ {g._count?.products ?? 0} منتج
            </p>
            <ul className="mod-list">
              {g.modifiers.filter((m) => m.isActive !== false).map((m) => (
                <li key={m.id}><span>{m.name}</span><span>{m.price ? `+${sar(m.price)}` : 'مجانًا'}</span></li>
              ))}
            </ul>
          </div>
        ))}
        {!list.length && <p className="muted">لا توجد مجموعات بعد</p>}
      </div>

      {form && (
        <Modal
          title={form.id ? 'تعديل المجموعة' : 'مجموعة إضافات جديدة'}
          onClose={() => setForm(null)}
          footer={<>
            <ErrorBox error={error} />
            <button className="btn" onClick={() => setForm(null)}>إلغاء</button>
            <button className="btn primary" disabled={busy} onClick={save}>حفظ</button>
          </>}
        >
          <div className="fields">
            <div className="row-2">
              <label>اسم المجموعة *<input value={form.name} placeholder="مثل: الحجم" onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
              <label>بالإنجليزية<input dir="ltr" value={form.nameEn} onChange={(e) => setForm({ ...form, nameEn: e.target.value })} /></label>
            </div>
            <div className="row-2">
              <label>أقل عدد اختيارات (0 = اختياري)
                <input type="number" min="0" dir="ltr" value={form.minSelect} onChange={(e) => setForm({ ...form, minSelect: e.target.value })} />
              </label>
              <label>أكبر عدد اختيارات
                <input type="number" min="1" dir="ltr" value={form.maxSelect} onChange={(e) => setForm({ ...form, maxSelect: e.target.value })} />
              </label>
            </div>
          </div>
          <h3>الخيارات</h3>
          <table>
            <thead><tr><th>الاسم</th><th>بالإنجليزية</th><th>السعر الإضافي (ر.س)</th><th></th></tr></thead>
            <tbody>
              {form.modifiers.map((m, i) => (
                <tr key={m.id ?? `new-${i}`}>
                  <td><input value={m.name} onChange={(e) => setMod(i, { name: e.target.value })} /></td>
                  <td><input dir="ltr" value={m.nameEn} onChange={(e) => setMod(i, { nameEn: e.target.value })} /></td>
                  <td><input type="number" min="0" step="0.01" dir="ltr" className="narrow" value={m.price} onChange={(e) => setMod(i, { price: e.target.value })} /></td>
                  <td>
                    <button className="btn ghost small" aria-label="حذف"
                      onClick={() => setForm({ ...form, modifiers: form.modifiers.filter((_, j) => j !== i) })}>✕</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button className="btn small" onClick={() => setForm({ ...form, modifiers: [...form.modifiers, { name: '', nameEn: '', price: '0' }] })}>
            + خيار
          </button>
        </Modal>
      )}
    </Shell>
  );
}
