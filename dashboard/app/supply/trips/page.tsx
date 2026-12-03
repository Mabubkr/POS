'use client';
import { BranchPicker } from '../../../components/SearchSelect';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import Shell, { ErrorBox, Modal } from '../../../components/Shell';
import { useFrame } from '../../../components/AppFrame';
import { api, Branch, canAny, post, put, sar } from '../../../lib/api';
import { today } from '../../../lib/inventory';
import { packLabel, STATUS } from '../../../lib/supply';
import { blockedReason, Driver, fromHalalas, toHalalas, Vehicle } from '../../../lib/fleet';

type Kind = 'DELIVERY' | 'PICKUP';
interface Candidate { id: string; number: string; status: string; urgent: boolean; branchId: string; branchName: string; city: string | null; sourceId?: string; sourceName?: string; lines: number }
interface Line { itemId: string; name: string; baseUnit: string; storageUnit: string | null; storageFactor: string; qty: string; receivedQty?: string | null; shortReason?: string | null }
interface Stop {
  id: string; seq: number; branchId: string; branchName: string; city: string | null; requestId: string; requestNumber: string; requestStatus: string | null;
  status: 'PENDING' | 'DELIVERED' | 'FAILED'; deliveredAt: string | null; receivedBy: string | null; note: string | null; failReason: string | null;
  returnedAt: string | null; lines: Line[];
}
interface Trip {
  id: string; number: string; date: string; kind: Kind; status: TripStatus; sourceId: string; sourceName: string; franchiseeId: string | null; ownerName: string | null;
  vehicleId: string | null; vehicleName: string | null; plate: string | null; capacityKg: number | null; refrigerated: boolean;
  driverId: string | null; driverName: string | null; driverPhone: string | null; plannedAt: string | null; notes: string | null;
  departedAt: string | null; completedAt: string | null; closeReason: string | null; driverToken: string;
  loadKg: number | null; noWeight: string[];
  startOdometer: number | null; endOdometer: number | null; fuelCost: number; otherCost: number; costNote: string | null;
  canManage: boolean; canReturn: boolean;
  stops: Stop[]; load: Line[];
}
interface TripRow {
  id: string; number: string; date: string; kind: Kind; status: TripStatus; sourceName: string; vehicleName: string | null; driverName: string | null;
  stops: number; delivered: number; failed: number;
}
type TripStatus = 'PLANNED' | 'DEPARTED' | 'COMPLETED' | 'CANCELLED';

const TRIP_STATUS: Record<TripStatus, { label: string; cls: string }> = {
  PLANNED: { label: 'مخطَّطة', cls: 'b-info' },
  DEPARTED: { label: 'خرجت', cls: 'b-warn' },
  COMPLETED: { label: 'انتهت', cls: 'b-ok' },
  CANCELLED: { label: 'ملغاة', cls: '' },
};
const KIND: Record<Kind, string> = { DELIVERY: 'توصيل من المستودع', PICKUP: 'استلام بسيارتنا' };
const STOP_STATUS = { PENDING: { label: 'لم تُسلَّم', cls: '' }, DELIVERED: { label: 'سُلّمت', cls: 'b-ok' }, FAILED: { label: 'تعذّرت', cls: 'b-err' } };
const time = (d: string | null) => (d ? new Date(d).toLocaleTimeString('ar-SA-u-nu-latn', { hour: '2-digit', minute: '2-digit' }) : '');
const hhmm = (d: string | null) => (d ? new Date(d).toTimeString().slice(0, 5) : '');

/**
 * رحلات التوزيع: المستودع يجمع طلبات الفروع المعتمدة في رحلة يومية لسيارته (توصيل)، أو الفرع/الامتياز يجمع طلباته
 * ليستلمها بسيارته من المستودع (استلام). السائق يثبت التسليم من رابطه، واستلام الفرع يثبته كذلك.
 */
