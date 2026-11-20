'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../../components/Shell';
import { api, Branch, post, put } from '../../../lib/api';
import { today } from '../../../lib/inventory';
import { packLabel, STATUS } from '../../../lib/supply';

interface Vehicle { id: string; name: string; plate: string | null; isActive: boolean }
interface Candidate { id: string; number: string; status: string; urgent: boolean; branchId: string; branchName: string; city: string | null; lines: number }
interface Line { itemId: string; name: string; baseUnit: string; storageUnit: string | null; storageFactor: string; qty: string; receivedQty?: string | null; shortReason?: string | null }
interface Stop {
  id: string; seq: number; branchId: string; branchName: string; city: string | null; requestId: string; requestNumber: string; requestStatus: string | null;
  status: 'PENDING' | 'DELIVERED' | 'FAILED'; deliveredAt: string | null; receivedBy: string | null; note: string | null; failReason: string | null; lines: Line[];
}
interface Trip {
  id: string; number: string; date: string; status: TripStatus; sourceId: string; sourceName: string; vehicleId: string | null; vehicleName: string | null; plate: string | null;
  driverName: string | null; driverPhone: string | null; notes: string | null; departedAt: string | null; completedAt: string | null; driverToken: string;
  stops: Stop[]; load: Line[];
}
interface TripRow {
  id: string; number: string; date: string; status: TripStatus; sourceName: string; vehicleName: string | null; driverName: string | null;
  stops: number; delivered: number; failed: number;
}
type TripStatus = 'PLANNED' | 'DEPARTED' | 'COMPLETED' | 'CANCELLED';

const TRIP_STATUS: Record<TripStatus, { label: string; cls: string }> = {
  PLANNED: { label: 'مخطَّطة', cls: 'b-info' },
  DEPARTED: { label: 'خرجت', cls: 'b-warn' },
  COMPLETED: { label: 'انتهت', cls: 'b-ok' },
  CANCELLED: { label: 'ملغاة', cls: '' },
};
const STOP_STATUS = { PENDING: { label: 'لم تُسلَّم', cls: '' }, DELIVERED: { label: 'سُلّمت', cls: 'b-ok' }, FAILED: { label: 'تعذّرت', cls: 'b-err' } };
const time = (d: string | null) => (d ? new Date(d).toLocaleTimeString('ar-SA-u-nu-latn', { hour: '2-digit', minute: '2-digit' }) : '');

/**
 * رحلات التوزيع: المستودع يجمع طلبات الفروع المعتمدة في رحلة يومية لسيارة، بمحطات مرتبة.
 * الخروج يصرف الطلبات، والسائق يثبت التسليم من رابطه، واستلام الفرع يثبته كذلك.
 */
export default function TripsPage() {
  const [date, setDate] = useState(today());
  const [rows, setRows] = useState<TripRow[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [plan, setPlan] = useState<Trip | 'new' | null>(null);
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
    Promise.all([api<Branch[]>('/admin/branches'), api<Vehicle[]>('/admin/supply/vehicles')])
      .then(([b, v]) => { setBranches(b); setVehicles(v); })
      .catch((e) => setError((e as Error).message));
  }, []);

  // مصادر التوزيع: المستودعات والمصانع، والفروع التي يورّد منها غيرها
  const sources = useMemo(() => {
    const feeding = new Set(branches.map((b) => b.supplySourceId).filter(Boolean));
    return branches.filter((b) => b.status !== 'CLOSED' && ((b.locationType ?? 'STORE') !== 'STORE' || feeding.has(b.id)));
  }, [branches]);

  return (
    <Shell title="رحلات التوزيع" exportInfo={`رحلات ${date}`}
      actions={<button className="btn primary" disabled={!sources.length} onClick={() => setPlan('new')}>+ رحلة</button>}>
      <div className="row-inline">
        <label>اليوم<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
      </div>
      <ErrorBox error={error} />
      {!vehicles.length && <p className="muted small">لم تُضف سيارات بعد: أضفها من إعدادات التوريد ← سيارات التوزيع (اختياري).</p>}
      <div className="card">
        <table>
          <thead><tr><th>الرحلة</th><th>من</th><th>السيارة / السائق</th><th>المحطات</th><th>الحالة</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="clickable" onClick={() => setOpenId(r.id)}>
                <td className="mono">{r.number}</td>
                <td>{r.sourceName}</td>
                <td className="small">{r.vehicleName ?? '—'}{r.driverName && <div className="muted">{r.driverName}</div>}</td>
                <td className="small">{r.delivered} من {r.stops} سُلّمت{r.failed ? <div className="neg">{r.failed} تعذّرت</div> : null}</td>
                <td><span className={`badge ${TRIP_STATUS[r.status].cls}`}>{TRIP_STATUS[r.status].label}</span></td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={5} className="muted">لا رحلات في هذا اليوم</td></tr>}
          </tbody>
        </table>
      </div>
      {openId && <TripView id={openId} onClose={() => { setOpenId(null); load(); }} onEdit={(t) => { setOpenId(null); setPlan(t); }} />}
      {plan && (
        <Planner trip={plan === 'new' ? null : plan} date={date} sources={sources} vehicles={vehicles.filter((v) => v.isActive)}
          onClose={() => setPlan(null)} onDone={(id) => { setPlan(null); load(); setOpenId(id); }} />
      )}
    </Shell>
  );
}

