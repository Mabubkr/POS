'use client';
import { BranchPicker } from '../../components/SearchSelect';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import { api, Branch, del, post, put, sar } from '../../lib/api';
import { InvCategory, InvItem, ITEM_TYPES, ItemType, qtyLabel, unitCostLabel } from '../../lib/inventory';
import { FRANCHISE_POLICY, SUPPLY_MODE } from '../../lib/supply';
import LinesEditor from '../../components/LinesEditor';

interface Form {
  id?: string;
  name: string; nameEn: string; sku: string; sapCode: string; type: ItemType; categoryId: string;
  baseUnit: string; purchaseUnit: string; purchaseFactor: string; storageUnit: string; storageFactor: string;
  reorderLevel: string; isActive: boolean;
  supplyMode: string; franchisePolicy: string; shelfLifeDays: string; unitWeightKg: string;
  recipeOutput: string; recipe: { itemId: string; quantity: string }[];
}
/** الوحدات الشائعة، وتحويلات وحدة الشراء المعروفة إلى الوحدة الأساسية */
const UNITS: { group: string; units: string[] }[] = [
  { group: 'وزن', units: ['جم', 'كجم'] },
  { group: 'حجم', units: ['مل', 'لتر'] },
  { group: 'عدد', units: ['حبة', 'شريحة', 'رغيف', 'علبة', 'كيس', 'باكيت', 'كرتون'] },
];
const KNOWN_UNITS = UNITS.flatMap((g) => g.units);
/** وحدات يُعرف وزنها (الحجم بكثافة الماء تقريبًا): لا تحتاج «وزن الوحدة» لحساب حمولة الرحلات */
const WEIGHED = ['جم', 'كجم', 'مل', 'لتر'];
const CONVERSIONS: Record<string, Record<string, number>> = {
  جم: { كجم: 1000 },
  مل: { لتر: 1000 },
};

/** قائمة وحدات مع خيار "أخرى" لكتابة وحدة غير موجودة */
function UnitSelect({ value, onChange, allowEmpty }: { value: string; onChange: (v: string) => void; allowEmpty?: boolean }) {
  const custom = value !== '' && !KNOWN_UNITS.includes(value);
  const [other, setOther] = useState(custom);
  return (
    <div className="unit-select">
      <select value={other ? '__other' : value} onChange={(e) => {
        if (e.target.value === '__other') { setOther(true); onChange(''); } else { setOther(false); onChange(e.target.value); }
      }}>
        {allowEmpty && <option value="">— بدون —</option>}
        {UNITS.map((g) => (
          <optgroup key={g.group} label={g.group}>
            {g.units.map((u) => <option key={u} value={u}>{u}</option>)}
          </optgroup>
        ))}
        <option value="__other">أخرى…</option>
      </select>
      {other && <input value={value} autoFocus placeholder="اكتب الوحدة" onChange={(e) => onChange(e.target.value)} />}
    </div>
  );
}

const empty: Form = {
  name: '', nameEn: '', sku: '', sapCode: '', type: 'RAW', categoryId: '', baseUnit: 'جم', purchaseUnit: '', purchaseFactor: '',
  storageUnit: '', storageFactor: '',
  reorderLevel: '', isActive: true, recipeOutput: '', recipe: [],
  supplyMode: 'WAREHOUSE', franchisePolicy: 'MANDATORY', shelfLifeDays: '', unitWeightKg: '',
};