export default function TripsPage() {
  const { session } = useFrame();
  const canDeliver = canAny(session, ['supply.issue']);
  const canPickup = canAny(session, ['fleet.manage']);
  const myOwner = session?.user.scope?.type === 'FRANCHISEE' ? session.user.scope.franchiseeId : null;
  const [date, setDate] = useState(today());
  const [rows, setRows] = useState<TripRow[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [drivers, setDrivers] = useState<Driver[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [plan, setPlan] = useState<Trip | Kind | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setRows(await api<TripRow[]>(`/admin/supply/trips?from=${date}&to=${date}`));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [date]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    api<Branch[]>('/admin/branches').then(setBranches).catch((e) => setError((e as Error).message));
    api<Vehicle[]>('/admin/supply/vehicles').then(setVehicles).catch(() => {});
    api<Driver[]>('/admin/supply/drivers').then(setDrivers).catch(() => {});
  }, []);

  // مصادر التوصيل: المستودعات والمصانع، والفروع التي يورّد منها غيرها
  const sources = useMemo(() => {
    const feeding = new Set(branches.map((b) => b.supplySourceId).filter(Boolean));
    return branches.filter((b) => b.status !== 'CLOSED' && ((b.locationType ?? 'STORE') !== 'STORE' || feeding.has(b.id)));
  }, [branches]);

  return (
    <Shell title="رحلات التوزيع" exportInfo={`رحلات ${date}`}
      actions={<>
        {canPickup && <button className={`btn ${canDeliver ? '' : 'primary'}`} onClick={() => setPlan('PICKUP')}>+ رحلة استلام</button>}
        {canDeliver && <button className="btn primary" disabled={!sources.length} onClick={() => setPlan('DELIVERY')}>+ رحلة</button>}
      </>}>
      <div className="row-inline">
        <label>اليوم<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
      </div>
      <ErrorBox error={error} />
      {!vehicles.length && <p className="muted small">لم تُسجَّل سيارات بعد: أضفها من <Link href="/supply/fleet">الأسطول</Link> (اختياري).</p>}
      <div className="card">
        <table>
          <thead><tr><th>الرحلة</th><th>النوع</th><th>من</th><th>السيارة / السائق</th><th>المحطات</th><th>الحالة</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="clickable" onClick={() => setOpenId(r.id)}>
                <td className="mono">{r.number}</td>
                <td className="small">{KIND[r.kind] ?? r.kind}</td>
                <td>{r.sourceName}</td>
                <td className="small">{r.vehicleName ?? '—'}{r.driverName && <div className="muted">{r.driverName}</div>}</td>
                <td className="small">{r.delivered} من {r.stops} سُلّمت{r.failed ? <div className="neg">{r.failed} تعذّرت</div> : null}</td>
                <td><span className={`badge ${TRIP_STATUS[r.status].cls}`}>{TRIP_STATUS[r.status].label}</span></td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={6} className="muted">لا رحلات في هذا اليوم</td></tr>}
          </tbody>
        </table>
      </div>
      {openId && <TripView id={openId} onClose={() => { setOpenId(null); load(); }} onEdit={(t) => { setOpenId(null); setPlan(t); }} />}
      {plan && (() => {
        const trip = typeof plan === 'string' ? null : plan;
        const kind: Kind = trip?.kind ?? (plan as Kind);
        const owner = trip ? trip.franchiseeId : kind === 'PICKUP' ? myOwner : null;
        return (
          <Planner trip={trip} kind={kind} date={date} sources={sources}
            vehicles={vehicles.filter((v) => v.isActive && v.franchiseeId === owner)} drivers={drivers.filter((d) => d.isActive && d.franchiseeId === owner)}
            onClose={() => setPlan(null)} onDone={(id) => { setPlan(null); load(); setOpenId(id); }} />
        );
      })()}
    </Shell>
  );
}

