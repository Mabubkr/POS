'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import CashierVersions from '../../components/CashierVersions';
import OwnershipModal from '../../components/OwnershipModal';
import DeviceUnlink from '../../components/DeviceUnlink';
import SearchSelect from '../../components/SearchSelect';
import {
  API_ORIGIN, BRANCH_STATUS, Branch, Franchisee, OWNERSHIP, REGION_LEVEL, Region, RegionLevel, api, del, getSession, post, put, regionTree,
} from '../../lib/api';
import { DELIVERY_MODE, LOCATION_TYPE } from '../../lib/supply';

/** خيارات بداية يوم العمل (دقائق بعد منتصف الليل) */
const CUTOFFS = [0, 60, 120, 180, 240, 300, 360, 420, 480, 540, 600, 660, 720];
const cutoffText = (m: number) => (m === 0 ? '12:00 منتصف الليل' : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} ${m < 720 ? 'صباحًا' : 'ظهرًا'}`);

type Tab = 'branches' | 'sites' | 'regions' | 'franchisees';

interface BranchForm {
  id?: string; code: string; codeLocked: boolean; name: string; nameEn: string; address: string; status: Branch['status'];
  regionId: string; ownership: Branch['ownership']; franchiseeId: string;
  city: string; district: string; street: string; buildingNumber: string; postalCode: string;
  costCenter: string; warehouseCode: string; cashAccount: string; paymentProvider: string;
  /** '' = إعداد المنشأة */
  dayCutoff: string;
  /** الدولة والمنطقة الزمنية ونسبة الضريبة (%؛ '' = 15% في السعودية) */
  countryCode: string; timezone: string; taxPercent: string; countryLocked: boolean;
  /** التوريد */
  locationType: string; supplySourceId: string; deliveryMode: string;
}
const emptyBranch: BranchForm = {
  code: '', codeLocked: false, name: '', nameEn: '', address: '', status: 'ACTIVE', regionId: '', ownership: 'OWNED', franchiseeId: '',
  city: '', district: '', street: '', buildingNumber: '', postalCode: '',
  costCenter: '', warehouseCode: '', cashAccount: '', paymentProvider: '',
  dayCutoff: '', countryCode: 'SA', timezone: '', taxPercent: '', countryLocked: false,
  locationType: 'STORE', supplySourceId: '', deliveryMode: 'DELIVERY',
};

/** دولة يُفتح فيها فرع (من الخادم) */
interface Country { code: string; nameAr: string; currency: string; symbolAr: string; timezone: string; defaultTaxBp?: number; zatca: boolean }

interface RegionForm { id?: string; code: string; name: string; nameEn: string; parentId: string; level: RegionLevel; sortOrder: string; isActive: boolean }

interface FranchiseeForm {
  id?: string; code: string; name: string; nameEn: string; vatNumber: string; crNumber: string;
  street: string; buildingNumber: string; district: string; city: string; postalCode: string;
  contactName: string; phone: string; email: string;
  royalty: string; marketing: string; threshold: string; feePeriod: 'MONTHLY' | 'QUARTERLY'; notes: string; isActive: boolean;
}
const emptyFranchisee: FranchiseeForm = {
  code: '', name: '', nameEn: '', vatNumber: '', crNumber: '', street: '', buildingNumber: '', district: '', city: '', postalCode: '',
  contactName: '', phone: '', email: '',
  royalty: '', marketing: '', threshold: '', feePeriod: 'MONTHLY', notes: '', isActive: true,
};

interface NewToken { deviceId: string; name: string; token: string }

const fmtSeen = (iso: string | null) => {
  if (!iso) return 'لم يتصل بعد';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 2) return 'متصل الآن';
  if (mins < 60) return `آخر اتصال قبل ${mins} دقيقة`;
  if (mins < 1440) return `آخر اتصال قبل ${Math.round(mins / 60)} ساعة`;
  return `آخر اتصال ${new Date(iso).toLocaleDateString('en-GB')}`;
};
const pct = (bp: number) => `${(bp / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
const toBp = (s: string) => Math.round((parseFloat(s) || 0) * 100);
const t = (s: string) => s.trim() || undefined;
const statusBadge = (s: string) => <span className={`badge ${s === 'ACTIVE' ? 'b-ok' : s === 'SUSPENDED' ? 'b-warn' : 'b-wait'}`}>{BRANCH_STATUS[s] ?? s}</span>;
const addressDone = (b: Branch) => !!(b.street && b.buildingNumber && b.postalCode && b.district && b.city);

export default function BranchesPage() {
  const companyCutoff = getSession()?.company.dayCutoffMinutes ?? null;
  const [tab, setTab] = useState<Tab>('branches');
  const [list, setList] = useState<Branch[]>([]);
  const [regions, setRegions] = useState<Region[]>([]);
  const [franchisees, setFranchisees] = useState<Franchisee[]>([]);
  const [countries, setCountries] = useState<Country[]>([]);
  const [form, setForm] = useState<BranchForm | null>(null);
  const [regionForm, setRegionForm] = useState<RegionForm | null>(null);
  const [frForm, setFrForm] = useState<FranchiseeForm | null>(null);
  const [devicesOf, setDevicesOf] = useState<string | null>(null);
  const [transferOf, setTransferOf] = useState<string | null>(null);
  const [token, setToken] = useState<NewToken | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [fRegion, setFRegion] = useState('');
  const [fOwn, setFOwn] = useState('');
  const [fStatus, setFStatus] = useState('');

  const load = useCallback(() => {
    api<Branch[]>('/admin/branches').then(setList).catch((e) => setError(e.message));
    api<Region[]>('/admin/regions').then(setRegions).catch(() => {});
    api<Franchisee[]>('/admin/franchisees').then(setFranchisees).catch(() => {});
    api<Country[]>('/admin/countries').then(setCountries).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      load();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };

  const tree = useMemo(() => regionTree(regions), [regions]);
  // فلتر المنطقة يشمل المناطق الفرعية تحتها
  const regionScope = useMemo(() => {
    if (!fRegion || fRegion === '-') return null;
    const ids = new Set([fRegion]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const r of regions) if (r.parentId && ids.has(r.parentId) && !ids.has(r.id)) { ids.add(r.id); grew = true; }
    }
    return ids;
  }, [fRegion, regions]);

  const isStore = (b: Branch) => (b.locationType ?? 'STORE') === 'STORE';
  const stores = useMemo(() => list.filter(isStore), [list]);
  const sites = useMemo(() => list.filter((b) => !isStore(b)), [list]);

  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return stores
      .filter((b) => !fRegion || (fRegion === '-' ? !b.regionId : !!b.regionId && regionScope!.has(b.regionId)))
      .filter((b) => !fOwn || b.ownership === fOwn)
      .filter((b) => !fStatus || b.status === fStatus)
      .filter((b) => words.every((w) => `${b.code ?? ''} ${b.name} ${b.nameEn ?? ''} ${b.city ?? ''} ${b.franchisee?.name ?? ''}`.toLowerCase().includes(w)))
      .sort((a, b) => (a.code ?? '~').localeCompare(b.code ?? '~') || a.name.localeCompare(b.name, 'ar'));
  }, [stores, q, fRegion, regionScope, fOwn, fStatus]);

  const countryName = (code: string) => countries.find((c) => c.code === code)?.nameAr ?? code;
  const formCountry = countries.find((c) => c.code === form?.countryCode);

  // ───── الفروع ─────

  const editBranch = (b: Branch) => setForm({
    id: b.id, code: b.code ?? '', codeLocked: !!b.code, name: b.name, nameEn: b.nameEn ?? '', address: b.address ?? '', status: b.status,
    regionId: b.regionId ?? '', ownership: b.ownership, franchiseeId: b.franchiseeId ?? '',
    city: b.city ?? '', district: b.district ?? '', street: b.street ?? '', buildingNumber: b.buildingNumber ?? '', postalCode: b.postalCode ?? '',
    costCenter: b.costCenter ?? '', warehouseCode: b.warehouseCode ?? '', cashAccount: b.cashAccount ?? '', paymentProvider: b.paymentProvider ?? '',
    dayCutoff: b.dayCutoffMinutes == null ? '' : String(b.dayCutoffMinutes),
    countryCode: b.countryCode ?? 'SA', timezone: b.timezone ?? '', taxPercent: b.taxRateBp == null ? '' : String(b.taxRateBp / 100),
    countryLocked: !!b.hasOrders,
    locationType: b.locationType ?? 'STORE', supplySourceId: b.supplySourceId ?? '', deliveryMode: b.deliveryMode ?? 'DELIVERY',
  });

  async function saveBranch() {
    if (!form) return;
    if (!form.name.trim()) return setError('اسم الفرع مطلوب');
    if (form.ownership === 'FRANCHISE' && !form.franchiseeId) return setError('اختر شركة الامتياز');
    const tax = form.taxPercent.trim();
    if (tax !== '' && !(Number(tax) >= 0 && Number(tax) <= 50)) return setError('نسبة الضريبة بين 0 و50%');
    if (form.countryCode !== 'SA' && tax === '') return setError('حدد نسبة الضريبة لفرع خارج السعودية');
    const body = {
      name: form.name.trim(), nameEn: t(form.nameEn), address: t(form.address), status: form.status,
      ...(form.codeLocked ? {} : { code: t(form.code) }),
      regionId: form.regionId || null, ownership: form.ownership, franchiseeId: form.ownership === 'FRANCHISE' ? form.franchiseeId : null,
      city: t(form.city), district: t(form.district), street: t(form.street), buildingNumber: t(form.buildingNumber), postalCode: t(form.postalCode),
      costCenter: form.costCenter.trim(), warehouseCode: form.warehouseCode.trim(), cashAccount: form.cashAccount.trim(), paymentProvider: form.paymentProvider.trim(),
      dayCutoffMinutes: form.dayCutoff === '' ? null : Number(form.dayCutoff),
      countryCode: form.countryCode, timezone: form.timezone.trim(),
      taxRateBp: form.taxPercent.trim() === '' ? null : Math.round(Number(form.taxPercent) * 100),
      locationType: form.locationType,
      supplySourceId: form.locationType === 'STORE' ? form.supplySourceId || null : null,
      deliveryMode: form.deliveryMode,
    };
    if (await run(() => (form.id ? put(`/admin/branches/${form.id}`, body) : post('/admin/branches', body)))) setForm(null);
  }

  const deviceBranch = list.find((b) => b.id === devicesOf) ?? null;

  async function addDevice(b: Branch) {
    const name = prompt('اسم الجهاز (مثل: كاشير 2)', `كاشير ${b.devices.length + 1}`);
    if (!name) return;
    await run(async () => {
      const res = await post<{ id: string; name: string; token: string }>('/admin/devices', { branchId: b.id, type: 'CASHIER', name });
      setToken({ deviceId: res.id, name: res.name, token: res.token });
    });
  }

  async function resetToken(id: string, name: string) {
    if (!confirm(`إنشاء رمز جديد للجهاز "${name}"؟ سيتوقف الجهاز حتى تُدخل الرمز الجديد فيه.`)) return;
    await run(async () => {
      const res = await post<{ id: string; token: string }>(`/admin/devices/${id}/token`, {});
      setToken({ deviceId: res.id, name, token: res.token });
    });
  }

  async function addTable(b: Branch) {
    const name = prompt('رقم/اسم الطاولة', `T${b.tables.length + 1}`);
    if (!name) return;
    await run(() => post(`/admin/branches/${b.id}/tables`, { name }));
  }

  // ───── المناطق وشركات الامتياز ─────

  async function saveRegion() {
    if (!regionForm) return;
    const body = {
      code: regionForm.code.trim(), name: regionForm.name.trim(), nameEn: t(regionForm.nameEn),
      parentId: regionForm.parentId || null, level: regionForm.level, sortOrder: parseInt(regionForm.sortOrder) || 0, isActive: regionForm.isActive,
    };
    if (!body.code || !body.name) return setError('الكود والاسم مطلوبان');
    if (await run(() => (regionForm.id ? put(`/admin/regions/${regionForm.id}`, body) : post('/admin/regions', body)))) setRegionForm(null);
  }

  async function saveFranchisee() {
    if (!frForm) return;
    const body = {
      code: frForm.code.trim(), name: frForm.name.trim(), nameEn: t(frForm.nameEn), vatNumber: t(frForm.vatNumber), crNumber: t(frForm.crNumber),
      street: t(frForm.street), buildingNumber: t(frForm.buildingNumber), district: t(frForm.district), city: t(frForm.city), postalCode: t(frForm.postalCode),
      contactName: t(frForm.contactName), phone: t(frForm.phone), email: t(frForm.email),
      royaltyBp: toBp(frForm.royalty), marketingBp: toBp(frForm.marketing),
      marketingThreshold: frForm.threshold.trim() ? Math.round(parseFloat(frForm.threshold) * 100) : null,
      feePeriod: frForm.feePeriod, notes: t(frForm.notes), isActive: frForm.isActive,
    };
    if (!body.code || !body.name) return setError('الكود والاسم القانوني مطلوبان');
    if (await run(() => (frForm.id ? put(`/admin/franchisees/${frForm.id}`, body) : post('/admin/franchisees', body)))) setFrForm(null);
  }

  const regionName = (id: string | null) => regions.find((r) => r.id === id)?.name ?? '—';
  const anyForm = form || regionForm || frForm;

  return (
    <Shell
      title="الفروع والأجهزة"
      actions={
        tab === 'branches' ? <button className="btn primary" onClick={() => { setError(null); setForm({ ...emptyBranch, regionId: fRegion && fRegion !== '-' ? fRegion : '' }); }}>+ فرع جديد</button>
          : tab === 'sites' ? <button className="btn primary" onClick={() => { setError(null); setForm({ ...emptyBranch, locationType: 'WAREHOUSE' }); }}>+ مستودع أو مصنع</button>
          : tab === 'regions' ? <button className="btn primary" onClick={() => { setError(null); setRegionForm({ code: '', name: '', nameEn: '', parentId: '', level: 'REGION', sortOrder: '0', isActive: true }); }}>+ منطقة</button>
            : <button className="btn primary" onClick={() => { setError(null); setFrForm({ ...emptyFranchisee }); }}>+ شركة امتياز</button>
      }
    >
      <ErrorBox error={anyForm ? null : error} />
      <div className="tabs underline" role="tablist">
        {([['branches', 'الفروع', stores.length], ['sites', 'المستودعات والمصانع', sites.length], ['regions', 'المناطق', regions.length], ['franchisees', 'شركات الامتياز', franchisees.length]] as const).map(([k, label, n]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={`tab ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>
            {label} <span className="muted small">({n})</span>
          </button>
        ))}
      </div>

      {tab === 'branches' && (
        <>
          <div className="toolbar">
            <input type="search" placeholder="بحث بالكود أو الاسم أو المدينة" value={q} onChange={(e) => setQ(e.target.value)} aria-label="بحث" />
            <select value={fRegion} onChange={(e) => setFRegion(e.target.value)} aria-label="المنطقة">
              <option value="">كل المناطق</option>
              {tree.map((r) => <option key={r.id} value={r.id}>{'  '.repeat(r.depth)}{r.name}</option>)}
              <option value="-">بدون منطقة</option>
            </select>
            <select value={fOwn} onChange={(e) => setFOwn(e.target.value)} aria-label="الملكية">
              <option value="">المملوكة والامتياز</option>
              <option value="OWNED">مملوك</option>
              <option value="FRANCHISE">امتياز</option>
            </select>
            <select value={fStatus} onChange={(e) => setFStatus(e.target.value)} aria-label="الحالة">
              <option value="">كل الحالات</option>
              {Object.entries(BRANCH_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <span className="muted small">{shown.length} من {stores.length}</span>
          </div>
          <CashierVersions />
          <div className="card">
            <table>
              <thead><tr><th>الكود</th><th>الفرع</th><th>المنطقة</th><th>الملكية</th><th>الأجهزة</th><th>الحالة</th><th></th></tr></thead>
              <tbody>
                {shown.map((b) => {
                  const active = b.devices.filter((d) => d.active);
                  const last = active.map((d) => d.lastSeenAt).filter(Boolean).sort().pop() ?? null;
                  return (
                    <tr key={b.id} className={b.status === 'CLOSED' ? 'dim' : ''}>
                      <td dir="ltr" className="mono">{b.code ?? <span className="muted">—</span>}</td>
                      <td>
                        <strong>{b.name}</strong>
                        <div className="muted small">{b.city ?? 'بدون مدينة'}</div>
                        {(b.countryCode ?? 'SA') !== 'SA' && <div className="small"><span className="badge">{countryName(b.countryCode!)} · {b.currency}</span></div>}
                        {(b.countryCode ?? 'SA') === 'SA' && !addressDone(b) && <div className="warn-text small">العنوان الوطني ناقص (مطلوب في الفاتورة)</div>}
                        {b.ownership === 'OWNED' && !b.costCenter && <div className="muted small">بلا مركز تكلفة</div>}
                      </td>
                      <td className="small">{b.region?.name ?? <span className="muted">—</span>}</td>
                      <td className="small">
                        {OWNERSHIP[b.ownership]}
                        {b.franchisee && <div className="muted">{b.franchisee.name}</div>}
                      </td>
                      <td className="small">{active.length ? `${active.length} · ${fmtSeen(last)}` : <span className="muted">لا أجهزة</span>}</td>
                      <td>{statusBadge(b.status)}</td>
                      <td className="row-actions">
                        <button className="btn small" onClick={() => { setError(null); editBranch(b); }}>تعديل</button>
                        <button className="btn ghost small" onClick={() => setDevicesOf(b.id)}>الأجهزة</button>
                        <button className="btn ghost small" onClick={() => setTransferOf(b.id)}>الملكية</button>
                      </td>
                    </tr>
                  );
                })}
                {!shown.length && <tr><td colSpan={7} className="muted">لا توجد فروع مطابقة</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'sites' && (
        <div className="card">
          <p className="muted small" style={{ marginTop: 0 }}>
            المستودعات والمصانع (المحامص والمطابخ المركزية) مواقع مخزون تورّد للفروع، ولا تبيع للعملاء. اختر لكل فرع مصدر توريده من شاشة الفرع.
          </p>
          <table>
            <thead><tr><th>الكود</th><th>الموقع</th><th>النوع</th><th>يورّد لـ</th><th>الحالة</th><th></th></tr></thead>
            <tbody>
              {sites.map((b) => {
                const served = stores.filter((x) => x.supplySourceId === b.id);
                return (
                  <tr key={b.id} className={b.status === 'CLOSED' ? 'dim' : ''}>
                    <td dir="ltr" className="mono">{b.code ?? <span className="muted">—</span>}</td>
                    <td><strong>{b.name}</strong><div className="muted small">{b.city ?? 'بدون مدينة'}</div></td>
                    <td><span className="badge b-info">{LOCATION_TYPE[b.locationType!]}</span></td>
                    <td className="small">{served.length ? `${served.length} فرع` : <span className="muted">لا فروع بعد</span>}
                      {served.length > 0 && <div className="muted">{served.slice(0, 3).map((x) => x.name).join('، ')}{served.length > 3 ? '…' : ''}</div>}
                    </td>
                    <td>{statusBadge(b.status)}</td>
                    <td className="row-actions">
                      <button className="btn small" onClick={() => { setError(null); editBranch(b); }}>تعديل</button>
                      <button className="btn ghost small" onClick={() => setDevicesOf(b.id)}>الأجهزة</button>
                    </td>
                  </tr>
                );
              })}
              {!sites.length && <tr><td colSpan={6} className="muted">لا مستودعات بعد. أضف المستودع أو المحمصة، ثم اربط الفروع بها.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'regions' && (
        <div className="card">
          <p className="muted small" style={{ marginTop: 0 }}>
            الشركة ← المنطقة ← المدينة ← الحي ← الفرع. حدّد مستوى كل عقدة (منطقة / مدينة / حي) لتجميع المبيعات عليه في تقرير «المبيعات حسب المنطقة والمدينة والحي».
            فلتر أي عقدة يشمل كل ما تحتها.
          </p>
          <table>
            <thead><tr><th>الكود</th><th>المنطقة</th><th>المستوى</th><th>تتبع</th><th>الفروع</th><th>الحالة</th><th></th></tr></thead>
            <tbody>
              {tree.map((r) => (
                <tr key={r.id} className={r.isActive ? '' : 'dim'}>
                  <td dir="ltr" className="mono">{r.code}</td>
                  <td style={{ paddingInlineStart: 12 + r.depth * 22 }}><strong>{r.name}</strong>{r.nameEn && <span className="muted small"> · {r.nameEn}</span>}</td>
                  <td className="small">{REGION_LEVEL[r.level ?? 'REGION']}</td>
                  <td className="small">{r.parentId ? regionName(r.parentId) : <span className="muted">—</span>}</td>
                  <td>{r.branchCount}</td>
                  <td>{r.isActive ? <span className="badge b-ok">نشطة</span> : <span className="badge b-wait">موقوفة</span>}</td>
                  <td><button className="btn small" onClick={() => { setError(null); setRegionForm({ id: r.id, code: r.code, name: r.name, nameEn: r.nameEn ?? '', parentId: r.parentId ?? '', level: r.level ?? 'REGION', sortOrder: String(r.sortOrder), isActive: r.isActive }); }}>تعديل</button></td>
                </tr>
              ))}
              {!regions.length && <tr><td colSpan={7} className="muted">لا توجد مناطق بعد. أضف المناطق ثم اربط كل فرع بمنطقته.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'franchisees' && (
        <div className="card">
          <p className="muted small" style={{ marginTop: 0 }}>
            شركة الامتياز كيان قانوني مستقل: فواتير فروعها تصدر باسمها ورقمها الضريبي، وأجهزتها تُربط بالهيئة برمز OTP من بوابة «فاتورة» الخاصة بها. عملياتها لا تُرحَّل إلى SAP.
          </p>
          <table>
            <thead><tr><th>الكود</th><th>الاسم القانوني</th><th>الرقم الضريبي</th><th>الفروع</th><th>نسبة المبيعات</th><th>الدعاية</th><th></th></tr></thead>
            <tbody>
              {franchisees.map((f) => (
                <tr key={f.id} className={f.isActive ? '' : 'dim'}>
                  <td dir="ltr" className="mono">{f.code}</td>
                  <td><strong>{f.name}</strong>{f.contactName && <div className="muted small">{f.contactName}{f.phone ? ` · ${f.phone}` : ''}</div>}</td>
                  <td dir="ltr" className="mono small">{f.vatNumber ?? <span className="warn-text">ناقص</span>}</td>
                  <td>{f.branches.length}</td>
                  <td>{f.royaltyBp ? pct(f.royaltyBp) : '—'}</td>
                  <td className="small">{f.marketingBp ? `${pct(f.marketingBp)}${f.marketingThreshold ? ` بعد ${(f.marketingThreshold / 100).toLocaleString('en-US')} ر.س` : ''}` : '—'}</td>
                  <td><button className="btn small" onClick={() => {
                    setError(null);
                    setFrForm({
                      id: f.id, code: f.code, name: f.name, nameEn: f.nameEn ?? '', vatNumber: f.vatNumber ?? '', crNumber: f.crNumber ?? '',
                      street: f.street ?? '', buildingNumber: f.buildingNumber ?? '', district: f.district ?? '', city: f.city ?? '', postalCode: f.postalCode ?? '',
                      contactName: f.contactName ?? '', phone: f.phone ?? '', email: f.email ?? '',
                      royalty: f.royaltyBp ? String(f.royaltyBp / 100) : '', marketing: f.marketingBp ? String(f.marketingBp / 100) : '',
                      threshold: f.marketingThreshold != null ? String(f.marketingThreshold / 100) : '', feePeriod: f.feePeriod, notes: f.notes ?? '', isActive: f.isActive,
                    });
                  }}>تعديل</button></td>
                </tr>
              ))}
              {!franchisees.length && <tr><td colSpan={7} className="muted">لا توجد شركات امتياز بعد.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {form && (
        <Modal title={form.locationType !== 'STORE'
            ? (form.id ? `تعديل ${LOCATION_TYPE[form.locationType]}${form.code ? ` ${form.code}` : ''}` : `${LOCATION_TYPE[form.locationType]} جديد`)
            : form.id ? `تعديل الفرع${form.code ? ` ${form.code}` : ''}` : 'فرع جديد'} onClose={() => setForm(null)}
          footer={<>
            <ErrorBox error={error} />
            <button className="btn" onClick={() => setForm(null)}>إلغاء</button>
            <button className="btn primary" onClick={saveBranch}>حفظ</button>
          </>}>
          <div className="fields">
            <div className="row-2">
              <label>كود الفرع {form.codeLocked ? '(ثابت)' : ''}
                <input dir="ltr" value={form.code} disabled={form.codeLocked} placeholder="BR-0001" maxLength={20}
                  onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} />
              </label>
              <label>الحالة
                <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as Branch['status'] })}>
                  {Object.entries(BRANCH_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
            </div>
            {!form.codeLocked && <p className="muted small" style={{ margin: 0 }}>الكود لا يتغير بعد حفظه، وتحمله القيود والتقارير.</p>}
            <div className="row-2">
              <label>{form.locationType === 'STORE' ? 'اسم الفرع' : 'الاسم'} *<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
              <label>بالإنجليزية<input dir="ltr" value={form.nameEn} onChange={(e) => setForm({ ...form, nameEn: e.target.value })} /></label>
            </div>
            <label>المنطقة
              <select value={form.regionId} onChange={(e) => setForm({ ...form, regionId: e.target.value })}>
                <option value="">بدون منطقة</option>
                {tree.map((r) => <option key={r.id} value={r.id}>{'  '.repeat(r.depth)}{r.name}</option>)}
              </select>
            </label>

            {form.locationType === 'STORE' && <>
            <h3>الملكية</h3>
            {form.id && (
              <div className="warn-box small">
                بعد أول بيع لا يُغيَّر المالك من هنا: استخدم{' '}
                <button type="button" className="btn small" onClick={() => { const id = form.id!; setForm(null); setTransferOf(id); }}>نقل ملكية الفرع</button>{' '}
                بتاريخ النقل ومرجع موافقة الشركة، حتى تبقى المبيعات والفواتير السابقة باسم المالك السابق.
              </div>
            )}
            <div className="row-2">
              {(['OWNED', 'FRANCHISE'] as const).map((o) => (
                <label key={o} className={`mode ${form.ownership === o ? 'on' : ''}`}>
                  <input type="radio" name="own" checked={form.ownership === o} onChange={() => setForm({ ...form, ownership: o })} hidden />
                  <strong>{o === 'OWNED' ? 'مملوك 100%' : 'امتياز تجاري'}</strong>
                  <span className="muted small">{o === 'OWNED' ? 'الفاتورة باسم المنشأة، ويُرحَّل إلى SAP' : 'الفاتورة باسم شركة الامتياز، ولا يُرحَّل إلى SAP'}</span>
                </label>
              ))}
            </div>
            {form.ownership === 'FRANCHISE' && (
              <label>شركة الامتياز *
                <select value={form.franchiseeId} onChange={(e) => setForm({ ...form, franchiseeId: e.target.value })}>
                  <option value="">— اختر —</option>
                  {franchisees.filter((f) => f.isActive || f.id === form.franchiseeId).map((f) => <option key={f.id} value={f.id}>{f.name} ({f.code})</option>)}
                </select>
                {!franchisees.length && <span className="warn-text small">أضف شركة الامتياز أولًا من تبويب «شركات الامتياز».</span>}
              </label>
            )}
            </>}

            <h3>التوريد</h3>
            <div className="row-2">
              <label>نوع الموقع
                <select value={form.locationType} onChange={(e) => setForm({ ...form, locationType: e.target.value, ...(e.target.value !== 'STORE' ? { ownership: 'OWNED' as const, franchiseeId: '' } : {}) })}>
                  {Object.entries(LOCATION_TYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              {form.locationType === 'STORE' && (
                <label>يورّد له
                  <SearchSelect value={form.supplySourceId} onChange={(v) => setForm({ ...form, supplySourceId: v })} allLabel="— لم يُحدَّد —"
                    options={[
                      ...sites.filter((b) => b.id !== form.id).map((b) => ({ value: b.id, label: b.name, group: 'المستودعات والمصانع' })),
                      ...stores.filter((b) => b.id !== form.id && b.ownership === 'OWNED').map((b) => ({ value: b.id, label: b.name, hint: b.code ?? undefined, group: 'فرع بمطبخ مركزي' })),
                    ]} />
                </label>
              )}
            </div>
            {form.locationType === 'STORE' && (
              <label>كيف يصل الطلب
                <select value={form.deliveryMode} onChange={(e) => setForm({ ...form, deliveryMode: e.target.value })}>
                  {Object.entries(DELIVERY_MODE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
            )}

            <h3>الدولة والضريبة</h3>
            <div className="row-2">
              <label>الدولة
                <select value={form.countryCode} disabled={form.countryLocked}
                  onChange={(e) => setForm({ ...form, countryCode: e.target.value, timezone: '', taxPercent: '' })}>
                  {(countries.length ? countries : [{ code: 'SA', nameAr: 'السعودية', currency: 'SAR' } as Country]).map((c) =>
                    <option key={c.code} value={c.code}>{c.nameAr} ({c.currency})</option>)}
                </select>
              </label>
              <label>نسبة الضريبة %{form.countryCode !== 'SA' ? ' *' : ''}
                <input dir="ltr" inputMode="decimal" value={form.taxPercent} placeholder={form.countryCode === 'SA' ? '15' : ''}
                  onChange={(e) => setForm({ ...form, taxPercent: e.target.value.replace(/[^\d.]/g, '') })} />
              </label>
            </div>
            <label>المنطقة الزمنية
              <input dir="ltr" value={form.timezone} disabled={form.countryLocked} placeholder={formCountry?.timezone ?? 'Asia/Riyadh'}
                onChange={(e) => setForm({ ...form, timezone: e.target.value })} />
              <span className="muted small">
                {form.countryLocked
                  ? 'لا تتغير الدولة ولا المنطقة الزمنية بعد أول بيع في الفرع.'
                  : `العملة ${formCountry?.currency ?? 'SAR'}. اترك المنطقة فارغة لتكون منطقة الدولة، وحدّدها في الدول متعددة المناطق (الولايات المتحدة مثلًا: America/Chicago).`}
                {formCountry && !formCountry.zatca && ' لا تُرسل فواتير هذا الفرع لهيئة الزكاة.'}
              </span>
            </label>

            <label>العنوان المختصر (يظهر في رأس الفاتورة)<input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></label>
            <h3>{form.countryCode === 'SA' ? 'العنوان الوطني (مطلوب في الفاتورة الإلكترونية)' : 'العنوان'}</h3>
            <div className="row-2">
              <label>المدينة<input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></label>
              <label>الحي<input value={form.district} onChange={(e) => setForm({ ...form, district: e.target.value })} /></label>
            </div>
            <label>الشارع<input value={form.street} onChange={(e) => setForm({ ...form, street: e.target.value })} /></label>
            <div className="row-2">
              <label>رقم المبنى (4 أرقام)<input dir="ltr" inputMode="numeric" maxLength={4} value={form.buildingNumber}
                onChange={(e) => setForm({ ...form, buildingNumber: e.target.value.replace(/\D/g, '') })} /></label>
              <label>الرمز البريدي (5 أرقام)<input dir="ltr" inputMode="numeric" maxLength={5} value={form.postalCode}
                onChange={(e) => setForm({ ...form, postalCode: e.target.value.replace(/\D/g, '') })} /></label>
            </div>

            {form.locationType === 'STORE' && <>
            <h3>يوم العمل</h3>
            <label>بداية يوم العمل لهذا الفرع
              <select value={form.dayCutoff} onChange={(e) => setForm({ ...form, dayCutoff: e.target.value })}>
                <option value="">حسب إعداد المنشأة{companyCutoff != null ? ` (${cutoffText(companyCutoff)})` : ''}</option>
                {CUTOFFS.map((m) => <option key={m} value={m}>{cutoffText(m)}</option>)}
              </select>
              <span className="muted small">للفروع التي تُغلق متأخرًا أو تعمل 24 ساعة. مبيعات ما بعد منتصف الليل وقبل هذا الوقت تُحسب لليوم السابق. التغيير يسري على الطلبات الجديدة.</span>
            </label>
            </>}

            <h3>الربط المحاسبي</h3>
            <div className="row-2">
              <label>مركز التكلفة / الربحية{form.ownership === 'OWNED' ? ' (للمملوك)' : ''}<input dir="ltr" value={form.costCenter} onChange={(e) => setForm({ ...form, costCenter: e.target.value })} /></label>
              <label>المستودع<input dir="ltr" value={form.warehouseCode} onChange={(e) => setForm({ ...form, warehouseCode: e.target.value })} /></label>
            </div>
            {form.locationType === 'STORE' && (
              <div className="row-2">
                <label>حساب صندوق الفرع<input dir="ltr" value={form.cashAccount} onChange={(e) => setForm({ ...form, cashAccount: e.target.value })} /></label>
                <label>مزود أجهزة الشبكة<input value={form.paymentProvider} placeholder="جيديا، نيوليب…" onChange={(e) => setForm({ ...form, paymentProvider: e.target.value })} /></label>
              </div>
            )}
          </div>
        </Modal>
      )}

      {regionForm && (
        <Modal title={regionForm.id ? `تعديل المنطقة ${regionForm.code}` : 'منطقة جديدة'} onClose={() => setRegionForm(null)}
          footer={<>
            <ErrorBox error={error} />
            <button className="btn" onClick={() => setRegionForm(null)}>إلغاء</button>
            <button className="btn primary" onClick={saveRegion}>حفظ</button>
          </>}>
          <div className="fields">
            <div className="row-2">
              <label>الكود {regionForm.id ? '(ثابت)' : '*'}<input dir="ltr" value={regionForm.code} disabled={!!regionForm.id} placeholder="R-CENTRAL" maxLength={20}
                onChange={(e) => setRegionForm({ ...regionForm, code: e.target.value.toUpperCase() })} /></label>
              <label>الترتيب<input dir="ltr" inputMode="numeric" value={regionForm.sortOrder} onChange={(e) => setRegionForm({ ...regionForm, sortOrder: e.target.value.replace(/[^\d-]/g, '') })} /></label>
            </div>
            <div className="row-2">
              <label>الاسم *<input value={regionForm.name} onChange={(e) => setRegionForm({ ...regionForm, name: e.target.value })} /></label>
              <label>بالإنجليزية<input dir="ltr" value={regionForm.nameEn} onChange={(e) => setRegionForm({ ...regionForm, nameEn: e.target.value })} /></label>
            </div>
            <label>المستوى
              <select value={regionForm.level} onChange={(e) => setRegionForm({ ...regionForm, level: e.target.value as RegionLevel })}>
                {Object.entries(REGION_LEVEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <label>تتبع منطقة (اختياري، لمنطقة فرعية)
              <select value={regionForm.parentId} onChange={(e) => setRegionForm({ ...regionForm, parentId: e.target.value })}>
                <option value="">— منطقة رئيسية —</option>
                {tree.filter((r) => r.id !== regionForm.id).map((r) => <option key={r.id} value={r.id}>{'  '.repeat(r.depth)}{r.name}</option>)}
              </select>
            </label>
            <label className="inline check">
              <input type="checkbox" checked={regionForm.isActive} onChange={(e) => setRegionForm({ ...regionForm, isActive: e.target.checked })} /> نشطة
            </label>
          </div>
        </Modal>
      )}

      {frForm && (
        <Modal title={frForm.id ? `تعديل شركة الامتياز ${frForm.code}` : 'شركة امتياز جديدة'} onClose={() => setFrForm(null)}
          footer={<>
            <ErrorBox error={error} />
            <button className="btn" onClick={() => setFrForm(null)}>إلغاء</button>
            <button className="btn primary" onClick={saveFranchisee}>حفظ</button>
          </>}>
          <div className="fields">
            <label>الكود {frForm.id ? '(ثابت)' : '*'}<input dir="ltr" value={frForm.code} disabled={!!frForm.id} placeholder="FR-001" maxLength={20}
              onChange={(e) => setFrForm({ ...frForm, code: e.target.value.toUpperCase() })} /></label>
            <div className="row-2">
              <label>الاسم القانوني * (كما في السجل)<input value={frForm.name} onChange={(e) => setFrForm({ ...frForm, name: e.target.value })} /></label>
              <label>بالإنجليزية<input dir="ltr" value={frForm.nameEn} onChange={(e) => setFrForm({ ...frForm, nameEn: e.target.value })} /></label>
            </div>
            <div className="row-2">
              <label>الرقم الضريبي (15 رقمًا)<input dir="ltr" inputMode="numeric" maxLength={15} value={frForm.vatNumber}
                onChange={(e) => setFrForm({ ...frForm, vatNumber: e.target.value.replace(/\D/g, '') })} /></label>
              <label>السجل التجاري<input dir="ltr" value={frForm.crNumber} onChange={(e) => setFrForm({ ...frForm, crNumber: e.target.value })} /></label>
            </div>
            <div className="muted small">العنوان الوطني (مطلوب لإصدار فواتير التوريد الضريبية المعتمدة من هيئة الزكاة)</div>
            <div className="row-2">
              <label>الشارع<input value={frForm.street} onChange={(e) => setFrForm({ ...frForm, street: e.target.value })} /></label>
              <label>الحي<input value={frForm.district} onChange={(e) => setFrForm({ ...frForm, district: e.target.value })} /></label>
            </div>
            <div className="row-2">
              <label>المدينة<input value={frForm.city} onChange={(e) => setFrForm({ ...frForm, city: e.target.value })} /></label>
              <label>رقم المبنى (4 أرقام)<input dir="ltr" inputMode="numeric" maxLength={4} value={frForm.buildingNumber}
                onChange={(e) => setFrForm({ ...frForm, buildingNumber: e.target.value.replace(/\D/g, '') })} /></label>
            </div>
            <div className="row-2">
              <label>الرمز البريدي (5 أرقام)<input dir="ltr" inputMode="numeric" maxLength={5} value={frForm.postalCode}
                onChange={(e) => setFrForm({ ...frForm, postalCode: e.target.value.replace(/\D/g, '') })} /></label>
              <span />
            </div>
            <div className="row-2">
              <label>المسؤول<input value={frForm.contactName} onChange={(e) => setFrForm({ ...frForm, contactName: e.target.value })} /></label>
              <label>الجوال<input dir="ltr" value={frForm.phone} onChange={(e) => setFrForm({ ...frForm, phone: e.target.value })} /></label>
            </div>
            <label>البريد الإلكتروني<input dir="ltr" type="email" value={frForm.email} onChange={(e) => setFrForm({ ...frForm, email: e.target.value })} /></label>

            <h3>المستحقات على الفروع</h3>
            <div className="row-2">
              <label>نسبة على صافي المبيعات (%)<input dir="ltr" inputMode="decimal" value={frForm.royalty} placeholder="0" onChange={(e) => setFrForm({ ...frForm, royalty: e.target.value.replace(/[^\d.]/g, '') })} /></label>
              <label>الفترة
                <select value={frForm.feePeriod} onChange={(e) => setFrForm({ ...frForm, feePeriod: e.target.value as FranchiseeForm['feePeriod'] })}>
                  <option value="MONTHLY">شهرية</option>
                  <option value="QUARTERLY">ربع سنوية</option>
                </select>
              </label>
            </div>
            <div className="row-2">
              <label>نسبة الدعاية والإعلان (%)<input dir="ltr" inputMode="decimal" value={frForm.marketing} placeholder="0" onChange={(e) => setFrForm({ ...frForm, marketing: e.target.value.replace(/[^\d.]/g, '') })} /></label>
              <label>حد المبيعات للدعاية (ر.س)<input dir="ltr" inputMode="decimal" value={frForm.threshold} placeholder="بلا حد" onChange={(e) => setFrForm({ ...frForm, threshold: e.target.value.replace(/[^\d.]/g, '') })} /></label>
            </div>
            <p className="muted small" style={{ margin: 0 }}>نسبة الدعاية تُحسب على كامل مبيعات الفترة إذا بلغت الحد، ولا تُحسب إن لم تبلغه.</p>
            <label>ملاحظات<textarea rows={2} value={frForm.notes} onChange={(e) => setFrForm({ ...frForm, notes: e.target.value })} /></label>
            <label className="inline check">
              <input type="checkbox" checked={frForm.isActive} onChange={(e) => setFrForm({ ...frForm, isActive: e.target.checked })} /> نشطة
            </label>
          </div>
        </Modal>
      )}

      {deviceBranch && (
        <Modal title={`أجهزة وطاولات ${deviceBranch.name}`} onClose={() => setDevicesOf(null)}
          footer={<><ErrorBox error={error} /><button className="btn" onClick={() => setDevicesOf(null)}>إغلاق</button></>}>
          <h3 style={{ marginTop: 0 }}>الأجهزة</h3>
          <ul className="list">
            {deviceBranch.devices.map((d) => (
              <li key={d.id} className={d.active ? '' : 'dim'}>
                <div>
                  <strong>{d.name}</strong> <span className="muted small">{d.type === 'KDS' ? 'شاشة مطبخ' : 'كاشير'}</span>
                  <div className="muted small">{d.active ? fmtSeen(d.lastSeenAt) : d.unlinkedAt ? 'فُك ارتباطه' : 'موقوف'}{d.active && d.appVersion && <span dir="ltr"> · {d.appVersion}</span>}</div>
                  {d.active && d.unlinkRequested && <DeviceUnlink deviceId={d.id} name={d.name} onDone={load} />}
                </div>
                <div className="row-actions">
                  <button className="btn ghost small" onClick={() => resetToken(d.id, d.name)}>{d.active ? 'رمز جديد' : 'تفعيل'}</button>
                  {d.active && d.type === 'CASHIER' && !d.unlinkRequested && (
                    <button className="btn ghost small" title="لنقل الجهاز لفرع آخر أو تسليمه: يتأكد أنه هذا الجهاز وأن كل عملياته وصلت"
                      onClick={() => confirm(`فك ارتباط "${d.name}"؟\n\nيتوقف الجهاز عن فتح ورديات جديدة. بعد إغلاق الوردية ورفع العمليات يظهر على شاشته رمز تكتبه هنا للتأكيد.`)
                        && run(() => post(`/admin/devices/${d.id}/unlink`, {}))}>فك الارتباط</button>
                  )}
                  {d.active && (
                    <button className="btn ghost small" onClick={() =>
                      confirm(`إيقاف "${d.name}"؟`) && run(() => del(`/admin/devices/${d.id}`))}>إيقاف</button>
                  )}
                </div>
              </li>
            ))}
            {!deviceBranch.devices.length && <li className="muted">لا أجهزة بعد</li>}
          </ul>
          <button className="btn small" onClick={() => addDevice(deviceBranch)}>+ جهاز كاشير</button>

          <h3>الطاولات ({deviceBranch.tables.length})</h3>
          <div className="chips">
            {deviceBranch.tables.map((tb) => (
              <span key={tb.id} className="chip">
                {tb.name}
                <button className="chip-x" aria-label="حذف" onClick={() =>
                  confirm(`حذف الطاولة ${tb.name}؟`) && run(() => del(`/admin/tables/${tb.id}`))}>✕</button>
              </span>
            ))}
            <button className="btn small" onClick={() => addTable(deviceBranch)}>+ طاولة</button>
          </div>
        </Modal>
      )}

      {transferOf && list.find((b) => b.id === transferOf) && (
        <OwnershipModal branch={list.find((b) => b.id === transferOf)!} franchisees={franchisees} onClose={() => setTransferOf(null)} onDone={load} />
      )}

      {token && (
        <Modal title={`بيانات ربط الجهاز: ${token.name}`} onClose={() => setToken(null)}
          footer={<button className="btn primary" onClick={() => setToken(null)}>تم الحفظ</button>}>
          <p>أدخل هذه البيانات في شاشة إعداد تطبيق الكاشير. <strong>الرمز يظهر مرة واحدة فقط.</strong></p>
          <div className="secret">
            <div><span className="muted small">عنوان الخادم</span><code>{API_ORIGIN}/api/v1</code></div>
            <div><span className="muted small">DEVICE_ID</span><code>{token.deviceId}</code></div>
            <div><span className="muted small">DEVICE_TOKEN</span><code>{token.token}</code></div>
          </div>
          <p className="muted small">على جهاز آخر في الشبكة استبدل localhost بعنوان IP لهذا الجهاز.</p>
        </Modal>
      )}
    </Shell>
  );
}
