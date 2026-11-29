'use client';

import { useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../../components/Shell';
import LinesEditor from '../../../components/LinesEditor';
import { api, put, sar } from '../../../lib/api';
import { InvItem } from '../../../lib/inventory';

interface Recipe {
  productId: string;
  name: string;
  price: number;
  netPrice: number;
  cost: number;
  costPercent: number | null;
  lines: { itemId: string; name: string; baseUnit: string; quantity: string; lossPct?: string; unitCost: string; cost: number; substitutes?: { itemId: string; name: string; quantity: string; priority: number }[] }[];
}

/** بديل مكوّن: يُستعمل بالترتيب حين لا يكفي رصيد الأساسي في الفرع */
interface Sub { itemId: string; quantity: string }

interface ModLine { itemId: string; name?: string; baseUnit?: string; quantity: string; replacesItemId: string | null; replacesName?: string | null; cost?: number | null }
interface ModRecipe {
  modifierId: string; name: string; group: string; groupId: string; products: number; price: number; netPrice: number;
  lines: ModLine[]; cost: number; costPercent: number | null;
}

export default function RecipesPage() {
  const [list, setList] = useState<Recipe[]>([]);
  const [items, setItems] = useState<InvItem[]>([]);
  const [edit, setEdit] = useState<{ productId: string; name: string; lines: { itemId: string; quantity: string; lossPct?: string }[]; subs: Record<string, Sub[]> } | null>(null);
  const [filter, setFilter] = useState<'all' | 'missing'>('all');
  const [tab, setTab] = useState<'products' | 'modifiers'>('products');
  const [mods, setMods] = useState<ModRecipe[]>([]);
  const [editMod, setEditMod] = useState<{ modifierId: string; name: string; lines: ModLine[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [r, i, m] = await Promise.all([
        api<Recipe[]>('/admin/inventory/recipes'), api<InvItem[]>('/admin/inventory/items'), api<ModRecipe[]>('/admin/inventory/modifier-recipes'),
      ]);
      setList(r);
      setItems(i);
      setMods(m);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function save() {
    if (!edit) return;
    setError(null);
    try {
      await put(`/admin/inventory/recipes/${edit.productId}`, {
        lines: edit.lines.filter((l) => l.itemId && Number(l.quantity) > 0).map((l) => ({
          ...l, lossPct: Number(l.lossPct) > 0 ? l.lossPct : undefined,
          substitutes: (edit.subs[l.itemId] ?? []).filter((s) => s.itemId && Number(s.quantity) > 0),
        })),
      });
      setEdit(null);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function saveMod() {
    if (!editMod) return;
    setError(null);
    try {
      await put(`/admin/inventory/modifier-recipes/${editMod.modifierId}`, {
        lines: editMod.lines
          .filter((l) => l.itemId && (l.replacesItemId || Number(l.quantity) > 0))
          .map((l) => (l.replacesItemId ? { itemId: l.itemId, replacesItemId: l.replacesItemId } : { itemId: l.itemId, quantity: l.quantity })),
      });
      setEditMod(null);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const setLine = (i: number, patch: Partial<ModLine>) => editMod && setEditMod({ ...editMod, lines: editMod.lines.map((l, k) => (k === i ? { ...l, ...patch } : l)) });
  const active = items.filter((i) => i.isActive);
  const unitOf = (id: string) => items.find((i) => i.id === id)?.baseUnit ?? '';
  const modRows = mods.filter((m) => filter === 'all' || !m.lines.length);
  const describe = (l: ModLine) => (l.replacesItemId ? `${l.name} بدل ${l.replacesName}` : `${l.name} ${Number(l.quantity)} ${l.baseUnit}`);

  const rows = list.filter((r) => filter === 'all' || !r.lines.length);
  const tone = (p: number | null) => (p == null ? '' : p > 40 ? 'b-err' : p > 32 ? 'b-warn' : 'b-ok');

  return (
    <Shell title="وصفات المنيو">
      <p className="muted">
        الوصفة تحدد المكونات التي تُخصم من مخزون الفرع تلقائيًا مع كل صنف مُباع، وتحسب تكلفة الطبق ونسبتها من سعر البيع
        (بمتوسط التكلفة الحالي).
      </p>
      <div className="tabs">
        <button className={`tab ${tab === 'products' ? 'on' : ''}`} onClick={() => setTab('products')}>وصفات المنتجات</button>
        <button className={`tab ${tab === 'modifiers' ? 'on' : ''}`} onClick={() => setTab('modifiers')}>وصفات الإضافات</button>
      </div>
      <div className="toolbar">
        <div className="seg">
          <button className={`btn small ${filter === 'all' ? 'on' : ''}`} onClick={() => setFilter('all')}>الكل ({tab === 'products' ? list.length : mods.length})</button>
          <button className={`btn small ${filter === 'missing' ? 'on' : ''}`} onClick={() => setFilter('missing')}>
            بدون وصفة ({tab === 'products' ? list.filter((r) => !r.lines.length).length : mods.filter((m) => !m.lines.length).length})
          </button>
        </div>
      </div>
      <ErrorBox error={edit || editMod ? null : error} />
      {tab === 'modifiers' && (
        <>
          <p className="muted small">
            وصفة الإضافة تُخصم مع كل مرة تُختار فيها مع منتج. «يُضاف» يخصم كمية ثابتة (شوت إضافي = 18 جم بن)،
            و«يستبدل» يخصم الصنف البديل بنفس كمية المكوّن في وصفة المنتج بدلًا منه (حليب شوفان بدل الحليب العادي).
            الخيارات التي لا تغيّر المخزون (مثل «بدون سكر») تُترك بلا وصفة.
          </p>
          <div className="card">
            <table>
              <thead><tr><th>الإضافة</th><th>المجموعة</th><th>السعر (قبل الضريبة)</th><th>ما يُخصم من المخزون</th><th>التكلفة</th><th>نسبة التكلفة</th><th></th></tr></thead>
              <tbody>
                {modRows.map((m) => (
                  <tr key={m.modifierId}>
                    <td><strong>{m.name}</strong></td>
                    <td className="small">{m.group}{m.products === 0 && <span className="faint"> (غير مربوطة بمنتج)</span>}</td>
                    <td>{m.price ? sar(m.netPrice) : <span className="muted">مجانًا</span>}</td>
                    <td className="small">{m.lines.map(describe).join('، ') || <span className="muted">—</span>}</td>
                    <td>{!m.lines.length ? '—' : m.lines.every((l) => l.replacesItemId) ? <span className="muted small">حسب المنتج</span> : sar(m.cost)}</td>
                    <td>{m.costPercent != null ? <span className={`badge ${tone(m.costPercent)}`}>{m.costPercent}%</span> : '—'}</td>
                    <td><button className="btn small" onClick={() => setEditMod({ modifierId: m.modifierId, name: `${m.group}: ${m.name}`, lines: m.lines.map((l) => ({ ...l, quantity: String(Number(l.quantity)) })) })}>
                      {m.lines.length ? 'تعديل' : 'إضافة وصفة'}</button></td>
                  </tr>
                ))}
                {!modRows.length && <tr><td colSpan={7} className="empty">{mods.length ? 'كل الإضافات لها وصفات' : 'لا توجد إضافات — أنشئها من المنيو ← الإضافات'}</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
      {tab === 'products' && <div className="card">
        <table>
          <thead><tr><th>الصنف</th><th>سعر البيع (قبل الضريبة)</th><th>المكونات</th><th>تكلفة الطبق</th><th>نسبة التكلفة</th><th></th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.productId}>
                <td><strong>{r.name}</strong></td>
                <td>{sar(r.netPrice)}</td>
                <td className="small">{r.lines.map((l) => (l.substitutes?.length ? `${l.name} (أو ${l.substitutes.map((s) => s.name).join(' / ')})` : l.name)).join('، ') || <span className="muted">—</span>}</td>
                <td>{r.lines.length ? sar(r.cost) : '—'}</td>
                <td>{r.lines.length && r.costPercent != null ? <span className={`badge ${tone(r.costPercent)}`}>{r.costPercent}%</span> : '—'}</td>
                <td><button className="btn small" onClick={() => setEdit({ productId: r.productId, name: r.name, lines: r.lines.map((l) => ({ itemId: l.itemId, quantity: String(Number(l.quantity)), lossPct: Number(l.lossPct) ? String(Number(l.lossPct)) : '' })),
                  subs: Object.fromEntries(r.lines.map((l) => [l.itemId, (l.substitutes ?? []).map((s) => ({ itemId: s.itemId, quantity: String(Number(s.quantity)) }))])) })}>
                  {r.lines.length ? 'تعديل' : 'إضافة وصفة'}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>}

      {editMod && (
        <Modal size="wide" title={`وصفة الإضافة — ${editMod.name}`} onClose={() => setEditMod(null)}
          footer={<><ErrorBox error={error} /><button className="btn" onClick={() => setEditMod(null)}>إلغاء</button><button className="btn primary" onClick={saveMod}>حفظ</button></>}>
          <table className="lines">
            <thead><tr><th>الصنف المخصوم</th><th>الطريقة</th><th>الكمية / المكوّن المستبدَل</th><th></th></tr></thead>
            <tbody>
              {editMod.lines.map((l, i) => (
                <tr key={i}>
                  <td>
                    <select value={l.itemId} onChange={(e) => setLine(i, { itemId: e.target.value })}>
                      <option value="">— اختر —</option>
                      {active.map((it) => <option key={it.id} value={it.id}>{it.name} ({it.baseUnit})</option>)}
                    </select>
                  </td>
                  <td>
                    <select value={l.replacesItemId != null ? 'replace' : 'add'} onChange={(e) => setLine(i, e.target.value === 'replace' ? { replacesItemId: '', quantity: '0' } : { replacesItemId: null })}>
                      <option value="add">يُضاف بكمية ثابتة</option>
                      <option value="replace">يستبدل مكوّنًا في وصفة المنتج</option>
                    </select>
                  </td>
                  <td>
                    {l.replacesItemId != null ? (
                      <select value={l.replacesItemId} onChange={(e) => setLine(i, { replacesItemId: e.target.value })}>
                        <option value="">— المكوّن الذي يحل محله —</option>
                        {active.filter((it) => it.id !== l.itemId).map((it) => <option key={it.id} value={it.id}>{it.name}</option>)}
                      </select>
                    ) : (
                      <div className="unit-select">
                        <input dir="ltr" inputMode="decimal" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} />
                        <span className="muted small">{unitOf(l.itemId)}</span>
                      </div>
                    )}
                  </td>
                  <td><button className="btn small ghost" aria-label="حذف السطر" onClick={() => setEditMod({ ...editMod, lines: editMod.lines.filter((_, k) => k !== i) })}>✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <button className="btn small mt" onClick={() => setEditMod({ ...editMod, lines: [...editMod.lines, { itemId: '', quantity: '', replacesItemId: null }] })}>+ سطر</button>
          <p className="muted small">عند «يستبدل»: إن لم تحتوِ وصفة المنتج على المكوّن المستبدَل فلا يُخصم شيء لهذا السطر.</p>
        </Modal>
      )}

      {edit && (
        <Modal size="wide" title={`وصفة: ${edit.name}`} onClose={() => setEdit(null)}
          footer={<><ErrorBox error={error} /><button className="btn" onClick={() => setEdit(null)}>إلغاء</button><button className="btn primary" onClick={save}>حفظ</button></>}>
          <p className="muted small">الكميات لكل طبق واحد، بالوحدة الأساسية لكل صنف.</p>
          <LinesEditor items={items.filter((i) => i.isActive)} lines={edit.lines} onChange={(lines) => setEdit({ ...edit, lines })}
            unitOf={(id) => items.find((i) => i.id === id)?.baseUnit ?? ''} label="الكمية لكل طبق" />

          <h3 className="mt">الهدر والبدائل لكل مكوّن</h3>
          <p className="muted small">
            «هدر %» يزيد المخصوم والمكلَّف عن كمية الوصفة (مثلًا 1000 جم بهدر 10% يخصم 1100 جم). اتركه فارغًا إن لم يكن هناك هدر.
          </p>
          <p className="muted small">
            مثل نوعين من الأكواب: يُخصم المكوّن الأساسي ما دام رصيده في الفرع يكفي، وإلا أول بديل يكفي رصيده بالترتيب.
            إن لم يكفِ شيء يُخصم الأساسي (ويظهر رصيده بالسالب في الجرد).
          </p>
          {edit.lines.filter((l) => l.itemId).map((l) => {
            const subs = edit.subs[l.itemId] ?? [];
            const setSubs = (next: Sub[]) => setEdit({ ...edit, subs: { ...edit.subs, [l.itemId]: next } });
            const unit = (id: string) => items.find((i) => i.id === id)?.baseUnit ?? '';
            return (
              <div key={l.itemId} className="sub-block">
                <div className="row-inline">
                  <strong>{items.find((i) => i.id === l.itemId)?.name}</strong>
                  <span className="muted small">{l.quantity} {unit(l.itemId)} · الأساسي</span>
                  <label className="inline small" title="نسبة تُضاف على الكمية لتغطية الهدر (تقشير، تقطيع، سكب). الذي يُخصم من المخزون ويدخل في التكلفة = الكمية × (1 + النسبة)">
                    هدر %
                    <input dir="ltr" className="narrow" inputMode="decimal" aria-label={`نسبة الهدر ${items.find((i) => i.id === l.itemId)?.name ?? ''}`} value={l.lossPct ?? ''}
                      onChange={(e) => setEdit({ ...edit, lines: edit.lines.map((x) => (x.itemId === l.itemId ? { ...x, lossPct: e.target.value.replace(/[^\d.]/g, '') } : x)) })} />
                  </label>
                  {Number(l.lossPct) > 0 && Number(l.quantity) > 0 && (
                    <span className="muted small">→ يُخصم {Math.round(Number(l.quantity) * (1 + Number(l.lossPct) / 100) * 10000) / 10000} {unit(l.itemId)}</span>
                  )}
                  <button type="button" className="btn small" onClick={() => setSubs([...subs, { itemId: '', quantity: l.quantity }])}>+ بديل</button>
                </div>
                {subs.map((s, k) => (
                  <div key={k} className="row-inline">
                    <span className="muted small">البديل {k + 1}</span>
                    <select aria-label={`بديل ${k + 1}`} value={s.itemId} onChange={(e) => setSubs(subs.map((x, j) => (j === k ? { ...x, itemId: e.target.value } : x)))}>
                      <option value="">— اختر —</option>
                      {items.filter((i) => i.isActive && i.id !== l.itemId && !subs.some((x, j) => j !== k && x.itemId === i.id))
                        .map((i) => <option key={i.id} value={i.id}>{i.name} ({i.baseUnit})</option>)}
                    </select>
                    <input dir="ltr" className="narrow" inputMode="decimal" aria-label={`كمية البديل ${k + 1}`} value={s.quantity}
                      onChange={(e) => setSubs(subs.map((x, j) => (j === k ? { ...x, quantity: e.target.value.replace(/[^\d.]/g, '') } : x)))} />
                    <span className="muted small">{unit(s.itemId)}</span>
                    {k > 0 && (
                      <button type="button" className="btn small ghost" aria-label="رفع الأولوية"
                        onClick={() => setSubs(subs.map((x, j) => (j === k - 1 ? subs[k] : j === k ? subs[k - 1] : x)))}>↑</button>
                    )}
                    <button type="button" className="btn small ghost" aria-label="حذف البديل" onClick={() => setSubs(subs.filter((_, j) => j !== k))}>✕</button>
                  </div>
                ))}
              </div>
            );
          })}
        </Modal>
      )}
    </Shell>
  );
}
