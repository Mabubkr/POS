'use client';

import { Fragment, useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox } from '../../components/Shell';
import { api, sar } from '../../lib/api';

interface Change { f: string; from: unknown; to: unknown }
interface Row {
  id: string; createdAt: string; userId: string | null; userName: string | null; action: string; label: string;
  entity: string | null; entityId: string | null; entityName: string | null; changes: Change[] | null; meta: Record<string, unknown> | null; ip: string | null;
}
interface Resp { rows: Row[]; more: boolean; users: { id: string; name: string }[] }

/** أسماء الحقول بالعربية */
const FIELDS: Record<string, string> = {
  name: 'الاسم', nameEn: 'الاسم بالإنجليزية', price: 'السعر', branchPrice: 'سعر الفرع', isAvailable: 'متاح في الفرع', isActive: 'مفعّل',
  sku: 'الكود', sapCode: 'رقم SAP', kind: 'النوع', shortName: 'الاسم المختصر', category: 'التصنيف', modifierGroups: 'مجموعات الإضافات',
  stockItem: 'صنف المخزون', parent: 'المنتج الأب', sizeName: 'المقاس', sizeCode: 'رمز المقاس', sortOrder: 'الترتيب', description: 'الوصف',
  calories: 'السعرات', kitchenStation: 'قسم المطبخ', imageUrl: 'الصورة', permissions: 'الصلاحيات', role: 'الدور', email: 'البريد',
  branches: 'الفروع', passwordHash: 'كلمة المرور', pinHash: 'رمز PIN', locale: 'اللغة', code: 'الكود', status: 'الحالة', ownership: 'الملكية',
  region: 'المنطقة', franchisee: 'شركة الامتياز', vatNumber: 'الرقم الضريبي', crNumber: 'السجل التجاري', address: 'العنوان', phone: 'الجوال',
  dayCutoffMinutes: 'بداية يوم العمل', orderTypes: 'أنواع الطلب', keepOrderType: 'بقاء نوع الطلب بعد البيع', driveThruPlateRequired: 'رقم السيارة إلزامي (درايف ثرو)', pricesIncludeVat: 'الأسعار شاملة الضريبة', zatcaMode: 'وضع الفوترة',
  zatcaEnv: 'بيئة الفوترة', menuNote: 'ملاحظة المنيو', kind_: 'التصنيف', glAccount: 'حساب SAP', requiresRef: 'يطلب رقم العملية',
  minSelect: 'الحد الأدنى', maxSelect: 'الحد الأقصى', baseUnit: 'وحدة الاستهلاك', purchaseUnit: 'وحدة الشراء', purchaseFactor: 'معامل الشراء',
  storageUnit: 'وحدة التخزين', storageFactor: 'معامل التخزين', reorderLevel: 'حد إعادة الطلب', type: 'النوع', costCenter: 'مركز التكلفة',
  warehouseCode: 'كود المستودع', cashAccount: 'حساب الصندوق', royaltyBp: 'نسبة رسوم الامتياز', marketingBp: 'نسبة التسويق', legalName: 'الاسم القانوني',
};
const MONEY = /price$|Price$|^modifier:[^:]+$|amount/;
const ACTIONS: [string, string][] = [
  ['', 'كل الأحداث'], ['product', 'المنتجات والأسعار'], ['modifiers', 'الإضافات'], ['recipe', 'الوصفات'], ['role', 'الأدوار والصلاحيات'],
  ['user', 'المستخدمون'], ['auth', 'الدخول وكلمات المرور'], ['company', 'بيانات المنشأة'], ['branch', 'الفروع'], ['device', 'الأجهزة'],
  ['tender', 'طرق الدفع'], ['item', 'أصناف المخزون'], ['purchase', 'المشتريات'], ['stockdoc', 'مستندات المخزون'], ['import', 'الاستيراد'],
  ['period', 'الإقفالات'], ['day', 'إقفال الأيام'],
];

