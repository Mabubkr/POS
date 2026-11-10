'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import {
  api, Branch, Category, del, imageSrc, ModifierGroup, post, Product, put, sar, toHalalas, toRiyals,
} from '../../lib/api';

interface Form {
  id?: string;
  categoryId: string;
  name: string;
  nameEn: string;
  description: string;
  sku: string;
  price: string; // بالريال في النموذج
  kitchenStation: string;
  calories: string;
  sortOrder: string;
  isActive: boolean;
  modifierGroupIds: string[];
  imageUrl: string | null;
}

const emptyForm = (categoryId = ''): Form => ({
  categoryId, name: '', nameEn: '', description: '', sku: '', price: '', kitchenStation: '', calories: '',
  sortOrder: '0', isActive: true, modifierGroupIds: [], imageUrl: null,
});

export default function ProductsPage() {
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [groups, setGroups] = useState<ModifierGroup[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [filterCat, setFilterCat] = useState('');
  const [search, setSearch] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [p, c, g] = await Promise.all([
        api<Product[]>('/admin/menu/products'),
        api<Category[]>('/admin/menu/categories'),
        api<ModifierGroup[]>('/admin/menu/modifier-groups'),
      ]);
      setProducts(p);
      setCategories(c);
      setGroups(g);
    } catch (e) {
      setError((e as Error).message);
    }
    api<Branch[]>('/admin/branches').then(setBranches).catch(() => undefined);
  }, []);

  useEffect(() => { load(); }, [load]);

  const catName = useMemo(() => Object.fromEntries(categories.map((c) => [c.id, c.name])), [categories]);
  const visible = products.filter((p) =>
    (showInactive || p.isActive) &&
    (!filterCat || p.categoryId === filterCat) &&
    (!search || p.name.includes(search) || (p.nameEn ?? '').toLowerCase().includes(search.toLowerCase()) || p.sku === search),
  );

  const edit = (p: Product) => setForm({
    id: p.id, categoryId: p.categoryId, name: p.name, nameEn: p.nameEn ?? '', description: p.description ?? '',
    sku: p.sku ?? '', price: toRiyals(p.price), kitchenStation: p.kitchenStation ?? '', calories: p.calories != null ? String(p.calories) : '', sortOrder: String(p.sortOrder),
    isActive: p.isActive, modifierGroupIds: p.modifierGroupIds, imageUrl: p.imageUrl,
  });

  return (
    <Shell
      title="المنتجات"
      actions={
        <button className="btn primary" disabled={!categories.length}
          onClick={() => setForm(emptyForm(filterCat || categories.find((c) => c.isActive)?.id || ''))}>
          + منتج جديد
        </button>
      }
    >
      <div className="toolbar">
        <input placeholder="بحث بالاسم أو SKU" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select value={filterCat} onChange={(e) => setFilterCat(e.target.value)}>
          <option value="">كل التصنيفات</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <label className="inline">
          <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> إظهار الموقوفة
        </label>
        <span className="muted small">{visible.length} منتج</span>
      </div>
      <ErrorBox error={error} />
      {!categories.length && <p className="muted">ابدأ بإضافة تصنيف من صفحة التصنيفات.</p>}

      <div className="product-grid">
        {visible.map((p) => (
          <button key={p.id} className={`product-card ${p.isActive ? '' : 'inactive'}`} onClick={() => edit(p)}>
            <div className="product-img">
              {p.imageUrl ? <img src={imageSrc(p.imageUrl)!} alt="" /> : <span className="placeholder" aria-hidden>{p.name.trim().charAt(0)}</span>}
            </div>
            <div className="product-info">
              <strong>{p.name}</strong>
              <span className="muted small">{catName[p.categoryId]}{p.isActive ? '' : ' · موقوف'}</span>
              <span className="price">{sar(p.price)}</span>
            </div>
          </button>
        ))}
      </div>

      {form && (
        <ProductModal
          form={form}
          setForm={setForm}
          categories={categories}
          groups={groups}
          branches={branches}
          product={products.find((p) => p.id === form.id)}
          onClose={() => setForm(null)}
          onSaved={load}
        />
      )}
    </Shell>
  );
}

