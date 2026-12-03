'use client';

import { useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../../components/Shell';
import { useFrame } from '../../../components/AppFrame';
import { api, Franchisee, post, put } from '../../../lib/api';
import { docBadge, Driver, FleetAlert, Vehicle, VEHICLE_KINDS } from '../../../lib/fleet';

type Tab = 'vehicles' | 'drivers' | 'alerts';

/**
 * الأسطول: مركبات وسائقو المنشأة وشركات الامتياز ووثائقهم. مستخدم الامتياز يرى أسطوله ويديره،
 * والإدارة المركزية ترى الكل وتسجّل لأي مالك. الوثيقة المنتهية تمنع خروج الرحلة.
 */
export default function FleetPage() {
  const { session } = useFrame();
  // قبل تحميل الجلسة لا يُفترض أنه مركزي (حتى لا يُطلب ما لا يملكه مستخدم الامتياز)
  const central = !!session && (!session.user.scope || session.user.scope.type === 'ALL');
  const [tab, setTab] = useState<Tab>('vehicles');
  const [alerts, setAlerts] = useState<FleetAlert[]>([]);
  const [franchisees, setFranchisees] = useState<Franchisee[]>([]);
  const loadAlerts = useCallback(() => { api<FleetAlert[]>('/admin/supply/fleet/alerts').then(setAlerts).catch(() => {}); }, []);
  useEffect(() => { loadAlerts(); }, [loadAlerts]);
  useEffect(() => { if (central) api<Franchisee[]>('/admin/franchisees').then(setFranchisees).catch(() => {}); }, [central]);
  const expired = alerts.filter((a) => a.level === 'expired').length;

  return (
    <Shell title="الأسطول">
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'vehicles'} className={`tab ${tab === 'vehicles' ? 'on' : ''}`} onClick={() => setTab('vehicles')}>المركبات</button>
        <button role="tab" aria-selected={tab === 'drivers'} className={`tab ${tab === 'drivers' ? 'on' : ''}`} onClick={() => setTab('drivers')}>السائقون</button>
        <button role="tab" aria-selected={tab === 'alerts'} className={`tab ${tab === 'alerts' ? 'on' : ''}`} onClick={() => setTab('alerts')}>
          التنبيهات{alerts.length ? ` (${alerts.length})` : ''}
        </button>
      </div>
      {expired > 0 && tab !== 'alerts' && (
        <p className="error-box" role="alert">{expired} وثيقة منتهية تمنع الخروج بالسيارة أو السائق؛ راجع «التنبيهات».</p>
      )}
      {tab === 'vehicles' && <VehiclesTab central={central} franchisees={franchisees} onSaved={loadAlerts} />}
      {tab === 'drivers' && <DriversTab central={central} franchisees={franchisees} onSaved={loadAlerts} />}
      {tab === 'alerts' && <AlertsTab alerts={alerts} />}
    </Shell>
  );
}

/** المالك: للإدارة المركزية فقط (مستخدم الامتياز يُسجَّل لأسطوله تلقائيًا) */
function OwnerField({ central, franchisees, value, onChange }: { central: boolean; franchisees: Franchisee[]; value: string; onChange: (v: string) => void }) {
  if (!central || !franchisees.length) return null;
  return (
    <label>المالك
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">المنشأة</option>
        {franchisees.map((f) => <option key={f.id} value={f.id}>امتياز: {f.name}</option>)}
      </select>
    </label>
  );
}

function Doc({ date }: { date: string | null }) {
  const b = docBadge(date);
  return b ? <span className={`badge ${b.cls}`}>{b.text}</span> : <span className="muted">—</span>;
}

interface VForm {
  id?: string; name: string; plate: string; kind: string; refrigerated: boolean; capacityKg: string;
  registrationExpiry: string; insuranceExpiry: string; inspectionExpiry: string; nextServiceDate: string; nextServiceKm: string; odometerKm: string;
  notes: string; isActive: boolean; franchiseeId: string;
}
const vEmpty: VForm = {
  name: '', plate: '', kind: 'VAN', refrigerated: false, capacityKg: '', registrationExpiry: '', insuranceExpiry: '', inspectionExpiry: '',
  nextServiceDate: '', nextServiceKm: '', odometerKm: '', notes: '', isActive: true, franchiseeId: '',
};
const d10 = (s: string | null) => s?.slice(0, 10) ?? '';
const int = (s: string) => (s.trim() === '' ? null : Number(s.replace(/\D/g, '')));

