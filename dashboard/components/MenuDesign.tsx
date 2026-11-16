'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ErrorBox } from './Shell';
import { api, del, imageSrc, put } from '../lib/api';
import { ALLERGENS, DEFAULT_MENU_COLOR, TAGS } from '../lib/menuCatalog';

export interface Banner {
  id: string; title: string | null; titleEn: string | null; subtitle: string | null; subtitleEn: string | null; imageUrl: string;
  linkType: string; linkId: string | null; branchIds: string[]; startsAt: string | null; endsAt: string | null; isActive: boolean;
}
export interface Design {
  theme: { coverUrl: string | null; color: string | null; dark: boolean; note: string | null; logoUrl: string | null; name: string };
  banners: Banner[];
  categories: { id: string; name: string; nameEn: string | null; color: string | null; menuImageUrl: string | null; menuHidden: boolean; products: number }[];
  products: { id: string; name: string; categoryId: string; imageUrl: string | null; calories: number | null; description: string | null; allergens: string[]; menuTags: string[]; menuHidden: boolean }[];
  branches: { id: string; name: string; menuCode: string | null; menuEnabled: boolean }[];
}

const upload = (path: string, file: File) => {
  const fd = new FormData();
  fd.append('file', file);
  return api<Record<string, unknown>>(path, { method: 'POST', body: fd });
};
const PRESETS = ['#0F6B4C', '#1F3A5F', '#7A4B2A', '#B8860B', '#8E2B3A', '#2B2D42', '#C2410C', '#0E7490'];

function ImagePick({ url, onPick, onClear, label, wide, busy }: { url: string | null; onPick: (f: File) => void; onClear?: () => void; label: string; wide?: boolean; busy?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  const src = imageSrc(url);
  return (
    <div className={`md-pick ${wide ? 'wide' : ''}`}>
      <button type="button" className="md-pick-box" onClick={() => ref.current?.click()} disabled={busy} aria-label={label}>
        {src ? <img src={src} alt="" /> : <span>{busy ? 'جارٍ الرفع…' : `+ ${label}`}</span>}
      </button>
      <input ref={ref} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) onPick(f); e.target.value = ''; }} />
      {src && <div className="md-pick-actions"><button type="button" className="btn small" onClick={() => ref.current?.click()}>تغيير</button>{onClear && <button type="button" className="btn small ghost" onClick={onClear}>حذف</button>}</div>}
    </div>
  );
}

/** معاينة حيّة على شكل جوال (تُحدَّث بعد كل حفظ) */
export function PhonePreview({ code, version }: { code: string | null; version: number }) {
  if (!code) return <div className="md-phone empty"><p>فعّل المنيو لفرع واحد على الأقل من تبويب «الفروع ورموز QR» لتظهر المعاينة.</p></div>;
  return (
    <div className="md-phone-wrap">
      <div className="md-phone"><iframe key={version} src={`/m?b=${code}&preview=${version}`} title="معاينة المنيو" /></div>
      <a className="small" href={`/m?b=${code}`} target="_blank" rel="noreferrer">فتح في صفحة مستقلة ↗</a>
    </div>
  );
}

