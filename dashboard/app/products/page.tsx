'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import {
  api, Branch, Category, del, getSession, hasFeature, imageSrc, ModifierGroup, post, Product, put, sar, toHalalas, toRiyals,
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
  kind: 'FG' | 'RD';
  shortName: string;
  sapCode: string;
  stockItemId: string;
  // مقاس تحت منتج أب
  parentId: string | null;
  sizeName: string;
  sizeCode: string;
  // مقاسات المنتج الأب (تُحفظ معه)
  sizes: SizeRow[];
  // التجزئة (خاصية retail): '' = بالحبة
  measureUnit: '' | 'KG' | 'L' | 'M';
  scaleCode: string;
  barcodes: BarcodeRow[];
}
interface BarcodeRow { code: string; packQty: string }

/** وحدات البيع بالقياس: السعر في النموذج لكل وحدة كاملة */
const MEASURE_UNITS: { value: Form['measureUnit']; label: string; per: string }[] = [
  { value: '', label: 'بالحبة', per: '' },
  { value: 'KG', label: 'بالوزن (كيلو)', per: 'الكيلو' },
  { value: 'L', label: 'بالحجم (لتر)', per: 'اللتر' },
  { value: 'M', label: 'بالطول (متر)', per: 'المتر' },
];
const perUnit = (u?: string | null) => MEASURE_UNITS.find((x) => x.value === (u ?? ''))?.per ?? '';
interface SizeRow { id?: string; sizeName: string; sizeCode: string; price: string; isActive: boolean }
interface StockOpt { id: string; name: string; sku: string | null; type: string; isActive: boolean }

/** اقتراحات المقاسات الشائعة ورموزها */
const SIZE_PRESETS: [string, string][] = [['صغير', 'S'], ['وسط', 'M'], ['كبير', 'L']];

const emptyForm = (categoryId = ''): Form => ({
  categoryId, name: '', nameEn: '', description: '', sku: '', price: '', kitchenStation: '', calories: '',
  sortOrder: '0', isActive: true, modifierGroupIds: [], imageUrl: null,
  kind: 'FG', shortName: '', sapCode: '', stockItemId: '', parentId: null, sizeName: '', sizeCode: '', sizes: [],
  measureUnit: '', scaleCode: '', barcodes: [],
});

const sizesOf = (all: Product[], id: string) => all.filter((x) => x.parentId === id).sort((a, b) => a.sortOrder - b.sortOrder || a.price - b.price);

