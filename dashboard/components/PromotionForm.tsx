'use client';

import { useMemo, useState } from 'react';
import { ErrorBox, Modal } from './Shell';
import { post, put, sar, toHalalas, toRiyals } from '../lib/api';
import {
  DAY_NAMES, KINDS, ORDER_TYPE_NAMES, PromoKind, PromoOptions, Promotion, dateInput, endOfDay, isLeaf, matched, minutesOf,
  offerText, priceAfter, productLabel, startOfDay, targetText, timeInput, whenChips,
} from '../lib/promotions';

/** حقل اختيار متعدد بحث + شارات (للأصناف والفئات والفروع) */
function MultiPick({ items, value, onChange, placeholder }: {
  items: { id: string; label: string; hint?: string }[];
  value: string[];
  onChange: (v: string[]) => void;
  placeholder: string;
}) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const list = useMemo(() => {
    const t = q.trim();
    return items.filter((i) => !value.includes(i.id) && (!t || i.label.includes(t))).slice(0, 30);
  }, [items, q, value]);
  return (
    <div className="pf-pick">
      {value.length > 0 && (
        <div className="chips">
          {value.map((id) => (
            <span key={id} className="chip">
              {items.find((i) => i.id === id)?.label ?? '—'}
              <button type="button" className="chip-x" aria-label="إزالة" onClick={() => onChange(value.filter((x) => x !== id))}>✕</button>
            </span>
          ))}
        </div>
      )}
      <input value={q} placeholder={placeholder} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} onChange={(e) => { setQ(e.target.value); setOpen(true); }} />
      {open && list.length > 0 && (
        <ul className="pf-list">
          {list.map((i) => (
            <li key={i.id}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { onChange([...value, i.id]); setQ(''); }}>
                <span>{i.label}</span>{i.hint && <small className="muted">{i.hint}</small>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const toggle = <T,>(arr: T[], v: T) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);

interface Form {
  id?: string;
  name: string;
  nameEn: string;
  kind: PromoKind;
  percent: string;
  amount: string;
  price: string;
  buyQty: string;
  getQty: string;
  getPercent: string;
  productIds: string[];
  categoryIds: string[];
  sizeNames: string[];
  branchIds: string[];
  orderTypes: string[];
  startDate: string;
  endDate: string;
  days: number[];
  allDay: boolean;
  from: string;
  to: string;
  maxUnits: string;
  isActive: boolean;
}

const blank = (): Form => ({
  name: '', nameEn: '', kind: 'PERCENT', percent: '20', amount: '3', price: '10', buyQty: '2', getQty: '1', getPercent: '100',
  productIds: [], categoryIds: [], sizeNames: [], branchIds: [], orderTypes: [], startDate: '', endDate: '', days: [],
  allDay: true, from: '14:00', to: '17:00', maxUnits: '', isActive: true,
});

const fromPromo = (p: Promotion): Form => ({
  id: p.id, name: p.name, nameEn: p.nameEn ?? '', kind: p.kind,
  percent: p.kind === 'PERCENT' ? String(p.value) : '20',
  amount: p.kind === 'AMOUNT' ? toRiyals(p.value) : '3',
  price: p.kind === 'FIXED_PRICE' ? toRiyals(p.value) : '10',
  buyQty: String(p.buyQty ?? 2), getQty: String(p.getQty ?? 1), getPercent: p.kind === 'BUY_GET' ? String(p.value) : '100',
  productIds: p.productIds, categoryIds: p.categoryIds, sizeNames: p.sizeNames, branchIds: p.branchIds, orderTypes: p.orderTypes,
  startDate: dateInput(p.startsAt), endDate: dateInput(p.endsAt), days: p.days,
  allDay: p.fromMinute == null, from: timeInput(p.fromMinute) || '14:00', to: timeInput(p.toMinute) || '17:00',
  maxUnits: p.maxUnits ? String(p.maxUnits) : '', isActive: p.isActive,
});

/** يحوّل النموذج إلى جسم الطلب (والمعاينة تستخدمه أيضًا) */
function toBody(f: Form) {
  const value = f.kind === 'PERCENT' ? Math.round(Number(f.percent) || 0)
    : f.kind === 'AMOUNT' ? toHalalas(f.amount)
    : f.kind === 'FIXED_PRICE' ? toHalalas(f.price)
    : Math.round(Number(f.getPercent) || 0);
  return {
    name: f.name.trim(), nameEn: f.nameEn.trim() || undefined, kind: f.kind, value,
    ...(f.kind === 'BUY_GET' ? { buyQty: Math.round(Number(f.buyQty) || 0), getQty: Math.round(Number(f.getQty) || 0) } : {}),
    productIds: f.productIds, categoryIds: f.categoryIds, sizeNames: f.sizeNames, branchIds: f.branchIds, orderTypes: f.orderTypes,
    startsAt: startOfDay(f.startDate), endsAt: endOfDay(f.endDate), days: f.days,
    fromMinute: f.allDay ? null : minutesOf(f.from), toMinute: f.allDay ? null : minutesOf(f.to),
    maxUnits: f.maxUnits ? Math.round(Number(f.maxUnits)) : null,
    isActive: f.isActive,
  };
}

function Section({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section className="pf-sec">
      <h3><span className="pf-n">{n}</span>{title}</h3>
      {children}
    </section>
  );
}

export default function PromotionForm({ promo, options, onClose, onSaved }: {
  promo: Promotion | null;
  options: PromoOptions;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [f, setF] = useState<Form>(promo ? fromPromo(promo) : blank());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<Form>) => setF((x) => ({ ...x, ...patch }));
  const body = toBody(f);

  const pickable = useMemo(() => options.products.filter((p) => !p.parentId).map((p) => ({
    id: p.id, label: p.name, hint: !isLeaf(options, p.id) ? 'بمقاسات' : undefined,
  })), [options]);
  const cats = useMemo(() => options.categories.map((c) => ({ id: c.id, label: c.name })), [options]);
  const branches = useMemo(() => options.branches.map((b) => ({ id: b.id, label: b.name })), [options]);

  const hits = useMemo(() => matched(body, options), [body.productIds.join(), body.categoryIds.join(), body.sizeNames.join(), options]); // eslint-disable-line react-hooks/exhaustive-deps
  const examples = hits.slice(0, 4);
  const asPromo = { ...body, kind: f.kind, value: body.value, buyQty: body.buyQty ?? null, getQty: body.getQty ?? null } as unknown as Promotion;

  function problem(): string | null {
    if (f.name.trim().length < 2) return 'اكتب اسم العرض (يظهر للكاشير وعلى الإيصال)';
    if (f.kind === 'PERCENT' && (body.value < 1 || body.value > 100)) return 'النسبة بين 1 و100';
    if (f.kind === 'AMOUNT' && body.value < 1) return 'اكتب مبلغ الخصم';
    if (f.kind === 'FIXED_PRICE' && body.value < 1) return 'اكتب السعر الثابت';
    if (f.kind === 'FIXED_PRICE' && !f.productIds.length && !f.categoryIds.length) return 'السعر الثابت يحتاج صنفًا أو فئة محددة';
    if (f.kind === 'BUY_GET' && (!body.buyQty || !body.getQty)) return 'حدّد كمية الشراء وكمية الهدية';
    if (f.kind === 'BUY_GET' && (body.value < 1 || body.value > 100)) return 'نسبة الخصم على الهدية بين 1 و100';
    if (f.startDate && f.endDate && f.endDate < f.startDate) return 'تاريخ النهاية قبل البداية';
    if (!f.allDay && (!f.from || !f.to || f.from === f.to)) return 'حدّد بداية الفترة ونهايتها (مختلفتين)';
    return null;
  }

  async function save() {
    const p = problem();
    if (p) return setError(p);
    setBusy(true);
    setError(null);
    try {
      if (f.id) await put(`/admin/promotions/${f.id}`, body);
      else await post('/admin/promotions', body);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const sizeOptions = options.sizes;

  return (
    <Modal title={f.id ? 'تعديل العرض' : 'عرض جديد'} onClose={onClose} size="wide"
      footer={<>
        <ErrorBox error={error} />
        <label className="inline check pf-active"><input type="checkbox" checked={f.isActive} onChange={(e) => set({ isActive: e.target.checked })} /> تفعيل العرض عند الحفظ</label>
        <button className="btn" onClick={onClose}>إلغاء</button>
        <button className="btn primary" disabled={busy} onClick={save}>{busy ? 'جارٍ الحفظ…' : 'حفظ العرض'}</button>
      </>}>
      <div className="pf">
        <div className="pf-main">
          <Section n={1} title="اسم العرض">
            <div className="row-2">
              <label>الاسم بالعربية *<input value={f.name} maxLength={60} placeholder="مثال: سعادة العصر — صغير بنصف السعر" onChange={(e) => set({ name: e.target.value })} /></label>
              <label>الاسم بالإنجليزية (اختياري)<input dir="ltr" value={f.nameEn} maxLength={60} placeholder="Happy hour" onChange={(e) => set({ nameEn: e.target.value })} /></label>
            </div>
          </Section>

          <Section n={2} title="نوع العرض">
            <div className="mode-row">
              {KINDS.map((k) => (
                <button key={k.key} type="button" className={`mode pf-kind ${f.kind === k.key ? 'on' : ''}`} onClick={() => set({ kind: k.key })}>
                  <span className="pf-kind-ico" aria-hidden>{k.icon}</span>
                  <strong>{k.title}</strong>
                  <small className="muted">{k.hint}</small>
                </button>
              ))}
            </div>
            <div className="pf-value">
              {f.kind === 'PERCENT' && <label>نسبة الخصم (%)<input dir="ltr" inputMode="numeric" value={f.percent} onChange={(e) => set({ percent: e.target.value })} /></label>}
              {f.kind === 'AMOUNT' && <label>مبلغ الخصم لكل وحدة (ر.س، شامل الضريبة)<input dir="ltr" inputMode="decimal" value={f.amount} onChange={(e) => set({ amount: e.target.value })} /></label>}
              {f.kind === 'FIXED_PRICE' && <label>السعر الجديد للوحدة (ر.س، شامل الضريبة)<input dir="ltr" inputMode="decimal" value={f.price} onChange={(e) => set({ price: e.target.value })} /></label>}
              {f.kind === 'BUY_GET' && (
                <div className="row-3">
                  <label>اشترِ (عدد)<input dir="ltr" inputMode="numeric" value={f.buyQty} onChange={(e) => set({ buyQty: e.target.value })} /></label>
                  <label>واحصل على (عدد)<input dir="ltr" inputMode="numeric" value={f.getQty} onChange={(e) => set({ getQty: e.target.value })} /></label>
                  <label>خصم الهدية (%)<input dir="ltr" inputMode="numeric" value={f.getPercent} onChange={(e) => set({ getPercent: e.target.value })} /></label>
                </div>
              )}
              <p className="muted small">
                {f.kind === 'BUY_GET'
                  ? 'تُخصم الأرخص من الأصناف المطابقة في الطلب (100% = مجانًا).'
                  : 'يُحسب الخصم على سعر الصنف فقط، والإضافات (مثل شوت إضافي) تبقى بسعرها.'}
              </p>
            </div>
          </Section>

          <Section n={3} title="على ماذا ينطبق؟">
            <p className="muted small">اترك الكل فارغًا ليشمل كل المنيو. الاختيارات تعمل معًا: مثلًا «القهوة» + «صغير» = القهوة بالمقاس الصغير فقط.</p>
            {sizeOptions.length > 0 && (
              <div>
                <div className="label">المقاس</div>
                <div className="chips pf-toggles">
                  {sizeOptions.map((s) => (
                    <button key={s} type="button" className={`pf-t ${f.sizeNames.includes(s) ? 'on' : ''}`} aria-pressed={f.sizeNames.includes(s)} onClick={() => set({ sizeNames: toggle(f.sizeNames, s) })}>{s}</button>
                  ))}
                </div>
              </div>
            )}
            <div className="row-2">
              <div><div className="label">الفئات</div><MultiPick items={cats} value={f.categoryIds} onChange={(v) => set({ categoryIds: v })} placeholder="ابحث عن فئة…" /></div>
              <div><div className="label">أصناف محددة</div><MultiPick items={pickable} value={f.productIds} onChange={(v) => set({ productIds: v })} placeholder="ابحث عن صنف…" /></div>
            </div>
          </Section>

          <Section n={4} title="متى وأين؟">
            <div className="row-2">
              <label>يبدأ في (اختياري)<input type="date" value={f.startDate} onChange={(e) => set({ startDate: e.target.value })} /></label>
              <label>ينتهي في (اختياري)<input type="date" value={f.endDate} min={f.startDate || undefined} onChange={(e) => set({ endDate: e.target.value })} /></label>
            </div>
            <div>
              <div className="label">الأيام <span className="muted small">(بدون اختيار = كل الأيام)</span></div>
              <div className="chips pf-toggles">
                {DAY_NAMES.map((d, i) => (
                  <button key={d} type="button" className={`pf-t ${f.days.includes(i) ? 'on' : ''}`} aria-pressed={f.days.includes(i)} onClick={() => set({ days: toggle(f.days, i).sort() })}>{d}</button>
                ))}
              </div>
            </div>
            <div>
              <div className="label">الساعات</div>
              <div className="seg">
                <button type="button" className={`btn small ${f.allDay ? 'on' : ''}`} onClick={() => set({ allDay: true })}>طوال اليوم</button>
                <button type="button" className={`btn small ${!f.allDay ? 'on' : ''}`} onClick={() => set({ allDay: false })}>فترة محددة</button>
              </div>
              {!f.allDay && (
                <div className="row-2 pf-time">
                  <label>من<input type="time" value={f.from} onChange={(e) => set({ from: e.target.value })} /></label>
                  <label>إلى<input type="time" value={f.to} onChange={(e) => set({ to: e.target.value })} /></label>
                  {f.from && f.to && f.to < f.from && <p className="muted small">الفترة تعبر منتصف الليل وتتبع يوم بدايتها.</p>}
                </div>
              )}
            </div>
            <div className="row-2">
              <div><div className="label">الفروع <span className="muted small">(فارغ = كل الفروع)</span></div><MultiPick items={branches} value={f.branchIds} onChange={(v) => set({ branchIds: v })} placeholder="ابحث عن فرع…" /></div>
              <div>
                <div className="label">نوع الطلب <span className="muted small">(فارغ = الكل)</span></div>
                <div className="chips pf-toggles">
                  {Object.entries(ORDER_TYPE_NAMES).map(([k, v]) => (
                    <button key={k} type="button" className={`pf-t ${f.orderTypes.includes(k) ? 'on' : ''}`} aria-pressed={f.orderTypes.includes(k)} onClick={() => set({ orderTypes: toggle(f.orderTypes, k) })}>{v}</button>
                  ))}
                </div>
              </div>
            </div>
          </Section>

          <Section n={5} title="حدود (اختياري)">
            <label className="pf-max">أقصى عدد {f.kind === 'BUY_GET' ? 'مجموعات' : 'وحدات'} مخفّضة في الطلب الواحد
              <input dir="ltr" inputMode="numeric" value={f.maxUnits} placeholder="بلا حد" onChange={(e) => set({ maxUnits: e.target.value.replace(/\D/g, '') })} />
            </label>
          </Section>
        </div>

        <aside className="pf-side">
          <div className="pf-preview">
            <div className="pf-pv-title">معاينة</div>
            <div className="pf-pv-name">{f.name.trim() || 'اسم العرض'}</div>
            <div className="pf-pv-offer">{body.value > 0 || f.kind === 'BUY_GET' ? offerText(asPromo) : '—'}</div>
            <div className="pf-pv-target">{targetText(body, options)}</div>
            <div className="chips">{whenChips({ ...asPromo, ...body, kind: f.kind } as Promotion, options).map((c) => <span key={c} className="chip">{c}</span>)}</div>

            <div className="pf-pv-sub">كيف يظهر في الكاشير</div>
            {hits.length === 0 ? (
              <div className="pf-warn">لا يوجد صنف مطابق حاليًا — تأكد من الأصناف والمقاس.</div>
            ) : f.kind === 'BUY_GET' ? (
              <div className="muted small">ينطبق على {hits.length} صنف. عند طلب {(body.buyQty ?? 0) + (body.getQty ?? 0)} من الأصناف المطابقة تُخصم الأرخص {body.getQty} بنسبة {body.value}%.</div>
            ) : (
              <table className="pf-ex">
                <tbody>
                  {examples.map((p) => {
                    const after = priceAfter(f.kind, body.value, p.price);
                    return (
                      <tr key={p.id}>
                        <td>{productLabel(p)}</td>
                        <td className="num"><s className="muted">{sar(p.price)}</s></td>
                        <td className="num"><strong>{sar(after)}</strong></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {hits.length > examples.length && f.kind !== 'BUY_GET' && <div className="muted small">و{hits.length - examples.length} صنف آخر.</div>}
          </div>
        </aside>
      </div>
    </Modal>
  );
}