const fieldLabel = (f: string) => {
  if (f.startsWith('modifier:')) return f.endsWith(':off') ? `إيقاف «${f.slice(9, -4)}»` : `سعر إضافة «${f.slice(9)}»`;
  if (f.startsWith('item:')) return `كمية «${f.slice(5)}»`;
  return FIELDS[f] ?? f;
};
function show(f: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'نعم' : 'لا';
  if (typeof v === 'number' && MONEY.test(f)) return sar(v);
  if (f === 'dayCutoffMinutes' && typeof v === 'number') return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`;
  if (Array.isArray(v)) return v.join('، ');
  return String(v);
}
const time = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Riyadh', day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

function Changes({ row }: { row: Row }) {
  const ch = row.changes ?? [];
  const created = row.action.endsWith('.create');
  if (!ch.length) {
    const meta = row.meta && Object.entries(row.meta).filter(([, v]) => v !== undefined && v !== null && typeof v !== 'object');
    return meta && meta.length ? <span className="muted small">{meta.map(([k, v]) => `${fieldLabel(k)}: ${show(k, v)}`).join(' · ')}</span> : <span className="faint">—</span>;
  }
  return (
    <ul className="changes">
      {ch.map((c) => {
        if (Array.isArray(c.from) || Array.isArray(c.to)) {
          const add = (c.to as string[]) ?? [], rem = (c.from as string[]) ?? [];
          return (
            <li key={c.f}><strong>{fieldLabel(c.f)}:</strong>
              {add.length > 0 && <span className="pos"> + {add.join('، ')}</span>}
              {rem.length > 0 && <span className="neg"> − {rem.join('، ')}</span>}
            </li>
          );
        }
        if (created) return <li key={c.f}><strong>{fieldLabel(c.f)}:</strong> {show(c.f, c.to)}</li>;
        if (c.f.endsWith('Hash')) return <li key={c.f}><strong>{fieldLabel(c.f)}:</strong> {c.to == null ? 'أُزيل' : 'تغيّر'}</li>;
        return (
          <li key={c.f}><strong>{fieldLabel(c.f)}:</strong> <span className="neg strike">{show(c.f, c.from)}</span> ← <span className="pos">{show(c.f, c.to)}</span></li>
        );
      })}
    </ul>
  );
}

export default function AuditPage() {
  const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
  const [from, setFrom] = useState(new Date(Date.now() + 3 * 3600_000 - 29 * 86400_000).toISOString().slice(0, 10));
  const [to, setTo] = useState(today);
  const [userId, setUserId] = useState('');
  const [action, setAction] = useState('');
  const [q, setQ] = useState('');
  const [entity, setEntity] = useState<{ entity: string; entityId: string } | null>(null);
  const [data, setData] = useState<Resp | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // رابط مباشر لسجل كيان واحد: /audit?entity=product&entityId=…
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    if (p.get('entity') && p.get('entityId')) setEntity({ entity: p.get('entity')!, entityId: p.get('entityId')! });
  }, []);

  const query = useCallback((before?: string) => new URLSearchParams({
    from, to, ...(userId ? { userId } : {}), ...(action ? { action } : {}), ...(q.trim() ? { q: q.trim() } : {}),
    ...(entity ?? {}), ...(before ? { before } : {}),
  }), [from, to, userId, action, q, entity]);

  useEffect(() => {
    const t = setTimeout(() => {
      setLoading(true);
      setError(null);
      api<Resp>(`/admin/audit?${query()}`).then(setData).catch((e) => setError(e.message)).finally(() => setLoading(false));
    }, 250);
    return () => clearTimeout(t);
  }, [query]);

  const more = async () => {
    if (!data?.rows.length) return;
    const next = await api<Resp>(`/admin/audit?${query(data.rows[data.rows.length - 1].createdAt)}`);
    setData({ ...next, rows: [...data.rows, ...next.rows] });
  };

  let lastDay = '';
  return (
    <Shell title="سجل التدقيق" exportInfo={`${from} ← ${to}`}>
      <div className="toolbar">
        <label className="inline">من <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
        <label className="inline">إلى <input type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
        <select value={action} onChange={(e) => setAction(e.target.value)} aria-label="نوع الحدث">
          {ACTIONS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select value={userId} onChange={(e) => setUserId(e.target.value)} aria-label="المستخدم">
          <option value="">كل المستخدمين</option>
          {data?.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
        <input placeholder="بحث باسم المنتج أو المستخدم" value={q} onChange={(e) => setQ(e.target.value)} />
        {entity && <button className="btn small" onClick={() => setEntity(null)}>سجل عنصر واحد ✕</button>}
        {loading && <span className="muted small">جارٍ التحميل…</span>}
      </div>
      <p className="muted small" style={{ marginTop: 0 }}>
        كل تعديل في لوحة التحكم يُسجَّل تلقائيًا بمن قام به ووقته وما تغيّر بالضبط (السعر قبل وبعد، الصلاحيات المضافة والمحذوفة…).
        كلمات المرور ورموز الدخول يُذكر تغيّرها دون قيمها. السجل للقراءة فقط ولا يمكن تعديله أو حذفه.
      </p>
      <ErrorBox error={error} />
      <div className="card">
        <table className="audit">
          <thead><tr><th>الوقت</th><th>المستخدم</th><th>الحدث</th><th>العنصر</th><th>ما تغيّر</th></tr></thead>
          <tbody>
            {data?.rows.map((r) => {
              const day = time(r.createdAt).split(',')[0];
              const head = day !== lastDay;
              lastDay = day;
              return (
                <Fragment key={r.id}>
                  {head && <tr className="group-row"><td colSpan={5}>{day}</td></tr>}
                  <tr className={r.action === 'auth.login_failed' ? 'warn-row' : ''}>
                    <td className="small" dir="ltr">{time(r.createdAt).split(', ')[1]}</td>
                    <td>{r.userName ?? <span className="muted">—</span>}{r.ip && <div className="faint small" dir="ltr">{r.ip}</div>}</td>
                    <td>{r.label}</td>
                    <td>
                      {r.entityName ?? <span className="faint">—</span>}
                      {r.entityId && r.entity && !entity && (
                        <button className="btn ghost small" title="كل تغييرات هذا العنصر" onClick={() => setEntity({ entity: r.entity!, entityId: r.entityId! })}>السجل</button>
                      )}
                    </td>
                    <td><Changes row={r} /></td>
                  </tr>
                </Fragment>
              );
            })}
            {data && !data.rows.length && <tr><td colSpan={5} className="muted">لا توجد أحداث بهذه الفلاتر</td></tr>}
          </tbody>
        </table>
        {data?.more && <p><button className="btn small" onClick={more}>عرض أقدم</button></p>}
      </div>
    </Shell>
  );
}