export default function ProductsPage() {
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [groups, setGroups] = useState<ModifierGroup[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [filterCat, setFilterCat] = useState('');
  const [search, setSearch] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const [stockItems, setStockItems] = useState<StockOpt[]>([]);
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
    api<StockOpt[]>('/admin/inventory/items').then(setStockItems).catch(() => undefined);
  }, []);

  useEffect(() => { load(); }, [load]);

  const catName = useMemo(() => Object.fromEntries(categories.map((c) => [c.id, c.name])), [categories]);
  // المقاسات تظهر داخل منتجها الأب لا في الشبكة
  const visible = products.filter((p) => !p.parentId &&
    (showInactive || p.isActive) &&
    (!filterCat || p.categoryId === filterCat) &&
    (!search || p.name.includes(search) || (p.nameEn ?? '').toLowerCase().includes(search.toLowerCase())
      || (!!p.sku && p.sku.includes(search.toUpperCase())) || p.sapCode === search
      || products.some((c) => c.parentId === p.id && !!c.sku && c.sku === search.toUpperCase())),
  );

  const edit = (p: Product) => setForm({
    id: p.id, categoryId: p.categoryId, name: p.name, nameEn: p.nameEn ?? '', description: p.description ?? '',
    sku: p.sku ?? '', price: toRiyals(p.price), kitchenStation: p.kitchenStation ?? '', calories: p.calories != null ? String(p.calories) : '', sortOrder: String(p.sortOrder),
    isActive: p.isActive, modifierGroupIds: p.modifierGroupIds, imageUrl: p.imageUrl,
    kind: p.kind ?? 'FG', shortName: p.shortName ?? '', sapCode: p.sapCode ?? '', stockItemId: p.stockItemId ?? '',
    parentId: p.parentId, sizeName: p.sizeName ?? '', sizeCode: p.sizeCode ?? '',
    sizes: sizesOf(products, p.id).map((z) => ({ id: z.id, sizeName: z.sizeName ?? '', sizeCode: z.sizeCode ?? '', price: toRiyals(z.price), isActive: z.isActive })),
    measureUnit: p.measureUnit ?? '', scaleCode: p.scaleCode ?? '',
    barcodes: (p.barcodes ?? []).map((b) => ({ code: b.code, packQty: String(b.packQty) })),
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
        {visible.map((p) => {
          const sizes = sizesOf(products, p.id).filter((z) => z.isActive);
          return (
          <button key={p.id} className={`product-card ${p.isActive ? '' : 'inactive'}`} onClick={() => edit(p)}>
            <div className="product-img">
              {p.imageUrl ? <img src={imageSrc(p.imageUrl)!} alt="" /> : <span className="placeholder" aria-hidden>{p.name.trim().charAt(0)}</span>}
            </div>
            <div className="product-info">
              <strong>{p.name}</strong>
              <span className="muted small">
                <span className="mono">{p.sku}</span> · {catName[p.categoryId]}{p.kind === 'RD' ? ' · جاهز' : ''}{p.isActive ? '' : ' · موقوف'}
              </span>
              <span className="price">
                {sizes.length ? `${sizes.map((z) => z.sizeCode).join(' / ')} · ${sar(Math.min(...sizes.map((z) => z.price)))}+` : sar(p.price)}
                {p.measureUnit ? ` / ${perUnit(p.measureUnit)}` : ''}
              </span>
            </div>
          </button>
          );
        })}
      </div>

      {form && (
        <ProductModal
          form={form}
          setForm={setForm}
          categories={categories}
          groups={groups}
          branches={branches}
          products={products}
          stockItems={stockItems}
          onOpen={edit}
          product={products.find((p) => p.id === form.id)}
          onClose={() => setForm(null)}
          onSaved={load}
        />
      )}
    </Shell>
  );
}

