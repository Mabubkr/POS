'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import { api, Category, post, Product, put, sar } from '../../lib/api';
import { sarToHalalas } from '../../lib/inventory';

interface Provider { id: string; name: string; markupBp: number; commissionBp: number; isActive: boolean; sortOrder: number }
interface ChannelPrice { productId: string; orderType: 'DRIVE_THRU' | 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY'; providerId: string | null; price: number }
type Col = { key: string; label: string; orderType: ChannelPrice['orderType']; providerId: string | null; markupBp?: number };

const pct = (bp: number) => `${(bp / 100).toFixed(bp % 100 ? 2 : 0)}%`;

export default function ChannelsPage() {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [prices, setPrices] = useState<ChannelPrice[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [catId, setCatId] = useState('');
  const [form, setForm] = useState<(Omit<Provider, 'id' | 'markupBp' | 'commissionBp' | 'sortOrder'> & { id?: string; markup: string; commission: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [pv, pr, p, c] = await Promise.all([
        api<Provider[]>('/admin/channels/providers'),
        api<ChannelPrice[]>('/admin/channels/prices'),
        api<Product[]>('/admin/menu/products'),
        api<Category[]>('/admin/menu/categories'),
      ]);
      setProviders(pv); setPrices(pr); setProducts(p.filter((x) => x.isActive)); setCategories(c);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const cols: Col[] = useMemo(() => [
    { key: 'DRIVE_THRU', label: 'درايف ثرو', orderType: 'DRIVE_THRU', providerId: null },
    { key: 'DINE_IN', label: 'محلي', orderType: 'DINE_IN', providerId: null },
    { key: 'TAKEAWAY', label: 'سفري', orderType: 'TAKEAWAY', providerId: null },
    { key: 'DELIVERY', label: 'توصيل خاص', orderType: 'DELIVERY', providerId: null },
    ...providers.filter((p) => p.isActive).map((p) => ({ key: p.id, label: p.name, orderType: 'DELIVERY' as const, providerId: p.id, markupBp: p.markupBp })),
  ], [providers]);

  const find = (productId: string, c: Col) => prices.find((x) => x.productId === productId && x.orderType === c.orderType && x.providerId === c.providerId);

  /** السعر الذي سيظهر في الكاشير لهذه القناة (نفس قاعدة الكاشير) */
  const effective = (p: Product, c: Col) => {
    const own = find(p.id, c);
    if (own) return { price: own.price, source: 'own' as const };
    if (c.providerId) {
      const byType = prices.find((x) => x.productId === p.id && x.orderType === 'DELIVERY' && !x.providerId);
      if (byType) return { price: byType.price, source: 'type' as const };
      if (c.markupBp) return { price: Math.round((p.price * (10000 + c.markupBp)) / 10000), source: 'markup' as const };
    }
    return { price: p.price, source: 'base' as const };
  };

  async function savePrice(p: Product, c: Col, value: string) {
    const v = value.trim();
    const current = find(p.id, c);
    const next = v === '' ? null : Math.round(Number(sarToHalalas(v)));
    if ((current?.price ?? null) === next) return;
    const others = prices.filter((x) => x.productId === p.id && !(x.orderType === c.orderType && x.providerId === c.providerId));
    const body = [...others, ...(next != null ? [{ productId: p.id, orderType: c.orderType, providerId: c.providerId, price: next }] : [])]
      .map(({ orderType, providerId, price }) => ({ orderType, providerId, price }));
    setSaving(`${p.id}|${c.key}`);
    setError(null);
    try {
      const saved = await put<ChannelPrice[]>(`/admin/channels/prices/${p.id}`, { prices: body });
      setPrices([...prices.filter((x) => x.productId !== p.id), ...saved]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(null);
    }
  }

  async function saveProvider() {
    if (!form) return;
    const body = {
      name: form.name, isActive: form.isActive,
      markupBp: Math.round(Number(form.markup || 0) * 100), commissionBp: Math.round(Number(form.commission || 0) * 100),
    };
    try {
      if (form.id) await put(`/admin/channels/providers/${form.id}`, body);
      else await post('/admin/channels/providers', body);
      setForm(null);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const visible = products.filter((p) => !catId || p.categoryId === catId);

  return (
    <Shell title="قنوات البيع والتوصيل"
      actions={<button className="btn primary" onClick={() => setForm({ name: '', isActive: true, markup: '0', commission: '0' })}>+ مزود توصيل</button>}>
      <ErrorBox error={form ? null : error} />

      <div className="card">
        <h2>مزودو التوصيل</h2>
        <table>
          <thead><tr><th>المزود</th><th>زيادة تلقائية على الأسعار</th><th>عمولة المزود</th><th>الحالة</th><th></th></tr></thead>
          <tbody>
            {providers.map((p) => (
              <tr key={p.id} className={p.isActive ? '' : 'dim'}>
                <td><strong>{p.name}</strong></td>
                <td>{p.markupBp ? pct(p.markupBp) : <span className="muted">—</span>}</td>
                <td>{p.commissionBp ? pct(p.commissionBp) : <span className="muted">—</span>}</td>
                <td>{p.isActive ? 'نشط' : 'موقوف'}</td>
                <td><button className="btn small" onClick={() => setForm({ id: p.id, name: p.name, isActive: p.isActive, markup: String(p.markupBp / 100), commission: String(p.commissionBp / 100) })}>تعديل</button></td>
              </tr>
            ))}
            {!providers.length && <tr><td colSpan={5} className="muted">أضف مزودي التوصيل (هنقرستيشن، جاهز، مرسول…)</td></tr>}
          </tbody>
        </table>
      </div>

      <div className="card mt">
        <div className="card-head">
          <h2>الأسعار حسب القناة (شاملة الضريبة)</h2>
          <select value={catId} onChange={(e) => setCatId(e.target.value)}>
            <option value="">كل التصنيفات</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <p className="muted small">
          اترك الخانة فارغة لاستخدام السعر الافتراضي. ترتيب السعر في الكاشير: سعر المزود ← سعر نوع الطلب ← السعر الأساسي (+ زيادة المزود).
          الرمادي = سعر محسوب تلقائيًا.
        </p>
        <div className="table-scroll price-matrix">
          <table>
            <thead>
              <tr>
                <th>المنتج</th><th>السعر الأساسي</th>
                {cols.map((c) => <th key={c.key}>{c.label}{c.markupBp ? <div className="muted small">+{pct(c.markupBp)}</div> : null}</th>)}
              </tr>
            </thead>
            <tbody>
              {visible.map((p) => (
                <tr key={p.id}>
                  <td><strong>{p.name}</strong></td>
                  <td>{sar(p.price)}</td>
                  {cols.map((c) => {
                    const own = find(p.id, c);
                    const eff = effective(p, c);
                    return (
                      <td key={c.key}>
                        <input
                          key={`${p.id}|${c.key}|${own?.price ?? ''}`}
                          dir="ltr" inputMode="decimal" className={`narrow ${own ? 'own-price' : ''}`}
                          defaultValue={own ? (own.price / 100).toString() : ''}
                          placeholder={(eff.price / 100).toFixed(2)}
                          disabled={saving === `${p.id}|${c.key}`}
                          onBlur={(e) => savePrice(p, c, e.target.value)}
                          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                        />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {form && (
        <Modal title={form.id ? 'تعديل مزود توصيل' : 'مزود توصيل جديد'} onClose={() => setForm(null)}
          footer={<><ErrorBox error={error} /><button className="btn" onClick={() => setForm(null)}>إلغاء</button><button className="btn primary" onClick={saveProvider}>حفظ</button></>}>
          <div className="fields">
            <label>الاسم *<input value={form.name} placeholder="هنقرستيشن" onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <div className="row-2">
              <label>زيادة تلقائية على الأسعار (%)
                <input dir="ltr" inputMode="decimal" value={form.markup} onChange={(e) => setForm({ ...form, markup: e.target.value })} />
              </label>
              <label>عمولة المزود (%) — للتقارير
                <input dir="ltr" inputMode="decimal" value={form.commission} onChange={(e) => setForm({ ...form, commission: e.target.value })} />
              </label>
            </div>
            <p className="muted small">الزيادة التلقائية تُطبّق على الأصناف التي ليس لها سعر خاص لهذا المزود. مثال: 20% ← برجر 28 ر.س يصبح 33.60 ر.س.</p>
            <label className="inline check"><input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} /> نشط</label>
          </div>
        </Modal>
      )}
    </Shell>
  );
}