export default function InventoryItemsPage() {
  const [items, setItems] = useState<InvItem[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branchId, setBranchId] = useState('');
  const [search, setSearch] = useState('');
  const [cats, setCats] = useState<InvCategory[]>([]);
  const [catFilter, setCatFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [manageCats, setManageCats] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [i, b, c] = await Promise.all([
        api<InvItem[]>('/admin/inventory/items'), api<Branch[]>('/admin/branches'), api<InvCategory[]>('/admin/inventory/categories'),
      ]);
      setItems(i);
      setCats(c);
      setBranches(b);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const rows = useMemo(() => items
    .filter((i) => !search || i.name.includes(search) || (i.sku ?? '').includes(search.toUpperCase()) || (i.sapCode ?? '') === search || (i.category ?? '').includes(search))
    .filter((i) => !catFilter || (catFilter === 'none' ? !i.categoryId : i.categoryId === catFilter))
    .filter((i) => !typeFilter || i.type === typeFilter)
    .map((i) => {
      const lvl = branchId ? i.levels.find((l) => l.branchId === branchId) : null;
      const qty = branchId ? Number(lvl?.quantity ?? 0) : Number(i.totalQty);
      const value = branchId ? lvl?.value ?? 0 : i.totalValue;
      const avg = qty > 0 ? value / qty : Number(i.avgCost);
      return { ...i, qty, value, avg, low: i.reorderLevel != null && qty < Number(i.reorderLevel) };
    }), [items, search, branchId, catFilter, typeFilter]);
  const total = rows.reduce((s, r) => s + r.value, 0);

  const edit = (i: InvItem) => setForm({
    id: i.id, name: i.name, nameEn: i.nameEn ?? '', sku: i.sku ?? '', sapCode: i.sapCode ?? '', type: i.type, categoryId: i.categoryId ?? '',
    baseUnit: i.baseUnit, purchaseUnit: i.purchaseUnit ?? '', purchaseFactor: i.purchaseUnit ? i.purchaseFactor : '',
    storageUnit: i.storageUnit ?? '', storageFactor: i.storageUnit ? i.storageFactor : '',
    reorderLevel: i.reorderLevel ?? '', isActive: i.isActive,
    supplyMode: i.supplyMode ?? 'WAREHOUSE', franchisePolicy: i.franchisePolicy ?? 'MANDATORY', shelfLifeDays: i.shelfLifeDays ? String(i.shelfLifeDays) : '',
    unitWeightKg: i.unitWeightKg ? String(Number(i.unitWeightKg)) : '',
    recipeOutput: i.productionRecipe?.outputQty ?? '', recipe: i.productionRecipe?.lines ?? [],
  });

  async function save() {
    if (!form) return;
    setError(null);
    if (!form.name.trim() || !form.baseUnit.trim()) return setError('الاسم والوحدة الأساسية مطلوبان');
    setBusy(true);
    try {
      const body = {
        name: form.name, nameEn: form.nameEn || undefined, sku: form.sku || undefined, sapCode: form.sapCode || undefined, type: form.type,
        categoryId: form.categoryId || null, baseUnit: form.baseUnit, purchaseUnit: form.purchaseUnit || undefined,
        purchaseFactor: form.purchaseUnit ? form.purchaseFactor : undefined,
        storageUnit: form.storageUnit || undefined, storageFactor: form.storageUnit ? form.storageFactor : undefined,
        reorderLevel: form.reorderLevel || undefined, isActive: form.isActive,
        supplyMode: form.supplyMode, franchisePolicy: form.franchisePolicy,
        shelfLifeDays: form.shelfLifeDays ? Number(form.shelfLifeDays) : null,
        unitWeightKg: WEIGHED.includes(form.baseUnit) ? null : form.unitWeightKg || null,
      };
      const saved = form.id ? await put<InvItem>(`/admin/inventory/items/${form.id}`, body) : await post<InvItem>('/admin/inventory/items', body);
      if (form.type === 'PREPARED' && form.recipeOutput && form.recipe.length) {
        await put(`/admin/inventory/items/${saved.id}/production-recipe`, { outputQty: form.recipeOutput, lines: form.recipe });
      }
      setForm(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const unitOf = (id: string) => items.find((i) => i.id === id)?.baseUnit ?? '';

  return (
    <Shell title="أصناف المخزون" exportInfo={branchId ? `الفرع: ${branches.find((b) => b.id === branchId)?.name ?? ''}` : 'كل الفروع'}
      actions={<>
        <button className="btn" onClick={() => setManageCats(true)}>التصنيفات</button>
        <button className="btn primary" onClick={() => setForm({ ...empty, categoryId: catFilter && catFilter !== 'none' ? catFilter : '' })}>+ صنف</button>
      </>}>
      <div className="toolbar">
        <input placeholder="بحث بالاسم أو التصنيف أو الكود" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select value={catFilter} onChange={(e) => setCatFilter(e.target.value)} aria-label="التصنيف">
          <option value="">كل التصنيفات</option>
          {cats.map((c) => <option key={c.id} value={c.id}>{c.level ? '\u00A0\u00A0\u21B3 ' : ''}{c.name} ({c.itemCount})</option>)}
          <option value="none">بدون تصنيف</option>
        </select>
        <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} aria-label="النوع">
          <option value="">كل الأنواع</option>
          {Object.entries(ITEM_TYPES).map(([k, t]) => <option key={k} value={k}>{t.prefix} · {t.label}</option>)}
        </select>
        <BranchPicker branches={branches} value={branchId} onChange={(v) => setBranchId(v)} allLabel="كل الفروع" />
        <span className="muted small">{rows.length} صنف · قيمة المخزون {sar(total)}</span>
      </div>
      <ErrorBox error={form ? null : error} />
      <div className="card">
        <table>
          <thead><tr><th>الصنف</th><th>التصنيف</th><th>النوع</th><th>الرصيد</th><th>متوسط التكلفة</th><th>القيمة</th><th></th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={r.isActive ? '' : 'dim'}>
                <td><strong>{r.name}</strong>{(r.sku || r.sapCode) && <div className="muted small mono">{r.sku}{r.sapCode && ` · SAP ${r.sapCode}`}</div>}</td>
                <td className="small">{r.category ?? <span className="faint">—</span>}</td>
                <td className="small">{ITEM_TYPES[r.type]?.label ?? r.type}</td>
                <td className={r.qty < 0 ? 'neg' : ''}>
                  {qtyLabel(r.qty, r.baseUnit)}
                  {r.low && <span className="badge b-warn">تحت حد الطلب</span>}
                  {/* الرصيد بوحدة التخزين (أو الشراء إن لم تُحدَّد) لتسهيل الجرد */}
                  {(r.storageUnit || r.purchaseUnit) && (
                    <div className="muted small">≈ {r.storageUnit && Number(r.storageFactor) > 0
                      ? qtyLabel((r.qty / Number(r.storageFactor)).toFixed(2), r.storageUnit)
                      : qtyLabel((r.qty / Number(r.purchaseFactor)).toFixed(2), r.purchaseUnit!)}</div>
                  )}
                </td>
                <td className="small">{unitCostLabel(r.avg, r.baseUnit)}</td>
                <td>{sar(r.value)}</td>
                <td><button className="btn small" onClick={() => edit(r)}>تعديل</button></td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={7} className="muted">لا توجد أصناف — أضفها هنا أو من صفحة الاستيراد</td></tr>}
          </tbody>
        </table>
      </div>

      {form && (
        <Modal title={form.id ? `تعديل: ${form.name}` : 'صنف مخزون جديد'} onClose={() => setForm(null)}
          footer={<>
            <ErrorBox error={error} />
            <button className="btn" onClick={() => setForm(null)}>إلغاء</button>
            <button className="btn primary" disabled={busy} onClick={save}>حفظ</button>
          </>}>
          <div className="fields">
            <div className="row-2">
              <label>الاسم *<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
              <label>بالإنجليزية<input dir="ltr" value={form.nameEn} onChange={(e) => setForm({ ...form, nameEn: e.target.value })} /></label>
            </div>
            <div className="row-2">
              <label>النوع
                <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as ItemType })}>
                  {Object.entries(ITEM_TYPES).map(([k, t]) => <option key={k} value={k}>{t.prefix} · {t.label} — {t.hint}</option>)}
                </select>
              </label>
              <label>التصنيف
                <select value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}>
                  <option value="">— بدون تصنيف —</option>
                  {cats.filter((c) => c.isActive || c.id === form.categoryId).map((c) => <option key={c.id} value={c.id}>{c.path}</option>)}
                </select>
              </label>
            </div>
            <div className="row-2">
              <label>وحدة الاستهلاك * (الأساسية للوصفات)
                <UnitSelect value={form.baseUnit} onChange={(baseUnit) => setForm({
                  ...form, baseUnit,
                  purchaseFactor: CONVERSIONS[baseUnit]?.[form.purchaseUnit] ? String(CONVERSIONS[baseUnit][form.purchaseUnit]) : form.purchaseFactor,
                })} />
              </label>
              <label>الكود
                {form.id && form.sku
                  ? <input dir="ltr" value={form.sku} readOnly title="الكود ثابت لا يتغير" />
                  : <input dir="ltr" value={form.sku} placeholder={`تلقائي ${ITEM_TYPES[form.type].prefix}-0001`} onChange={(e) => setForm({ ...form, sku: e.target.value.toUpperCase() })} />}
              </label>
            </div>
            <div className="row-2">
              <label>وحدة الشراء (اختياري)
                <UnitSelect allowEmpty value={form.purchaseUnit} onChange={(purchaseUnit) => setForm({
                  ...form, purchaseUnit,
                  // تحويل معروف (كجم→جم، لتر→مل) يُعبّأ تلقائيًا
                  purchaseFactor: CONVERSIONS[form.baseUnit]?.[purchaseUnit] ? String(CONVERSIONS[form.baseUnit][purchaseUnit]) : form.purchaseFactor,
                })} />
              </label>
              <label>كم {form.baseUnit || 'وحدة'} في وحدة الشراء
                <input dir="ltr" inputMode="decimal" disabled={!form.purchaseUnit} value={form.purchaseFactor}
                  placeholder="مثال: 10000" onChange={(e) => setForm({ ...form, purchaseFactor: e.target.value })} />
              </label>
            </div>
            <div className="row-2">
              <label>وحدة التخزين والجرد (اختياري)
                <UnitSelect allowEmpty value={form.storageUnit} onChange={(storageUnit) => setForm({
                  ...form, storageUnit,
                  storageFactor: CONVERSIONS[form.baseUnit]?.[storageUnit] ? String(CONVERSIONS[form.baseUnit][storageUnit]) : form.storageFactor,
                })} />
              </label>
              <label>كم {form.baseUnit || 'وحدة'} في وحدة التخزين
                <input dir="ltr" inputMode="decimal" disabled={!form.storageUnit} value={form.storageFactor}
                  placeholder="مثال: 1000" onChange={(e) => setForm({ ...form, storageFactor: e.target.value })} />
              </label>
            </div>
            <div className="row-2">
              <label>رقم الصنف في SAP
                <input dir="ltr" value={form.sapCode} placeholder="يُربط عند تفعيل SAP" onChange={(e) => setForm({ ...form, sapCode: e.target.value })} />
              </label>
              <label>الصلاحية بالأيام من الاستلام
                <input dir="ltr" inputMode="numeric" value={form.shelfLifeDays} placeholder="اختياري" onChange={(e) => setForm({ ...form, shelfLifeDays: e.target.value.replace(/\D/g, '') })} />
              </label>
            </div>
            {!WEIGHED.includes(form.baseUnit) && (
              <label>وزن الوحدة ({form.baseUnit || 'الوحدة'}) بالكيلو — لتقدير حمولة الرحلات
                <input dir="ltr" inputMode="decimal" value={form.unitWeightKg} placeholder="مثلًا: 0.25" onChange={(e) => setForm({ ...form, unitWeightKg: e.target.value })} />
              </label>
            )}
            <div className="row-2">
              <label>التوريد للفروع
                <select value={form.supplyMode} onChange={(e) => setForm({ ...form, supplyMode: e.target.value })}>
                  {Object.entries(SUPPLY_MODE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <label>شراء فروع الامتياز
                <select value={form.franchisePolicy} onChange={(e) => setForm({ ...form, franchisePolicy: e.target.value })}>
                  {Object.entries(FRANCHISE_POLICY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
            </div>
            <div className="row-2">
              <label>حد إعادة الطلب ({form.baseUnit})<input dir="ltr" inputMode="decimal" value={form.reorderLevel} onChange={(e) => setForm({ ...form, reorderLevel: e.target.value })} /></label>
              <label className="inline check"><input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} /> نشط</label>
            </div>
          </div>

          {form.type === 'PREPARED' && (
            <>
              <h3>وصفة التصنيع</h3>
              <label className="inline">الناتج القياسي
                <input dir="ltr" className="narrow" inputMode="decimal" value={form.recipeOutput} onChange={(e) => setForm({ ...form, recipeOutput: e.target.value })} />
                {form.baseUnit}
              </label>
              <LinesEditor
                items={items.filter((i) => i.id !== form.id)}
                lines={form.recipe}
                onChange={(recipe) => setForm({ ...form, recipe })}
                unitOf={unitOf}
              />
            </>
          )}
          <p className="muted small">
            ثلاث وحدات لكل صنف: الشراء (كما يأتي من المورد)، التخزين (كما يُعدّ في الجرد)، والاستهلاك (أصغر وحدة، وبها تُكتب الوصفات).
            مثال حليب: الشراء كرتون (12000 مل)، التخزين لتر (1000 مل)، الاستهلاك مل. وكل الأرصدة تُحفظ بوحدة الاستهلاك.
          </p>
        </Modal>
      )}
      {manageCats && <CategoriesModal cats={cats} onClose={() => setManageCats(false)} onChanged={load} />}
    </Shell>
  );
}

/** إدارة تصنيفات المخزون: إضافة، إعادة تسمية، ترتيب، إيقاف، حذف */
function CategoriesModal({ cats, onClose, onChanged }: { cats: InvCategory[]; onClose: () => void; onChanged: () => Promise<void> | void }) {
  const [name, setName] = useState('');
  const [parentId, setParentId] = useState('');
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try { await fn(); await onChanged(); } catch (e) { setError((e as Error).message); }
  };
  const add = () => name.trim() && run(async () => { await post('/admin/inventory/categories', { name, sortOrder: cats.length, parentId: parentId || undefined }); setName(''); });
  return (
    <Modal title="تصنيفات المخزون" onClose={onClose} footer={<><ErrorBox error={error} /><button className="btn" onClick={onClose}>إغلاق</button></>}>
      <div className="toolbar">
        <input value={name} placeholder="تصنيف جديد: لحوم، خضار، ألبان، مخبوزات، تغليف…" onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && add()} style={{ flex: 1 }} />
        <select value={parentId} onChange={(e) => setParentId(e.target.value)} aria-label="المجموعة الرئيسية">
          <option value="">— مجموعة رئيسية —</option>
          {cats.filter((c) => !c.parentId).map((c) => <option key={c.id} value={c.id}>داخل: {c.name}</option>)}
        </select>
        <button className="btn primary" onClick={add} disabled={!name.trim()}>إضافة</button>
      </div>
      <table>
        <thead><tr><th>التصنيف</th><th>الأصناف</th><th>الحالة</th><th></th></tr></thead>
        <tbody>
          {cats.map((c, i) => (
            <tr key={c.id} className={c.isActive ? '' : 'dim'}>
              <td>
                {edit[c.id] !== undefined
                  ? <input autoFocus value={edit[c.id]} onChange={(e) => setEdit({ ...edit, [c.id]: e.target.value })}
                      onKeyDown={(e) => e.key === 'Enter' && run(async () => { await put(`/admin/inventory/categories/${c.id}`, { name: edit[c.id] }); const n = { ...edit }; delete n[c.id]; setEdit(n); })} />
                  : <strong style={{ paddingInlineStart: c.level ? 22 : 0 }}>{c.level ? '\u21B3 ' : ''}{c.name}</strong>}
                {edit[c.id] === undefined && !cats.some((x) => x.parentId === c.id) && (
                  <select className="small" style={{ marginInlineStart: 8 }} value={c.parentId ?? ''} aria-label="نقل"
                    onChange={(e) => run(() => put(`/admin/inventory/categories/${c.id}`, { name: c.name, parentId: e.target.value || null }))}>
                    <option value="">— رئيسية —</option>
                    {cats.filter((x) => !x.parentId && x.id !== c.id).map((x) => <option key={x.id} value={x.id}>داخل: {x.name}</option>)}
                  </select>
                )}
              </td>
              <td>{c.itemCount}</td>
              <td>
                <label className="inline"><input type="checkbox" checked={c.isActive}
                  onChange={(e) => run(() => put(`/admin/inventory/categories/${c.id}`, { name: c.name, isActive: e.target.checked }))} /> نشط</label>
              </td>
              <td className="row-actions">
                <button className="btn ghost small" disabled={i === 0} aria-label="أعلى"
                  onClick={() => run(async () => {
                    const prev = cats[i - 1];
                    await put(`/admin/inventory/categories/${c.id}`, { name: c.name, sortOrder: i - 1 });
                    await put(`/admin/inventory/categories/${prev.id}`, { name: prev.name, sortOrder: i });
                  })}>↑</button>
                {edit[c.id] !== undefined
                  ? <button className="btn small primary" onClick={() => run(async () => { await put(`/admin/inventory/categories/${c.id}`, { name: edit[c.id] }); const n = { ...edit }; delete n[c.id]; setEdit(n); })}>حفظ</button>
                  : <button className="btn small" onClick={() => setEdit({ ...edit, [c.id]: c.name })}>تعديل</button>}
                <button className="btn ghost small" onClick={() => confirm(`حذف "${c.name}"؟ ستبقى أصنافه بدون تصنيف.`) && run(() => del(`/admin/inventory/categories/${c.id}`))}>حذف</button>
              </td>
            </tr>
          ))}
          {!cats.length && <tr><td colSpan={4} className="empty">لا توجد تصنيفات بعد</td></tr>}
        </tbody>
      </table>
      <p className="faint small">تُنقل "المجموعات" المكتوبة سابقًا في الأصناف إلى تصنيفات تلقائيًا.</p>
    </Modal>
  );
}