function ProductModal({ form, setForm, categories, groups, branches, product, onClose, onSaved }: {
  form: Form;
  setForm: (f: Form) => void;
  categories: Category[];
  groups: ModifierGroup[];
  branches: Branch[];
  product?: Product;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm({ ...form, [k]: v });

  useEffect(() => {
    if (!file) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  async function save() {
    setError(null);
    if (!form.name.trim()) return setError('اسم المنتج مطلوب');
    if (!form.categoryId) return setError('اختر التصنيف');
    if (form.price === '' || isNaN(parseFloat(form.price))) return setError('السعر مطلوب');
    setBusy(true);
    try {
      const body = {
        categoryId: form.categoryId,
        name: form.name.trim(),
        nameEn: form.nameEn.trim() || undefined,
        description: form.description.trim() || undefined,
        sku: form.sku.trim() || undefined,
        price: toHalalas(form.price),
        kitchenStation: form.kitchenStation.trim() || undefined,
        calories: form.calories.trim() ? Math.max(0, parseInt(form.calories) || 0) : null,
        sortOrder: parseInt(form.sortOrder) || 0,
        isActive: form.isActive,
        modifierGroupIds: form.modifierGroupIds,
      };
      const saved = form.id
        ? await put<Product>(`/admin/menu/products/${form.id}`, body)
        : await post<Product>('/admin/menu/products', body);
      if (file) {
        const fd = new FormData();
        fd.append('file', file);
        await api(`/admin/menu/products/${saved.id}/image`, { method: 'POST', body: fd });
      }
      await onSaved();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function removeImage() {
    if (!form.id) return;
    setBusy(true);
    try {
      await del(`/admin/menu/products/${form.id}/image`);
      set('imageUrl', null);
      await onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const toggleGroup = (id: string) =>
    set('modifierGroupIds', form.modifierGroupIds.includes(id)
      ? form.modifierGroupIds.filter((g) => g !== id)
      : [...form.modifierGroupIds, id]);

  const shownImage = preview ?? imageSrc(form.imageUrl);

  return (
    <Modal
      title={form.id ? `تعديل: ${form.name}` : 'منتج جديد'}
      onClose={onClose}
      footer={
        <>
          <ErrorBox error={error} />
          <button className="btn" onClick={onClose}>إلغاء</button>
          <button className="btn primary" onClick={save} disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ'}</button>
        </>
      }
    >
      <div className="form-grid">
        <div className="image-field">
          <div className="product-img large">
            {shownImage ? <img src={shownImage} alt="" /> : <span className="placeholder" aria-hidden>{(form.name || '؟').trim().charAt(0)}</span>}
          </div>
          <label className="btn small">
            {shownImage ? 'تغيير الصورة' : 'رفع صورة'}
            <input type="file" accept="image/jpeg,image/png,image/webp" hidden
              onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </label>
          {form.imageUrl && !file && <button className="btn ghost small" onClick={removeImage}>حذف الصورة</button>}
          <span className="muted small">JPG / PNG / WEBP حتى 2 ميجابايت، مربعة يفضّل</span>
        </div>

        <div className="fields">
          <label>الاسم بالعربية *<input value={form.name} onChange={(e) => set('name', e.target.value)} /></label>
          <label>الاسم بالإنجليزية<input value={form.nameEn} dir="ltr" onChange={(e) => set('nameEn', e.target.value)} /></label>
          <div className="row-2">
            <label>التصنيف *
              <select value={form.categoryId} onChange={(e) => set('categoryId', e.target.value)}>
                <option value="">— اختر —</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}{c.isActive ? '' : ' (موقوف)'}</option>)}
              </select>
            </label>
            <label>السعر شامل الضريبة (ر.س) *
              <input type="number" min="0" step="0.01" value={form.price} dir="ltr" onChange={(e) => set('price', e.target.value)} />
            </label>
          </div>
          <div className="row-2">
            <label>رمز الصنف (SKU)<input value={form.sku} dir="ltr" onChange={(e) => set('sku', e.target.value)} /></label>
            <label>قسم المطبخ
              <input value={form.kitchenStation} list="stations" placeholder="مثل: مشويات" onChange={(e) => set('kitchenStation', e.target.value)} />
            </label>
          </div>
          <div className="row-2 desc-row">
            <label>الوصف (يظهر في المنيو الإلكتروني)<textarea rows={2} value={form.description} onChange={(e) => set('description', e.target.value)} placeholder="مثل: إسبريسو مزدوج مع حليب مبخّر" /></label>
            <label>السعرات الحرارية
              <input type="number" min="0" inputMode="numeric" value={form.calories} dir="ltr" placeholder="مثال: 190" onChange={(e) => set('calories', e.target.value)} />
            </label>
          </div>
          <div className="row-2">
            <label>ترتيب العرض<input type="number" value={form.sortOrder} dir="ltr" onChange={(e) => set('sortOrder', e.target.value)} /></label>
            <label className="inline check">
              <input type="checkbox" checked={form.isActive} onChange={(e) => set('isActive', e.target.checked)} /> متاح للبيع
            </label>
          </div>
        </div>
      </div>

      <h3>مجموعات الإضافات</h3>
      {groups.length ? (
        <div className="chips">
          {groups.map((g) => (
            <label key={g.id} className={`chip ${form.modifierGroupIds.includes(g.id) ? 'on' : ''}`}>
              <input type="checkbox" hidden checked={form.modifierGroupIds.includes(g.id)} onChange={() => toggleGroup(g.id)} />
              {g.name} <span className="muted small">({g.modifiers.filter((m) => m.isActive !== false).length})</span>
            </label>
          ))}
        </div>
      ) : <p className="muted small">لا توجد مجموعات — أضفها من صفحة الإضافات.</p>}

      {product && branches.length > 0 && <BranchPrices product={product} branches={branches} onChanged={onSaved} />}

      <datalist id="stations">
        <option value="مشويات" /><option value="مقلي" /><option value="مشروبات" /><option value="حلويات" /><option value="سلطات" />
      </datalist>
    </Modal>
  );
}

/** سعر خاص لكل فرع أو إيقاف المنتج فيه */
function BranchPrices({ product, branches, onChanged }: { product: Product; branches: Branch[]; onChanged: () => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  const current = (bId: string) => product.branchPrices.find((b) => b.branchId === bId);

  async function update(branchId: string, price: number | null, isAvailable: boolean) {
    setError(null);
    try {
      await put(`/admin/menu/products/${product.id}/branch-price`, { branchId, price, isAvailable });
      await onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <>
      <h3>الأسعار حسب الفرع</h3>
      <ErrorBox error={error} />
      <table>
        <thead><tr><th>الفرع</th><th>السعر</th><th>متاح</th></tr></thead>
        <tbody>
          {branches.map((b) => {
            const bp = current(b.id);
            return (
              <tr key={b.id}>
                <td>{b.name}</td>
                <td>
                  <input
                    type="number" step="0.01" min="0" dir="ltr" className="narrow"
                    placeholder={toRiyals(product.price)}
                    defaultValue={bp && bp.price !== product.price ? toRiyals(bp.price) : ''}
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      const newPrice = v === '' ? null : toHalalas(v);
                      const old = bp && bp.price !== product.price ? bp.price : null;
                      if (newPrice !== old) update(b.id, newPrice, bp?.isAvailable ?? true);
                    }}
                  />
                </td>
                <td>
                  <input type="checkbox" checked={bp?.isAvailable ?? true}
                    onChange={(e) => update(b.id, bp && bp.price !== product.price ? bp.price : null, e.target.checked)} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="muted small">اترك السعر فارغًا لاستخدام السعر الأساسي.</p>
    </>
  );
}