/** تخطيط الرحلة: المستودع، السيارة والسائق والموعد، واختيار الطلبات الجاهزة وترتيبها */
function Planner({ trip, kind, date, sources, vehicles, drivers, onClose, onDone }: {
  trip: Trip | null; kind: Kind; date: string; sources: Branch[]; vehicles: Vehicle[]; drivers: Driver[]; onClose: () => void; onDone: (id: string) => void;
}) {
  const pickup = kind === 'PICKUP';
  const [f, setF] = useState({
    date: trip?.date.slice(0, 10) ?? date, sourceId: trip?.sourceId ?? (pickup ? '' : sources[0]?.id ?? ''), vehicleId: trip?.vehicleId ?? vehicles[0]?.id ?? '',
    driverId: trip?.driverId ?? '', driverName: trip?.driverId ? '' : trip?.driverName ?? '', driverPhone: trip?.driverId ? '' : trip?.driverPhone ?? '',
    time: hhmm(trip?.plannedAt ?? null), notes: trip?.notes ?? '',
  });
  const [cands, setCands] = useState<Candidate[]>([]);
  // المحطات المختارة بترتيبها (الموجودة في الرحلة أولًا)
  const [picked, setPicked] = useState<Candidate[]>(() => (trip?.stops ?? []).map((s) => ({
    id: s.requestId, number: s.requestNumber, status: s.requestStatus ?? '', urgent: false, branchId: s.branchId, branchName: s.branchName, city: s.city, lines: s.lines.length,
  })));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // الاستلام: الطلبات الجاهزة لفروعنا من كل المستودعات، والمستودع يُختار منها
  useEffect(() => {
    if (!pickup && !f.sourceId) return;
    const q = pickup ? `/admin/supply/trips/candidates?kind=PICKUP${trip ? `&trip=${trip.id}` : ''}` : `/admin/supply/trips/candidates/${f.sourceId}${trip ? `?trip=${trip.id}` : ''}`;
    api<Candidate[]>(q)
      .then((c) => {
        setCands(c);
        if (pickup && !f.sourceId && c[0]?.sourceId) setF((x) => ({ ...x, sourceId: c[0].sourceId! }));
        // رحلة جديدة: كل الطلبات الجاهزة مختارة، العاجل أولًا
        if (!trip && !pickup) setPicked(c);
      })
      .catch((e) => setError((e as Error).message));
  }, [pickup, pickup ? '' : f.sourceId, trip]); // eslint-disable-line react-hooks/exhaustive-deps
  const pickupSources = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of cands) if (c.sourceId) m.set(c.sourceId, c.sourceName ?? '');
    if (trip) m.set(trip.sourceId, trip.sourceName);
    return [...m];
  }, [cands, trip]);
  useEffect(() => {
    if (pickup && !trip) setPicked(cands.filter((c) => c.sourceId === f.sourceId));
  }, [pickup, trip, cands, f.sourceId]);

  const on = new Set(picked.map((p) => p.id));
  const toggle = (c: Candidate) => setPicked(on.has(c.id) ? picked.filter((p) => p.id !== c.id) : [...picked, c]);
  const shift = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= picked.length) return;
    const next = [...picked];
    [next[i], next[j]] = [next[j], next[i]];
    setPicked(next);
  };
  const others = cands.filter((c) => !on.has(c.id) && (!pickup || c.sourceId === f.sourceId));
  const vehicle = vehicles.find((v) => v.id === f.vehicleId);
  const driver = drivers.find((d) => d.id === f.driverId);
  const blocked = blockedReason(vehicle, driver, f.date);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const body = {
        kind, date: f.date, sourceId: f.sourceId, vehicleId: f.vehicleId || null, driverId: f.driverId || null,
        driverName: f.driverId ? undefined : f.driverName || undefined, driverPhone: f.driverPhone || undefined,
        plannedAt: f.time ? new Date(`${f.date}T${f.time}:00`).toISOString() : null, notes: f.notes || undefined,
        requestIds: picked.map((p) => p.id),
      };
      const t = trip ? await put<Trip>(`/admin/supply/trips/${trip.id}`, body) : await post<Trip>('/admin/supply/trips', body);
      onDone(t.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={trip ? `تعديل الرحلة ${trip.number}` : pickup ? 'رحلة استلام جديدة' : 'رحلة جديدة'} size="wide" onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>إلغاء</button>
      <button className="btn primary" disabled={busy || !picked.length || !f.sourceId} onClick={save}>حفظ الرحلة</button>
    </>}>
      <div className="fields">
        {pickup && <p className="muted small">رحلة بسيارتكم: تستلم طلبات فروعكم الجاهزة من مستودع المنشأة وتوزعها. تخرج بعد أن يصرف المستودع كل طلباتها.</p>}
        <div className="row-2">
          {pickup ? (
            <label>من (مستودع المنشأة)
              <select value={f.sourceId} disabled={!!trip} onChange={(e) => { setF({ ...f, sourceId: e.target.value }); setPicked([]); }}>
                {!pickupSources.length && <option value="">لا طلبات جاهزة للاستلام</option>}
                {pickupSources.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            </label>
          ) : (
            <label>من (المستودع)
              <BranchPicker branches={sources} value={f.sourceId} disabled={!!trip} onChange={(v) => { setF({ ...f, sourceId: v }); setPicked([]); }} />
            </label>
          )}
          <label>اليوم<input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
        </div>
        <div className="row-2">
          <label>السيارة
            <select value={f.vehicleId} onChange={(e) => setF({ ...f, vehicleId: e.target.value })}>
              <option value="">— بلا سيارة مسجّلة —</option>
              {vehicles.map((v) => <option key={v.id} value={v.id}>{v.name}{v.plate ? ` (${v.plate})` : ''}{v.capacityKg ? ` · ${v.capacityKg} كجم` : ''}</option>)}
            </select>
          </label>
          <label>موعد الخروج<input type="time" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></label>
        </div>
        <div className="row-2">
          <label>السائق
            <select value={f.driverId} onChange={(e) => setF({ ...f, driverId: e.target.value })}>
              <option value="">— غير مسجّل (اكتب الاسم) —</option>
              {drivers.map((d) => <option key={d.id} value={d.id}>{d.name}{d.phone ? ` · ${d.phone}` : ''}</option>)}
            </select>
          </label>
          {!f.driverId
            ? <label>اسم السائق<input value={f.driverName} onChange={(e) => setF({ ...f, driverName: e.target.value })} /></label>
            : <label>ملاحظات<input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>}
        </div>
        {!f.driverId && (
          <div className="row-2">
            <label>جوال السائق<input dir="ltr" inputMode="tel" value={f.driverPhone} onChange={(e) => setF({ ...f, driverPhone: e.target.value })} /></label>
            <label>ملاحظات<input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
          </div>
        )}
        {blocked && <p className="error-box" role="alert">{blocked}: لن تُحفظ الرحلة بها. جدّد الوثيقة من «الأسطول» أو اختر غيرها.</p>}

        <h3>المحطات بالترتيب ({picked.length})</h3>
        <table>
          <tbody>
            {picked.map((p, i) => (
              <tr key={p.id}>
                <td className="nowrap">{i + 1}</td>
                <td><strong>{p.branchName}</strong>{p.city && <span className="muted small"> · {p.city}</span>}</td>
                <td className="mono small">{p.number}</td>
                <td className="small">{STATUS[p.status as keyof typeof STATUS]?.label ?? p.status}</td>
                <td className="row-actions">
                  <button className="btn ghost small" aria-label={`أعلى ${p.branchName}`} disabled={!i} onClick={() => shift(i, -1)}>▲</button>
                  <button className="btn ghost small" aria-label={`أسفل ${p.branchName}`} disabled={i === picked.length - 1} onClick={() => shift(i, 1)}>▼</button>
                  <button className="btn ghost small" aria-label={`إزالة ${p.branchName}`} onClick={() => toggle(p)}>✕</button>
                </td>
              </tr>
            ))}
            {!picked.length && <tr><td className="muted">اختر طلبات من القائمة أدناه</td></tr>}
          </tbody>
        </table>

        <h3>طلبات جاهزة للتحميل</h3>
        <p className="muted small">{pickup
          ? 'طلبات فروعكم المعتمدة أو المصروفة التي تُستلم من المستودع ولم تُحمّل على رحلة.'
          : 'المعتمدة (تُصرف عند الخروج) والمصروفة التي لم تصل، للفروع التي يصلها الطلب بسيارة الشركة.'}</p>
        <table>
          <tbody>
            {others.map((c) => (
              <tr key={c.id} className="clickable" onClick={() => toggle(c)}>
                <td><button className="btn small">+ إضافة</button></td>
                <td>{c.branchName}{c.urgent && <span className="badge b-warn"> عاجل</span>}{c.city && <span className="muted small"> · {c.city}</span>}</td>
                <td className="mono small">{c.number}</td>
                <td className="small">{c.lines} صنف · {STATUS[c.status as keyof typeof STATUS]?.label ?? c.status}</td>
              </tr>
            ))}
            {!others.length && <tr><td className="muted">لا طلبات أخرى جاهزة</td></tr>}
          </tbody>
        </table>
        <ErrorBox error={error} />
      </div>
    </Modal>
  );
}