function ProductModal({ form, setForm, categories, groups, branches, products, stockItems, onOpen, product, onClose, onSaved }: {
  form: Form;
  setForm: (f: Form) => void;
  categories: Category[];
  groups: ModifierGroup[];
  branches: Branch[];
  products: Product[];
  stockItems: StockOpt[];
  onOpen: (p: Product) => void;
  product?: Product;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm({ ...form, [k]: v });
  // التجزئة: تظهر حقولها للمنشأة المفعّلة لها فقط، وللصنف بلا مقاسات
  const retail = hasFeature(getSession(), 'retail') && getSession()?.company.features != null;
  const canRetail = retail && !form.parentId && !form.sizes.some((z) => z.id || z.sizeName.trim());

  // صيغ ملصقات الموازين: لفحص كود الميزان وإظهار الطول المطلوب
  const [formats, setFormats] = useState<{ name: string; prefix: string; identityLength: number; isActive: boolean }[]>([]);
  useEffect(() => {
    if (!canRetail) return;
    api<typeof formats>('/admin/retail/label-formats').then((l) => setFormats(l.filter((f) => f.isActive))).catch(() => {});
  }, [canRetail]);
  const codeFormat = (c: string) => formats.find((f) => c.length === f.identityLength && c.startsWith(f.prefix));
  const codeHint = formats.length
    ? 'يطابق صيغة: ' + formats.map((f) => `«${f.name}» (${f.identityLength} أرقام، تبدأ بـ ${f.prefix})`).join(' أو ')
    : 'أضف صيغة من «ملصقات الموازين» أولًا';

  useEffect(() => {
    if (!file) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  async function save() {
    setError(null);
    const sizeRows = form.sizes.filter((z) => z.id || z.sizeName.trim() || z.price);
    if (!form.name.trim()) return setError('اسم المنتج مطلوب');
    if (!form.categoryId) return setError('اختر التصنيف');
    for (const z of sizeRows) {
      if (!z.sizeName.trim() || !/^[A-Za-z0-9]{1,4}$/.test(z.sizeCode) || z.price === '' || isNaN(parseFloat(z.price))) {
        return setError('أكمل كل مقاس: الاسم، الرمز (حرف أو رقم إنجليزي مثل S)، والسعر');
      }
    }
    if (new Set(sizeRows.map((z) => z.sizeCode.toUpperCase())).size !== sizeRows.length) return setError('رمز المقاس مكرر');
    const activeSizes = sizeRows.filter((z) => z.isActive);
    // المنتج ذو المقاسات لا يُباع بنفسه: سعره المرجعي أقل سعر مقاس
    const price = activeSizes.length ? String(Math.min(...activeSizes.map((z) => parseFloat(z.price)))) : form.price;
    if (price === '' || isNaN(parseFloat(price))) return setError('السعر مطلوب');
    if (form.kind === 'RD' && !form.stockItemId) return setError('اختر صنف المخزون الذي يُخصم عند بيع المنتج الجاهز');
    const barcodeRows = form.barcodes.filter((b) => b.code.trim());
    if (canRetail) {
      if (form.measureUnit && form.modifierGroupIds.length) return setError('الصنف المباع بالوزن بلا إضافات: أزل مجموعات الإضافات أو اختر «بالحبة»');
      if (form.scaleCode.trim() && !/^\d{3,10}$/.test(form.scaleCode.trim())) return setError('كود الميزان أرقام من 3 إلى 10 خانات كما يطبعه الميزان');
      if (form.scaleCode.trim() && formats.length && !codeFormat(form.scaleCode.trim())) {
        return setError(`كود الميزان لا يطابق أي صيغة. ${codeHint}. هو رقم الصنف فقط بلا الوزن ولا خانة الفحص.`);
      }
      for (const b of barcodeRows) {
        if (!/^\d{8}$|^\d{12,13}$/.test(b.code.trim())) return setError(`الباركود ${b.code} يجب أن يكون 8 أو 12 أو 13 رقمًا`);
        const q = parseInt(b.packQty || '1');
        if (!(q >= 1 && q <= 1000)) return setError(`عدد الحبات للباركود ${b.code} من 1 إلى 1000`);
      }
    }
    setBusy(true);
    try {
      const body = {
        categoryId: form.categoryId,
        name: form.name.trim(),
        nameEn: form.nameEn.trim() || undefined,
        description: form.description.trim() || undefined,
        sku: form.sku.trim() || undefined,
        price: toHalalas(price),
        kind: form.parentId ? undefined : form.kind,
        shortName: form.shortName.trim() || undefined,
        sapCode: form.sapCode.trim() || undefined,
        stockItemId: form.kind === 'RD' ? form.stockItemId : null,
        ...(form.parentId ? { sizeName: form.sizeName.trim(), sizeCode: form.sizeCode } : {}),
        kitchenStation: form.kitchenStation.trim() || undefined,
        calories: form.calories.trim() ? Math.max(0, parseInt(form.calories) || 0) : null,
        sortOrder: parseInt(form.sortOrder) || 0,
        isActive: form.isActive,
        modifierGroupIds: form.modifierGroupIds,
        // التجزئة: تُرسل فقط للمنشأة المفعّلة لها (غيرها لا يرسل شيئًا فيبقى الصنف كما هو)
        ...(canRetail ? {
          measureUnit: form.measureUnit || null,
          scaleCode: form.scaleCode.trim() || null,
          barcodes: barcodeRows.map((b) => ({ code: b.code.trim(), packQty: parseInt(b.packQty || '1') })),
        } : {}),
      };
      const saved = form.id
        ? await put<Product>(`/admin/menu/products/${form.id}`, body)
        : await post<Product>('/admin/menu/products', body);
      if (file) {
        const fd = new FormData();
        fd.append('file', file);
        await api(`/admin/menu/products/${saved.id}/image`, { method: 'POST', body: fd });
      }
      // المقاسات: منتجات تابعة لها كودها (كود الأب + الرمز) ووصفتها وسعرها
      for (const [i, z] of sizeRows.entries()) {
        const child = products.find((x) => x.id === z.id);
        const sizeBody = {
          categoryId: form.categoryId, name: form.name.trim(), price: toHalalas(z.price), parentId: saved.id,
          sizeName: z.sizeName.trim(), sizeCode: z.sizeCode.toUpperCase(), sortOrder: i, isActive: z.isActive,
          ...(child ? {
            description: child.description ?? undefined, kitchenStation: child.kitchenStation ?? undefined, calories: child.calories ?? null,
            shortName: child.shortName ?? undefined, sapCode: child.sapCode ?? undefined,
          } : { modifierGroupIds: [] }),
        };
        if (!child) await post('/admin/menu/products', sizeBody);
        else if (child.price !== sizeBody.price || child.sizeName !== sizeBody.sizeName || child.isActive !== z.isActive || child.sortOrder !== i) {
          await put(`/admin/menu/products/${child.id}`, sizeBody);
        }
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
      title={form.parentId ? `مقاس: ${form.name}` : form.id ? `تعديل: ${form.name}` : 'منتج جديد'}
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
            {form.parentId ? (
              <label>المقاس
                <span className="row-2">
                  <input value={form.sizeName} onChange={(e) => set('sizeName', e.target.value)} />
                  <input value={form.sizeCode} dir="ltr" readOnly title="رمز المقاس جزء من الكود الثابت" />
                </span>
              </label>
            ) : (
              <label>التصنيف *
                <select value={form.categoryId} onChange={(e) => set('categoryId', e.target.value)}>
                  <option value="">— اختر —</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}{c.isActive ? '' : ' (موقوف)'}</option>)}
                </select>
              </label>
            )}
            {form.sizes.some((z) => z.isActive && (z.id || z.sizeName)) ? (
              <label>السعر<input value="حسب المقاس — أدناه" disabled /></label>
            ) : (
              <label>{form.measureUnit && canRetail ? `سعر ${perUnit(form.measureUnit)} شامل الضريبة (ر.س) *` : 'السعر شامل الضريبة (ر.س) *'}
                <input type="number" min="0" step="0.01" value={form.price} dir="ltr" onChange={(e) => set('price', e.target.value)} />
              </label>
            )}
          </div>
          <div className="row-2">
            <label>الكود
              {form.id && form.sku
                ? <input value={form.sku} dir="ltr" readOnly title="الكود ثابت لا يتغير ولا يُعاد استخدامه" />
                : <input value={form.sku} dir="ltr" placeholder={`تلقائي ${form.kind}-0001`} onChange={(e) => set('sku', e.target.value.toUpperCase())} />}
            </label>
            <label>الاسم المختصر للإيصال
              <input value={form.shortName} maxLength={24} placeholder={form.name.slice(0, 24)} onChange={(e) => set('shortName', e.target.value)} />
            </label>
          </div>
          {!form.parentId && (
            <div className="row-2">
              <label>نوع المنتج
                <select value={form.kind} disabled={form.sizes.length > 0} onChange={(e) => set('kind', e.target.value as Form['kind'])}>
                  <option value="FG">FG · مُحضّر بوصفة (مشروبات، أطباق)</option>
                  <option value="RD">RD · جاهز يُباع كما هو (مياه، معجنات جاهزة)</option>
                </select>
              </label>
              {form.kind === 'RD' ? (
                <label>صنف المخزون الذي يُخصم (1 لكل بيع) *
                  <select value={form.stockItemId} onChange={(e) => set('stockItemId', e.target.value)}>
                    <option value="">— اختر —</option>
                    {stockItems.filter((i) => i.type !== 'PREPARED' && (i.isActive || i.id === form.stockItemId))
                      .sort((a, b) => Number(b.type === 'RESALE') - Number(a.type === 'RESALE'))
                      .map((i) => <option key={i.id} value={i.id}>{i.sku ? `${i.sku} · ` : ''}{i.name}</option>)}
                  </select>
                </label>
              ) : (
                <label>رقم الصنف في SAP<input value={form.sapCode} dir="ltr" placeholder="يُربط عند تفعيل SAP" onChange={(e) => set('sapCode', e.target.value)} /></label>
              )}
            </div>
          )}
          {canRetail && (
            <div className="row-2">
              <label>طريقة البيع
                <select value={form.measureUnit} onChange={(e) => set('measureUnit', e.target.value as Form['measureUnit'])}>
                  {MEASURE_UNITS.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
                </select>
              </label>
              <label>كود الميزان (كما يطبعه على الملصق)
                <input value={form.scaleCode} dir="ltr" inputMode="numeric" placeholder="مثل 2260028"
                  onChange={(e) => set('scaleCode', e.target.value.replace(/\D/g, '').slice(0, 10))} />
                <span className="muted small">{form.scaleCode && formats.length && !codeFormat(form.scaleCode) ? '⚠ ' : ''}{codeHint}</span>
              </label>
            </div>
          )}
          <div className="row-2">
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

      {!form.parentId && form.kind === 'FG' && (
        <SizesEditor rows={form.sizes} parentCode={form.sku} onChange={(sizes) => set('sizes', sizes)}
          onOpen={(id) => { const c = products.find((x) => x.id === id); if (c) onOpen(c); }} />
      )}
      {form.parentId && (() => {
        const parent = products.find((x) => x.id === form.parentId);
        return parent && (
          <p className="muted small">
            مقاس من <button className="btn ghost small" onClick={() => onOpen(parent)}>{parent.name}</button> —
            التصنيف يتبع المنتج الأب، وإضافاته تظهر مع كل مقاساته. الوصفة لكل مقاس من صفحة الوصفات.
          </p>
        );
      })()}

      <h3>{form.parentId ? 'إضافات خاصة بهذا المقاس' : 'مجموعات الإضافات'}</h3>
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

      {canRetail && <BarcodesEditor rows={form.barcodes} onChange={(barcodes) => set('barcodes', barcodes)} />}

      {product && branches.length > 0 && <BranchPrices product={product} branches={branches} onChanged={onSaved} />}

      <datalist id="stations">
        <option value="مشويات" /><option value="مقلي" /><option value="مشروبات" /><option value="حلويات" /><option value="سلطات" />
      </datalist>
    </Modal>
  );
}

/** باركودات الصنف (التجزئة): أكثر من باركود (موردون أو عبوات)، والكرتونة تضيف عدد حباتها للسلة */
function BarcodesEditor({ rows, onChange }: { rows: BarcodeRow[]; onChange: (rows: BarcodeRow[]) => void }) {
  const setRow = (i: number, patch: Partial<BarcodeRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <>
      <h3>الباركود</h3>
      <p className="muted small">الباركود المطبوع على العبوة (EAN-13 أو EAN-8 أو UPC). للكرتونة اكتب عدد الحبات فيها فتُضاف كلها بمسحة واحدة.</p>
      {rows.map((r, i) => (
        <div className="row-2" key={i}>
          <label>الباركود
            <input value={r.code} dir="ltr" inputMode="numeric" placeholder="6281000000000"
              onChange={(e) => setRow(i, { code: e.target.value.replace(/\D/g, '').slice(0, 13) })} />
          </label>
          <span className="row-2">
            <label>عدد الحبات
              <input type="number" min="1" max="1000" value={r.packQty} dir="ltr" onChange={(e) => setRow(i, { packQty: e.target.value })} />
            </label>
            <button className="btn ghost small" onClick={() => onChange(rows.filter((_, j) => j !== i))}>حذف</button>
          </span>
        </div>
      ))}
      <button className="btn small" onClick={() => onChange([...rows, { code: '', packQty: '1' }])}>+ باركود</button>
    </>
  );
}

/** مقاسات المنتج: كل مقاس منتج مستقل بكوده (FG-0101-M) ووصفته وسعره، ويختاره الكاشير بعد المنتج */
function SizesEditor({ rows, parentCode, onChange, onOpen }: {
  rows: SizeRow[]; parentCode: string; onChange: (r: SizeRow[]) => void; onOpen: (id: string) => void;
}) {
  const setRow = (i: number, patch: Partial<SizeRow>) => onChange(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const used = new Set(rows.map((r) => r.sizeCode.toUpperCase()));
  const nextPreset = SIZE_PRESETS.find(([n, c]) => !used.has(c) && !rows.some((r) => r.sizeName === n));
  const add = () => onChange([...rows, { sizeName: nextPreset?.[0] ?? '', sizeCode: nextPreset?.[1] ?? '', price: '', isActive: true }]);
  return (
    <>
      <h3>المقاسات</h3>
      {rows.length === 0 ? (
        <p className="muted small">
          بدون مقاسات يُباع المنتج بسعر واحد. أضف مقاسات (صغير/وسط/كبير) إن اختلف السعر أو الوصفة،
          فيظهر المنتج في الكاشير مرة واحدة ويُختار المقاس عند الطلب.{' '}
          <button className="btn small" onClick={() => onChange(SIZE_PRESETS.map(([n, c]) => ({ sizeName: n, sizeCode: c, price: '', isActive: true })))}>
            صغير / وسط / كبير
          </button>{' '}
          <button className="btn ghost small" onClick={add}>مقاس واحد</button>
        </p>
      ) : (
        <table>
          <thead><tr><th>المقاس</th><th>الرمز</th><th>الكود</th><th>السعر (ر.س)</th><th>متاح</th><th></th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.id ?? `new-${i}`} className={r.isActive ? '' : 'dim'}>
                <td><input value={r.sizeName} maxLength={20} placeholder="وسط" onChange={(e) => setRow(i, { sizeName: e.target.value })} /></td>
                <td>
                  <input className="narrow" dir="ltr" value={r.sizeCode} maxLength={4} readOnly={!!r.id} placeholder="M"
                    title={r.id ? 'الرمز جزء من الكود الثابت' : 'حرف أو رقم إنجليزي'} onChange={(e) => setRow(i, { sizeCode: e.target.value.toUpperCase() })} />
                </td>
                <td className="mono small">{parentCode ? `${parentCode}-${r.sizeCode || '?'}` : 'بعد الحفظ'}</td>
                <td><input className="narrow" type="number" min="0" step="0.01" dir="ltr" value={r.price} onChange={(e) => setRow(i, { price: e.target.value })} /></td>
                <td><input type="checkbox" checked={r.isActive} onChange={(e) => setRow(i, { isActive: e.target.checked })} /></td>
                <td className="row-actions">
                  {r.id
                    ? <button className="btn ghost small" onClick={() => onOpen(r.id!)} title="أسعار الفروع، الإضافات الخاصة، الاسم المختصر">تفاصيل</button>
                    : <button className="btn ghost small" onClick={() => onChange(rows.filter((_, k) => k !== i))} aria-label="حذف">✕</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rows.length > 0 && (
        <p className="muted small">
          <button className="btn small" onClick={add}>+ مقاس</button>{' '}
          المقاس المحفوظ لا يُحذف (له مبيعات)، بل يُوقف. الوصفة لكل مقاس من صفحة الوصفات بعد الحفظ.
        </p>
      )}
    </>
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