function VehiclesTab({ central, franchisees, onSaved }: { central: boolean; franchisees: Franchisee[]; onSaved: () => void }) {
  const [rows, setRows] = useState<Vehicle[]>([]);
  const [edit, setEdit] = useState<VForm | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<Vehicle[]>('/admin/supply/vehicles').then(setRows).catch((e) => setError((e as Error).message)), []);
  useEffect(() => { load(); }, [load]);

  const open = (v?: Vehicle) => {
    setError(null);
    setEdit(v ? {
      id: v.id, name: v.name, plate: v.plate ?? '', kind: v.kind, refrigerated: v.refrigerated, capacityKg: v.capacityKg?.toString() ?? '',
      registrationExpiry: d10(v.registrationExpiry), insuranceExpiry: d10(v.insuranceExpiry), inspectionExpiry: d10(v.inspectionExpiry),
      nextServiceDate: d10(v.nextServiceDate), nextServiceKm: v.nextServiceKm?.toString() ?? '', odometerKm: v.odometerKm?.toString() ?? '',
      notes: v.notes ?? '', isActive: v.isActive, franchiseeId: v.franchiseeId ?? '',
    } : { ...vEmpty });
  };

  async function save() {
    if (!edit) return;
    setError(null);
    try {
      const body = {
        name: edit.name, plate: edit.plate || undefined, kind: edit.kind, refrigerated: edit.refrigerated, capacityKg: int(edit.capacityKg),
        registrationExpiry: edit.registrationExpiry || null, insuranceExpiry: edit.insuranceExpiry || null, inspectionExpiry: edit.inspectionExpiry || null,
        nextServiceDate: edit.nextServiceDate || null, nextServiceKm: int(edit.nextServiceKm), odometerKm: int(edit.odometerKm),
        notes: edit.notes || undefined, isActive: edit.isActive, ...(central ? { franchiseeId: edit.franchiseeId || null } : {}),
      };
      if (edit.id) await put(`/admin/supply/vehicles/${edit.id}`, body);
      else await post('/admin/supply/vehicles', body);
      setEdit(null);
      load();
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const showOwner = central && rows.some((r) => r.franchiseeId);

  return (
    <div className="card">
      <div className="row-inline" style={{ justifyContent: 'space-between' }}>
        <p className="muted small" style={{ margin: 0 }}>السيارة المسجّلة تُختار في الرحلة. الاستمارة والتأمين والفحص المنتهية تمنع خروجها.</p>
        <button className="btn primary" onClick={() => open()}>+ سيارة</button>
      </div>
      <ErrorBox error={edit ? null : error} />
      <table>
        <thead><tr>
          <th>السيارة</th>{showOwner && <th>المالك</th>}<th>النوع والسعة</th><th>الاستمارة</th><th>التأمين</th><th>الفحص</th><th>العدّاد</th><th>الحالة</th><th></th>
        </tr></thead>
        <tbody>
          {rows.map((v) => (
            <tr key={v.id} className={v.isActive ? '' : 'dim'}>
              <td><strong>{v.name}</strong>{v.plate && <div className="mono small">{v.plate}</div>}</td>
              {showOwner && <td className="small">{v.ownerName ?? 'المنشأة'}</td>}
              <td className="small">{VEHICLE_KINDS[v.kind] ?? v.kind}{v.refrigerated ? ' · مبرّدة' : ''}{v.capacityKg ? ` · ${v.capacityKg.toLocaleString('en-US')} كجم` : ''}</td>
              <td><Doc date={v.registrationExpiry} /></td>
              <td><Doc date={v.insuranceExpiry} /></td>
              <td><Doc date={v.inspectionExpiry} /></td>
              <td className="small mono">{v.odometerKm != null ? `${v.odometerKm.toLocaleString('en-US')} كم` : '—'}</td>
              <td>{v.isActive ? <span className="badge b-ok">فعّالة</span> : <span className="badge">موقوفة</span>}</td>
              <td><button className="btn small" aria-label={`تعديل ${v.name}`} onClick={() => open(v)}>تعديل</button></td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={9} className="muted">لا سيارات بعد</td></tr>}
        </tbody>
      </table>
      {edit && (
        <Modal title={edit.id ? 'تعديل سيارة' : 'سيارة جديدة'} onClose={() => setEdit(null)} footer={<>
          <button className="btn" onClick={() => setEdit(null)}>إلغاء</button>
          <button className="btn primary" onClick={save}>حفظ</button>
        </>}>
          <div className="fields">
            <div className="row-2">
              <label>الاسم *<input value={edit.name} placeholder="سيارة التوزيع 1" onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
              <label>اللوحة<input value={edit.plate} onChange={(e) => setEdit({ ...edit, plate: e.target.value })} /></label>
            </div>
            <div className="row-2">
              <label>النوع
                <select value={edit.kind} onChange={(e) => setEdit({ ...edit, kind: e.target.value })}>
                  {Object.entries(VEHICLE_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <label>الحمولة القصوى (كجم)<input dir="ltr" inputMode="numeric" value={edit.capacityKg} onChange={(e) => setEdit({ ...edit, capacityKg: e.target.value })} /></label>
            </div>
            <label className="check"><input type="checkbox" checked={edit.refrigerated} onChange={(e) => setEdit({ ...edit, refrigerated: e.target.checked })} /> مبرّدة</label>
            <div className="row-2">
              <label>انتهاء الاستمارة<input type="date" value={edit.registrationExpiry} onChange={(e) => setEdit({ ...edit, registrationExpiry: e.target.value })} /></label>
              <label>انتهاء التأمين<input type="date" value={edit.insuranceExpiry} onChange={(e) => setEdit({ ...edit, insuranceExpiry: e.target.value })} /></label>
            </div>
            <div className="row-2">
              <label>انتهاء الفحص الدوري<input type="date" value={edit.inspectionExpiry} onChange={(e) => setEdit({ ...edit, inspectionExpiry: e.target.value })} /></label>
              <label>موعد الصيانة القادم<input type="date" value={edit.nextServiceDate} onChange={(e) => setEdit({ ...edit, nextServiceDate: e.target.value })} /></label>
            </div>
            <div className="row-2">
              <label>العدّاد الحالي (كم)<input dir="ltr" inputMode="numeric" value={edit.odometerKm} onChange={(e) => setEdit({ ...edit, odometerKm: e.target.value })} /></label>
              <label>الصيانة القادمة عند (كم)<input dir="ltr" inputMode="numeric" value={edit.nextServiceKm} onChange={(e) => setEdit({ ...edit, nextServiceKm: e.target.value })} /></label>
            </div>
            <OwnerField central={central} franchisees={franchisees} value={edit.franchiseeId} onChange={(franchiseeId) => setEdit({ ...edit, franchiseeId })} />
            <label>ملاحظات<input value={edit.notes} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></label>
            <label className="check"><input type="checkbox" checked={edit.isActive} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} /> فعّالة</label>
            <ErrorBox error={error} />
          </div>
        </Modal>
      )}
    </div>
  );
}

interface DForm { id?: string; name: string; phone: string; licenseNumber: string; licenseExpiry: string; notes: string; isActive: boolean; franchiseeId: string }

function DriversTab({ central, franchisees, onSaved }: { central: boolean; franchisees: Franchisee[]; onSaved: () => void }) {
  const [rows, setRows] = useState<Driver[]>([]);
  const [edit, setEdit] = useState<DForm | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<Driver[]>('/admin/supply/drivers').then(setRows).catch((e) => setError((e as Error).message)), []);
  useEffect(() => { load(); }, [load]);

  const open = (d?: Driver) => {
    setError(null);
    setEdit(d ? {
      id: d.id, name: d.name, phone: d.phone ?? '', licenseNumber: d.licenseNumber ?? '', licenseExpiry: d10(d.licenseExpiry),
      notes: d.notes ?? '', isActive: d.isActive, franchiseeId: d.franchiseeId ?? '',
    } : { name: '', phone: '', licenseNumber: '', licenseExpiry: '', notes: '', isActive: true, franchiseeId: '' });
  };
  async function save() {
    if (!edit) return;
    setError(null);
    try {
      const body = {
        name: edit.name, phone: edit.phone || undefined, licenseNumber: edit.licenseNumber || undefined, licenseExpiry: edit.licenseExpiry || null,
        notes: edit.notes || undefined, isActive: edit.isActive, ...(central ? { franchiseeId: edit.franchiseeId || null } : {}),
      };
      if (edit.id) await put(`/admin/supply/drivers/${edit.id}`, body);
      else await post('/admin/supply/drivers', body);
      setEdit(null);
      load();
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const showOwner = central && rows.some((r) => r.franchiseeId);

  return (
    <div className="card">
      <div className="row-inline" style={{ justifyContent: 'space-between' }}>
        <p className="muted small" style={{ margin: 0 }}>السائق المسجّل يُختار في الرحلة ويُرسل له رابطها. الرخصة المنتهية تمنع الخروج.</p>
        <button className="btn primary" onClick={() => open()}>+ سائق</button>
      </div>
      <ErrorBox error={edit ? null : error} />
      <table>
        <thead><tr><th>السائق</th>{showOwner && <th>المالك</th>}<th>الجوال</th><th>رقم الرخصة</th><th>انتهاء الرخصة</th><th>الحالة</th><th></th></tr></thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.id} className={d.isActive ? '' : 'dim'}>
              <td><strong>{d.name}</strong></td>
              {showOwner && <td className="small">{d.ownerName ?? 'المنشأة'}</td>}
              <td className="mono small" dir="ltr">{d.phone ?? '—'}</td>
              <td className="mono small">{d.licenseNumber ?? '—'}</td>
              <td><Doc date={d.licenseExpiry} /></td>
              <td>{d.isActive ? <span className="badge b-ok">فعّال</span> : <span className="badge">موقوف</span>}</td>
              <td><button className="btn small" aria-label={`تعديل ${d.name}`} onClick={() => open(d)}>تعديل</button></td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={7} className="muted">لا سائقين بعد</td></tr>}
        </tbody>
      </table>
      {edit && (
        <Modal title={edit.id ? 'تعديل سائق' : 'سائق جديد'} onClose={() => setEdit(null)} footer={<>
          <button className="btn" onClick={() => setEdit(null)}>إلغاء</button>
          <button className="btn primary" onClick={save}>حفظ</button>
        </>}>
          <div className="fields">
            <div className="row-2">
              <label>الاسم *<input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
              <label>الجوال<input dir="ltr" inputMode="tel" value={edit.phone} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} /></label>
            </div>
            <div className="row-2">
              <label>رقم الرخصة<input dir="ltr" value={edit.licenseNumber} onChange={(e) => setEdit({ ...edit, licenseNumber: e.target.value })} /></label>
              <label>انتهاء الرخصة<input type="date" value={edit.licenseExpiry} onChange={(e) => setEdit({ ...edit, licenseExpiry: e.target.value })} /></label>
            </div>
            <OwnerField central={central} franchisees={franchisees} value={edit.franchiseeId} onChange={(franchiseeId) => setEdit({ ...edit, franchiseeId })} />
            <label>ملاحظات<input value={edit.notes} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></label>
            <label className="check"><input type="checkbox" checked={edit.isActive} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} /> فعّال</label>
            <ErrorBox error={error} />
          </div>
        </Modal>
      )}
    </div>
  );
}

function AlertsTab({ alerts }: { alerts: FleetAlert[] }) {
  return (
    <div className="card">
      <p className="muted small">الوثائق المنتهية أو التي تنتهي خلال 30 يومًا، والصيانة المستحقة بالتاريخ أو العدّاد. المنتهي من الاستمارة والتأمين والفحص والرخصة يمنع الخروج.</p>
      <table>
        <thead><tr><th>الحالة</th><th>السيارة / السائق</th><th>المالك</th><th>الوثيقة</th><th>التاريخ</th></tr></thead>
        <tbody>
          {alerts.map((a, i) => (
            <tr key={`${a.id}-${i}`}>
              <td>
                <span className={`badge ${a.level === 'expired' ? 'b-err' : 'b-warn'}`}>
                  {a.level === 'expired' ? 'منتهية' : a.daysLeft != null ? `خلال ${a.daysLeft} يوم` : 'قريبة'}
                </span>
                {a.blocking && a.level === 'expired' && <div className="neg small">تمنع الخروج</div>}
              </td>
              <td>{a.kind === 'vehicle' ? 'سيارة' : 'سائق'}: <strong>{a.name}</strong></td>
              <td className="small">{a.owner}</td>
              <td>{a.what}</td>
              <td className="mono small">{a.date ?? '—'}</td>
            </tr>
          ))}
          {!alerts.length && <tr><td colSpan={5} className="muted">لا تنبيهات: كل الوثائق سارية</td></tr>}
        </tbody>
      </table>
    </div>
  );
}