/** الرحلة: المحطات وحالتها، الحمولة، رابط السائق، الخروج والإنهاء، الإرجاع، والتكاليف */
function TripView({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (t: Trip) => void }) {
  const [t, setT] = useState<Trip | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [odo, setOdo] = useState('');
  const [closing, setClosing] = useState<string | null>(null);
  const [cost, setCost] = useState({ startOdometer: '', endOdometer: '', fuel: '', other: '', note: '' });
  const show = (x: Trip) => {
    setT(x);
    setCost({
      startOdometer: x.startOdometer?.toString() ?? '', endOdometer: x.endOdometer?.toString() ?? '',
      fuel: fromHalalas(x.fuelCost), other: fromHalalas(x.otherCost), note: x.costNote ?? '',
    });
  };
  useEffect(() => { api<Trip>(`/admin/supply/trips/${id}`).then(show).catch((e) => setError((e as Error).message)); }, [id]);

  async function run(fn: () => Promise<Trip>, ask?: string) {
    if (ask && !confirm(ask)) return false;
    setBusy(true);
    setError(null);
    try {
      show(await fn());
      setCopied(false);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const num = (s: string) => (s.trim() === '' ? null : Number(s.replace(/\D/g, '')));

  if (!t) return <Modal title="الرحلة" onClose={onClose}><ErrorBox error={error} /></Modal>;
  const link = `${typeof window !== 'undefined' ? window.location.origin : ''}/driver?t=${t.driverToken}`;
  const p = (l: Line, q: string) => packLabel(q, l.baseUnit, l.storageUnit, l.storageFactor);
  const over = t.capacityKg && t.loadKg != null && t.loadKg > t.capacityKg;
  const m = t.canManage;

  return (
    <Modal title={`الرحلة ${t.number}`} size="wide" onClose={onClose} exportName={`رحلة ${t.number}`} footer={<>
      {m && t.status === 'PLANNED' && <>
        <button className="btn ghost" disabled={busy} onClick={() => run(() => post(`/admin/supply/trips/${id}/cancel`, {}), 'إلغاء الرحلة؟ تعود طلباتها للتحميل.')}>إلغاء الرحلة</button>
        <button className="btn" disabled={busy} onClick={() => onEdit(t)}>تعديل</button>
        <label className="small">عدّاد الخروج<input dir="ltr" inputMode="numeric" style={{ width: '7rem' }} value={odo} onChange={(e) => setOdo(e.target.value)} /></label>
        <button className="btn primary" disabled={busy} onClick={() => run(() => post(`/admin/supply/trips/${id}/depart`, { startOdometer: num(odo) }),
          t.kind === 'PICKUP' ? 'خروج الرحلة؟ يلزم أن يكون المستودع صرف كل طلباتها.' : 'خروج الرحلة؟ تُصرف الطلبات المعتمدة من المستودع الآن.')}>
          {t.kind === 'PICKUP' ? 'خروج الرحلة' : 'خروج الرحلة وصرف الطلبات'}
        </button>
      </>}
      {m && t.status === 'DEPARTED' && closing === null && (
        <button className="btn ghost" disabled={busy} onClick={() => setClosing('')}>إنهاء الرحلة</button>
      )}
    </>}>
      <div className="trip-head">
        <div>
          <strong>{t.sourceName}</strong> · {t.date.slice(0, 10)} · <span className="small">{KIND[t.kind]}</span>{t.ownerName && <span className="badge"> امتياز: {t.ownerName}</span>}
          <div className="muted small">{[t.vehicleName && `${t.vehicleName}${t.plate ? ` (${t.plate})` : ''}${t.refrigerated ? ' · مبرّدة' : ''}`, t.driverName, t.driverPhone].filter(Boolean).join(' · ') || 'بلا سيارة أو سائق'}</div>
          {t.plannedAt && <div className="small">الموعد {time(t.plannedAt)}{t.departedAt ? ` · خرجت ${time(t.departedAt)}` : ''}</div>}
          {t.notes && <div className="small">{t.notes}</div>}
          {t.closeReason && <div className="small neg">أُنهيت: {t.closeReason}</div>}
        </div>
        <span className={`badge ${TRIP_STATUS[t.status].cls}`}>{TRIP_STATUS[t.status].label}{t.departedAt ? ` ${time(t.departedAt)}` : ''}</span>
      </div>

      {t.loadKg != null && (
        <p className={`small ${over ? 'error-box' : 'muted'}`} role={over ? 'alert' : undefined}>
          الحمولة التقديرية {t.loadKg.toLocaleString('en-US')} كجم{t.capacityKg ? ` من ${t.capacityKg.toLocaleString('en-US')} كجم سعة السيارة` : ''}{over ? ' — تتجاوز السعة' : ''}
          {t.noWeight.length > 0 && <span> · بلا وزن: {t.noWeight.join('، ')} (أضف «وزن الوحدة» في بطاقة الصنف)</span>}
        </p>
      )}

      {closing !== null && (
        <div className="card no-print">
          <label>سبب إنهاء الرحلة (المحطات المتبقية تُسجّل متعذّرة)
            <input value={closing} autoFocus onChange={(e) => setClosing(e.target.value)} />
          </label>
          <div className="row-inline">
            <button className="btn" onClick={() => setClosing(null)}>تراجع</button>
            <button className="btn primary" disabled={busy || !closing.trim()} onClick={() => run(() => post(`/admin/supply/trips/${id}/close`, { reason: closing })).then((ok) => ok && setClosing(null))}>تأكيد الإنهاء</button>
          </div>
        </div>
      )}

      {(t.status === 'PLANNED' || t.status === 'DEPARTED') && m && (
        <div className="card no-print">
          <div className="small"><strong>رابط السائق:</strong> يفتح من جواله ويسجّل التسليم عند كل فرع (اسم المستلم والموقع).</div>
          <div className="row-inline">
            <input dir="ltr" readOnly value={link} aria-label="رابط السائق" onFocus={(e) => e.target.select()} />
            <button className="btn small" onClick={() => { navigator.clipboard?.writeText(link); setCopied(true); }}>{copied ? 'نُسخ' : 'نسخ'}</button>
            {t.driverPhone && <a className="btn small" target="_blank" rel="noreferrer"
              href={`https://wa.me/${t.driverPhone.replace(/\D/g, '').replace(/^0/, '966')}?text=${encodeURIComponent(`رحلة ${t.number}: ${link}`)}`}>واتساب</a>}
            <button className="btn small ghost" disabled={busy} onClick={() => run(() => post(`/admin/supply/trips/${id}/rotate-link`, {}), 'إصدار رابط جديد؟ الرابط الحالي يتوقف فورًا (عند تسرّبه أو تبديل السائق).')}>رابط جديد</button>
          </div>
        </div>
      )}

      <h3>المحطات</h3>
      <table>
        <thead><tr><th>#</th><th>الفرع</th><th>الطلب</th><th>الأصناف</th><th>التسليم</th></tr></thead>
        <tbody>
          {t.stops.map((s) => (
            <tr key={s.id}>
              <td>{s.seq}</td>
              <td><strong>{s.branchName}</strong>{s.city && <div className="muted small">{s.city}</div>}</td>
              <td className="mono small">{s.requestNumber}</td>
              <td className="small">{s.lines.map((l) => `${l.name} ${p(l, l.qty)}`).join('، ')}</td>
              <td className="small">
                <span className={`badge ${STOP_STATUS[s.status].cls}`}>{STOP_STATUS[s.status].label}</span>
                {s.status === 'DELIVERED' && <div>{s.receivedBy} {time(s.deliveredAt)}{s.note && <div className="muted">{s.note}</div>}</div>}
                {s.status === 'FAILED' && <div className="neg">{s.failReason}</div>}
                {s.returnedAt && <div className="muted">أُرجعت للمستودع وأُلغي الطلب</div>}
                {s.status === 'FAILED' && !s.returnedAt && s.requestStatus === 'ISSUED' && (
                  <div className="no-print">
                    <span className="muted">يظهر في الطلبات الجاهزة لرحلة لاحقة، أو: </span>
                    {t.canReturn && (
                      <button className="btn small" disabled={busy} aria-label={`إرجاع ${s.branchName} للمستودع`}
                        onClick={() => run(() => post(`/admin/supply/trips/${id}/stops/${s.id}/return`, {}), `إرجاع بضاعة ${s.branchName} للمستودع وإلغاء الطلب ${s.requestNumber}؟ (فرع الامتياز يُصدر له إشعار دائن بالفاتورة)`)}>
                        إرجاع للمستودع
                      </button>
                    )}
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3>قائمة التحميل</h3>
      <table>
        <thead><tr><th>الصنف</th><th>الكمية</th></tr></thead>
        <tbody>{t.load.map((l) => <tr key={l.itemId}><td>{l.name}</td><td>{p(l, l.qty)}</td></tr>)}</tbody>
      </table>

      {(t.status === 'DEPARTED' || t.status === 'COMPLETED') && (
        <>
          <h3>العدّاد والتكاليف</h3>
          {m ? (
            <div className="fields no-print">
              <div className="row-2">
                <label>عدّاد الخروج (كم)<input dir="ltr" inputMode="numeric" value={cost.startOdometer} onChange={(e) => setCost({ ...cost, startOdometer: e.target.value })} /></label>
                <label>عدّاد العودة (كم)<input dir="ltr" inputMode="numeric" value={cost.endOdometer} onChange={(e) => setCost({ ...cost, endOdometer: e.target.value })} /></label>
              </div>
              <div className="row-2">
                <label>الوقود (ر.س)<input dir="ltr" inputMode="decimal" value={cost.fuel} onChange={(e) => setCost({ ...cost, fuel: e.target.value })} /></label>
                <label>مصاريف أخرى (ر.س)<input dir="ltr" inputMode="decimal" value={cost.other} onChange={(e) => setCost({ ...cost, other: e.target.value })} /></label>
              </div>
              <label>ملاحظة التكاليف<input value={cost.note} onChange={(e) => setCost({ ...cost, note: e.target.value })} /></label>
              <div><button className="btn" disabled={busy} onClick={() => run(() => put(`/admin/supply/trips/${id}/costs`, {
                startOdometer: num(cost.startOdometer), endOdometer: num(cost.endOdometer), fuelCost: toHalalas(cost.fuel), otherCost: toHalalas(cost.other), costNote: cost.note,
              }))}>حفظ التكاليف</button></div>
            </div>
          ) : null}
          <p className="small">
            {t.startOdometer != null && t.endOdometer != null ? `المسافة ${(t.endOdometer - t.startOdometer).toLocaleString('en-US')} كم · ` : ''}
            التكلفة {sar(t.fuelCost + t.otherCost)}{t.costNote ? ` · ${t.costNote}` : ''}
          </p>
        </>
      )}
      <ErrorBox error={error} />
    </Modal>
  );
}