// ───────────── الهوية ─────────────
export function ThemeTab({ d, reload }: { d: Design; reload: () => Promise<void> }) {
  const [color, setColor] = useState(d.theme.color ?? DEFAULT_MENU_COLOR);
  const [dark, setDark] = useState(d.theme.dark);
  const [note, setNote] = useState(d.theme.note ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (k: string, fn: () => Promise<unknown>) => {
    setBusy(k); setError(null);
    try { await fn(); await reload(); } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  };
  const dirty = color !== (d.theme.color ?? DEFAULT_MENU_COLOR) || dark !== d.theme.dark || note !== (d.theme.note ?? '');
  return (
    <section className="card">
      <ErrorBox error={error} />
      <h3 className="md-h">صورة الغلاف</h3>
      <p className="muted small">صورة عريضة أعلى المنيو (واجهة الفرع أو منتجات مميزة). يفضّل 1600×900 بكسل، حتى 4 ميجابايت.</p>
      <ImagePick wide url={d.theme.coverUrl} label="صورة الغلاف" busy={busy === 'cover'}
        onPick={(f) => run('cover', () => upload('/admin/menu-qr/cover', f))} onClear={() => run('cover', () => del('/admin/menu-qr/cover'))} />
      {!d.theme.logoUrl && <p className="small warn-text">لا يوجد شعار للمنشأة — أضفه من «الإعدادات» ليظهر في وسط المنيو.</p>}

      <h3 className="md-h">اللون الرئيسي</h3>
      <div className="md-colors">
        {PRESETS.map((c) => <button key={c} type="button" className={`md-color ${color.toLowerCase() === c.toLowerCase() ? 'on' : ''}`} style={{ background: c }} onClick={() => setColor(c)} aria-label={c} />)}
        <label className="md-color custom" title="لون مخصص"><input type="color" value={color} onChange={(e) => setColor(e.target.value)} /></label>
        <code dir="ltr">{color.toUpperCase()}</code>
      </div>

      <h3 className="md-h">النمط</h3>
      <div className="seg">
        <button type="button" className={`btn small ${!dark ? 'on' : ''}`} onClick={() => setDark(false)}>فاتح</button>
        <button type="button" className={`btn small ${dark ? 'on' : ''}`} onClick={() => setDark(true)}>داكن</button>
      </div>

      <h3 className="md-h">ملاحظة أسفل المنيو</h3>
      <textarea rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="مثال: الأسعار شاملة ضريبة القيمة المضافة 15%" />
      <div className="row-actions mt">
        <button className="btn primary" disabled={!dirty || busy === 'theme'} onClick={() => run('theme', () => put('/admin/menu-qr/theme', { color, dark, note }))}>حفظ</button>
      </div>
    </section>
  );
}

// ───────────── البانرات ─────────────
export function BannersTab({ d, reload }: { d: Design; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [edit, setEdit] = useState<Banner | null>(null);
  const addRef = useRef<HTMLInputElement>(null);
  const run = async (k: string, fn: () => Promise<unknown>) => {
    setBusy(k); setError(null);
    try { await fn(); await reload(); } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  };
  const move = (i: number, dir: -1 | 1) => {
    const ids = d.banners.map((b) => b.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    run('order', () => put('/admin/menu-qr/banners/order', { ids }));
  };
  const now = Date.now();
  const state = (b: Banner) => !b.isActive ? 'موقوف' : b.endsAt && +new Date(b.endsAt) <= now ? 'انتهى' : b.startsAt && +new Date(b.startsAt) > now ? 'مجدول' : 'ظاهر';
  return (
    <section className="card">
      <ErrorBox error={error} />
      <div className="card-head">
        <div>
          <h3 className="md-h" style={{ marginTop: 0 }}>البانرات</h3>
          <p className="muted small" style={{ margin: 0 }}>تظهر أعلى المنيو وتتحرك تلقائيًا. يفضّل 1600×800 بكسل. اضغطه لينتقل العميل لقسم أو صنف.</p>
        </div>
        <button className="btn primary" disabled={busy === 'add'} onClick={() => addRef.current?.click()}>{busy === 'add' ? 'جارٍ الرفع…' : '+ بانر'}</button>
        <input ref={addRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => {
          const f = e.target.files?.[0]; e.target.value = '';
          if (f) run('add', async () => { const b = await upload('/admin/menu-qr/banners', f); setEdit(b as unknown as Banner); });
        }} />
      </div>
      {!d.banners.length && <div className="empty">لا بانرات بعد. أضف عرضًا أو صنفًا جديدًا ليظهر أعلى المنيو.</div>}
      <div className="md-banners">
        {d.banners.map((b, i) => (
          <div key={b.id} className={`md-banner ${state(b) !== 'ظاهر' ? 'off' : ''}`}>
            <img src={imageSrc(b.imageUrl)!} alt="" />
            <div className="md-banner-info">
              <strong>{b.title || 'بدون عنوان'}</strong>
              <span className="small muted">{state(b)} · {b.branchIds.length ? `${b.branchIds.length} فرع` : 'كل الفروع'}{b.linkType !== 'NONE' ? ` · يفتح ${b.linkType === 'CATEGORY' ? 'قسمًا' : 'صنفًا'}` : ''}</span>
            </div>
            <div className="row-actions">
              <button className="btn small ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label="أعلى">↑</button>
              <button className="btn small ghost" disabled={i === d.banners.length - 1} onClick={() => move(i, 1)} aria-label="أسفل">↓</button>
              <button className="btn small" onClick={() => setEdit(b)}>تعديل</button>
            </div>
          </div>
        ))}
      </div>
      {edit && <BannerEditor b={edit} d={d} onClose={() => setEdit(null)} reload={reload} />}
    </section>
  );
}

const local = (iso: string | null) => (iso ? new Date(+new Date(iso) + 3 * 3600_000).toISOString().slice(0, 16) : '');
const toIso = (v: string) => (v ? new Date(`${v}:00+03:00`).toISOString() : null);

function BannerEditor({ b, d, onClose, reload }: { b: Banner; d: Design; onClose: () => void; reload: () => Promise<void> }) {
  const [f, setF] = useState({ ...b, startsAt: local(b.startsAt), endsAt: local(b.endsAt) });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const imgRef = useRef<HTMLInputElement>(null);
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const save = async () => {
    setBusy(true); setError(null);
    try {
      await put(`/admin/menu-qr/banners/${b.id}`, {
        title: f.title ?? '', titleEn: f.titleEn ?? '', subtitle: f.subtitle ?? '', subtitleEn: f.subtitleEn ?? '',
        linkType: f.linkType, linkId: f.linkType === 'NONE' ? null : f.linkId, branchIds: f.branchIds,
        startsAt: toIso(f.startsAt), endsAt: toIso(f.endsAt), isActive: f.isActive,
      });
      await reload();
      onClose();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!confirm('حذف البانر نهائيًا؟')) return;
    setBusy(true);
    try { await del(`/admin/menu-qr/banners/${b.id}`); await reload(); onClose(); } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return (
    <div className="card soft mt">
      <ErrorBox error={error} />
      <div className="md-banner-edit">
        <button type="button" className="md-pick-box wide" onClick={() => imgRef.current?.click()}><img src={imageSrc(f.imageUrl)!} alt="" /></button>
        <input ref={imgRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={async (e) => {
          const file = e.target.files?.[0]; e.target.value = '';
          if (!file) return;
          try { const r = await upload(`/admin/menu-qr/banners/${b.id}/image`, file); set({ imageUrl: String(r.imageUrl) }); } catch (er) { setError((er as Error).message); }
        }} />
        <div className="fields">
          <div className="row-2">
            <label>العنوان<input value={f.title ?? ''} maxLength={80} onChange={(e) => set({ title: e.target.value })} placeholder="مثال: لاتيه القرفة وصل!" /></label>
            <label>العنوان بالإنجليزية<input dir="ltr" value={f.titleEn ?? ''} maxLength={80} onChange={(e) => set({ titleEn: e.target.value })} /></label>
          </div>
          <div className="row-2">
            <label>نص فرعي<input value={f.subtitle ?? ''} maxLength={140} onChange={(e) => set({ subtitle: e.target.value })} placeholder="لفترة محدودة" /></label>
            <label>نص فرعي بالإنجليزية<input dir="ltr" value={f.subtitleEn ?? ''} maxLength={140} onChange={(e) => set({ subtitleEn: e.target.value })} /></label>
          </div>
          <div className="row-2">
            <label>عند الضغط
              <select value={f.linkType} onChange={(e) => set({ linkType: e.target.value, linkId: null })}>
                <option value="NONE">لا شيء</option><option value="CATEGORY">ينتقل لقسم</option><option value="PRODUCT">يفتح صنفًا</option>
              </select>
            </label>
            {f.linkType !== 'NONE' && (
              <label>{f.linkType === 'CATEGORY' ? 'القسم' : 'الصنف'}
                <select value={f.linkId ?? ''} onChange={(e) => set({ linkId: e.target.value || null })}>
                  <option value="">— اختر —</option>
                  {(f.linkType === 'CATEGORY' ? d.categories : d.products).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </label>
            )}
          </div>
          <div className="row-2">
            <label>يبدأ (اختياري)<input type="datetime-local" value={f.startsAt} onChange={(e) => set({ startsAt: e.target.value })} /></label>
            <label>ينتهي (اختياري)<input type="datetime-local" value={f.endsAt} onChange={(e) => set({ endsAt: e.target.value })} /></label>
          </div>
          <label>الفروع</label>
          <div className="md-branch-pick">
            <label className="inline"><input type="checkbox" checked={!f.branchIds.length} onChange={() => set({ branchIds: [] })} /> كل الفروع</label>
            {d.branches.map((br) => (
              <label key={br.id} className="inline"><input type="checkbox" checked={f.branchIds.includes(br.id)}
                onChange={(e) => set({ branchIds: e.target.checked ? [...f.branchIds, br.id] : f.branchIds.filter((x) => x !== br.id) })} /> {br.name}</label>
            ))}
          </div>
          <label className="inline"><input type="checkbox" checked={f.isActive} onChange={(e) => set({ isActive: e.target.checked })} /> ظاهر في المنيو</label>
        </div>
      </div>
      <div className="row-actions mt">
        <button className="btn primary" disabled={busy || (f.linkType !== 'NONE' && !f.linkId)} onClick={save}>حفظ البانر</button>
        <button className="btn" onClick={onClose}>إغلاق</button>
        <button className="btn danger" style={{ marginInlineStart: 'auto' }} disabled={busy} onClick={remove}>حذف</button>
      </div>
    </div>
  );
}

// ───────────── الأقسام ─────────────
export function CategoriesTab({ d, reload }: { d: Design; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (k: string, fn: () => Promise<unknown>) => {
    setBusy(k); setError(null);
    try { await fn(); await reload(); } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  };
  return (
    <section className="card">
      <ErrorBox error={error} />
      <p className="muted small" style={{ marginTop: 0 }}>
        الأقسام وترتيبها من «فئات المنيو» نفسها التي يستخدمها الكاشير. هنا تضيف لكل قسم صورة تظهر كبانر أعلاه وفي شريط الأقسام،
        أو تخفيه من المنيو الإلكتروني فقط (يبقى في الكاشير). يفضّل 1200×400 بكسل.
      </p>
      <div className="md-cats">
        {d.categories.map((c) => (
          <div key={c.id} className={`md-cat ${c.menuHidden ? 'off' : ''}`}>
            <ImagePick wide url={c.menuImageUrl} label="صورة القسم" busy={busy === c.id}
              onPick={(f) => run(c.id, () => upload(`/admin/menu-qr/categories/${c.id}/image`, f))}
              onClear={() => run(c.id, () => del(`/admin/menu-qr/categories/${c.id}/image`))} />
            <div className="md-cat-info">
              <strong>{c.name}</strong>
              <span className="small muted">{c.products} صنف</span>
              <label className="switch">
                <input type="checkbox" checked={!c.menuHidden} disabled={busy === `h${c.id}`} onChange={(e) => run(`h${c.id}`, () => put(`/admin/menu-qr/categories/${c.id}`, { menuHidden: !e.target.checked }))} />
                <span>{c.menuHidden ? 'مخفي من المنيو' : 'ظاهر'}</span>
              </label>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

// ───────────── الأصناف: الحساسية والشارات ─────────────
export function ProductsTab({ d, reload }: { d: Design; reload: () => Promise<void> }) {
  const [cat, setCat] = useState(d.categories[0]?.id ?? '');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState(d.products);
  useEffect(() => setRows(d.products), [d.products]);
  const list = useMemo(() => rows.filter((p) => (!cat || p.categoryId === cat) && (!q || p.name.includes(q))), [rows, cat, q]);
  const patch = async (id: string, body: Partial<{ allergens: string[]; menuTags: string[]; menuHidden: boolean }>) => {
    setRows(rows.map((p) => (p.id === id ? { ...p, ...body } : p)));
    setError(null);
    try { await put(`/admin/menu-qr/products/${id}`, body); } catch (e) { setError((e as Error).message); await reload(); }
  };
  const missing = rows.filter((p) => !p.imageUrl || p.calories == null).length;
  return (
    <section className="card">
      <ErrorBox error={error} />
      <p className="muted small" style={{ marginTop: 0 }}>
        الاسم والسعر والصورة والوصف والسعرات من «المنتجات». هنا تحدد مسببات الحساسية التي تظهر للعميل ويستطيع استبعادها،
        وشارة تميّز الصنف (جديد، الأكثر طلبًا…)، أو تخفيه من المنيو الإلكتروني فقط. تُحفظ التغييرات فورًا.
        {missing > 0 && <> <strong>{missing}</strong> صنفًا بلا صورة أو سعرات.</>}
      </p>
      <div className="toolbar">
        <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="القسم">
          <option value="">كل الأقسام</option>
          {d.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <input type="search" placeholder="بحث بالاسم" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="md-products">
        {list.map((p) => (
          <div key={p.id} className={`md-product ${p.menuHidden ? 'off' : ''}`}>
            <div className="md-product-head" onClick={() => setOpen(open === p.id ? null : p.id)}>
              {imageSrc(p.imageUrl) ? <img src={imageSrc(p.imageUrl)!} alt="" /> : <span className="md-noimg">لا صورة</span>}
              <div className="md-product-name">
                <strong>{p.name}</strong>
                <span className="small muted">
                  {p.calories != null ? `${p.calories} سعرة` : 'بلا سعرات'}
                  {p.allergens.length ? ` · ${p.allergens.map((a) => ALLERGENS[a]?.icon).join('')}` : ''}
                  {p.menuTags.length ? ` · ${p.menuTags.map((t) => TAGS[t]?.ar).join('، ')}` : ''}
                </span>
              </div>
              <label className="switch" onClick={(e) => e.stopPropagation()}>
                <input type="checkbox" checked={!p.menuHidden} onChange={(e) => patch(p.id, { menuHidden: !e.target.checked })} />
                <span>{p.menuHidden ? 'مخفي' : 'ظاهر'}</span>
              </label>
              <span className="md-chev">{open === p.id ? '▴' : '▾'}</span>
            </div>
            {open === p.id && (
              <div className="md-product-edit">
                <div className="small muted">مسببات الحساسية</div>
                <div className="md-chips">
                  {Object.entries(ALLERGENS).map(([k, a]) => (
                    <button key={k} type="button" className={p.allergens.includes(k) ? 'on' : ''}
                      onClick={() => patch(p.id, { allergens: p.allergens.includes(k) ? p.allergens.filter((x) => x !== k) : [...p.allergens, k] })}>
                      {a.icon} {a.ar}
                    </button>
                  ))}
                </div>
                <div className="small muted mt">الشارة (الأولى تظهر على البطاقة)</div>
                <div className="md-chips">
                  {Object.entries(TAGS).map(([k, t]) => (
                    <button key={k} type="button" className={p.menuTags.includes(k) ? 'on' : ''}
                      onClick={() => patch(p.id, { menuTags: p.menuTags.includes(k) ? p.menuTags.filter((x) => x !== k) : [...p.menuTags, k] })}>
                      {t.ar}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ))}
        {!list.length && <div className="empty">لا أصناف</div>}
      </div>
    </section>
  );
}