/** تخطيط الرحلة: المستودع، السيارة والسائق، واختيار الطلبات الجاهزة وترتيبها */
function Planner({ trip, date, sources, vehicles, onClose, onDone }: {
  trip: Trip | null; date: string; sources: Branch[]; vehicles: Vehicle[]; onClose: () => void; onDone: (id: string) => void;
}) {
  const [f, setF] = useState({
    date: trip?.date.slice(0, 10) ?? date, sourceId: trip?.sourceId ?? sources[0]?.id ?? '', vehicleId: trip?.vehicleId ?? vehicles[0]?.id ?? '',
    driverName: trip?.driverName ?? '', driverPhone: trip?.driverPhone ?? '', notes: trip?.notes ?? '',
  });
  const [cands, setCands] = useState<Candidate[]>([]);
  // المحطات المختارة بترتيبها (الموجودة في الرحلة أولًا)
  const [picked, setPicked] = useState<Candidate[]>(() => (trip?.stops ?? []).map((s) => ({
    id: s.requestId, number: s.requestNumber, status: s.requestStatus ?? '', urgent: false, branchId: s.branchId, branchName: s.branchName, city: s.city, lines: s.lines.length,
  })));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!f.sourceId) return;
    api<Candidate[]>(`/admin/supply/trips/candidates/${f.sourceId}${trip ? `?trip=${trip.id}` : ''}`)
      .then((c) => {
        setCands(c);
        // رحلة جديدة: كل الطلبات الجاهزة مختارة، العاجل أولًا
        if (!trip) setPicked(c);
      })
      .catch((e) => setError((e as Error).message));
  }, [f.sourceId, trip]);

  const on = new Set(picked.map((p) => p.id));
  const toggle = (c: Candidate) => setPicked(on.has(c.id) ? picked.filter((p) => p.id !== c.id) : [...picked, c]);
  const shift = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= picked.length) return;
    const next = [...picked];
    [next[i], next[j]] = [next[j], next[i]];
    setPicked(next);
  };
  const others = cands.filter((c) => !on.has(c.id));

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const body = { ...f, vehicleId: f.vehicleId || null, requestIds: picked.map((p) => p.id) };
      const t = trip ? await put<Trip>(`/admin/supply/trips/${trip.id}`, body) : await post<Trip>('/admin/supply/trips', body);
      onDone(t.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={trip ? `تعديل الرحلة ${trip.number}` : 'رحلة جديدة'} size="wide" onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>إلغاء</button>
      <button className="btn primary" disabled={busy || !picked.length} onClick={save}>حفظ الرحلة</button>
    </>}>
      <div className="fields">
        <div className="row-2">
          <label>من (المستودع)
            <select value={f.sourceId} disabled={!!trip} onChange={(e) => { setF({ ...f, sourceId: e.target.value }); setPicked([]); }}>
              {sources.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
          <label>اليوم<input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
        </div>
        <div className="row-2">
          <label>السيارة
            <select value={f.vehicleId} onChange={(e) => setF({ ...f, vehicleId: e.target.value })}>
              <option value="">— بلا سيارة مسجّلة —</option>
              {vehicles.map((v) => <option key={v.id} value={v.id}>{v.name}{v.plate ? ` (${v.plate})` : ''}</option>)}
            </select>
          </label>
          <label>السائق<input value={f.driverName} onChange={(e) => setF({ ...f, driverName: e.target.value })} /></label>
        </div>
        <div className="row-2">
          <label>جوال السائق<input dir="ltr" inputMode="tel" value={f.driverPhone} onChange={(e) => setF({ ...f, driverPhone: e.target.value })} /></label>
          <label>ملاحظات<input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
        </div>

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
        <p className="muted small">المعتمدة (تُصرف عند الخروج) والمصروفة التي لم تصل، للفروع التي يصلها الطلب بسيارة الشركة.</p>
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

/** الرحلة: المحطات وحالتها، قائمة التحميل، رابط السائق، والخروج */
function TripView({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (t: Trip) => void }) {
  const [t, setT] = useState<Trip | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => { api<Trip>(`/admin/supply/trips/${id}`).then(setT).catch((e) => setError((e as Error).message)); }, [id]);

  async function act(path: 'depart' | 'cancel', ask: string) {
    if (!confirm(ask)) return;
    setBusy(true);
    setError(null);
    try {
      setT(await post<Trip>(`/admin/supply/trips/${id}/${path}`, {}));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!t) return <Modal title="الرحلة" onClose={onClose}><ErrorBox error={error} /></Modal>;
  const link = `${typeof window !== 'undefined' ? window.location.origin : ''}/driver?t=${t.driverToken}`;
  const p = (l: Line, q: string) => packLabel(q, l.baseUnit, l.storageUnit, l.storageFactor);

  return (
    <Modal title={`الرحلة ${t.number}`} size="wide" onClose={onClose} exportName={`رحلة ${t.number}`} footer={<>
      {t.status === 'PLANNED' && <>
        <button className="btn ghost" disabled={busy} onClick={() => act('cancel', 'إلغاء الرحلة؟ تعود طلباتها للتحميل.')}>إلغاء الرحلة</button>
        <button className="btn" disabled={busy} onClick={() => onEdit(t)}>تعديل</button>
        <button className="btn primary" disabled={busy} onClick={() => act('depart', 'خروج الرحلة؟ تُصرف الطلبات المعتمدة من المستودع الآن.')}>خروج الرحلة وصرف الطلبات</button>
      </>}
    </>}>
      <div className="trip-head">
        <div>
          <strong>{t.sourceName}</strong> · {t.date.slice(0, 10)}
          <div className="muted small">{[t.vehicleName && `${t.vehicleName}${t.plate ? ` (${t.plate})` : ''}`, t.driverName, t.driverPhone].filter(Boolean).join(' · ') || 'بلا سيارة أو سائق'}</div>
          {t.notes && <div className="small">{t.notes}</div>}
        </div>
        <span className={`badge ${TRIP_STATUS[t.status].cls}`}>{TRIP_STATUS[t.status].label}{t.departedAt ? ` ${time(t.departedAt)}` : ''}</span>
      </div>

      {(t.status === 'PLANNED' || t.status === 'DEPARTED') && (
        <div className="card no-print">
          <div className="small"><strong>رابط السائق:</strong> يفتح من جواله ويسجّل التسليم عند كل فرع (اسم المستلم والموقع).</div>
          <div className="row-inline">
            <input dir="ltr" readOnly value={link} aria-label="رابط السائق" onFocus={(e) => e.target.select()} />
            <button className="btn small" onClick={() => { navigator.clipboard?.writeText(link); setCopied(true); }}>{copied ? 'نُسخ' : 'نسخ'}</button>
            {t.driverPhone && <a className="btn small" target="_blank" rel="noreferrer"
              href={`https://wa.me/${t.driverPhone.replace(/\D/g, '').replace(/^0/, '966')}?text=${encodeURIComponent(`رحلة ${t.number}: ${link}`)}`}>واتساب</a>}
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
      <ErrorBox error={error} />
    </Modal>
  );
}
