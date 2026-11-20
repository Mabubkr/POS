'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { API } from '../../lib/api';
import { packLabel } from '../../lib/supply';
import './driver.css';

interface Line { itemId: string; name: string; baseUnit: string; storageUnit: string | null; storageFactor: string; qty: string }
interface Stop {
  id: string; seq: number; branchName: string; address: string | null; city: string | null; status: 'PENDING' | 'DELIVERED' | 'FAILED';
  deliveredAt: string | null; receivedBy: string | null; failReason: string | null; requestNumber: string; lines: Line[];
}
interface Trip {
  number: string; date: string; status: 'PLANNED' | 'DEPARTED' | 'COMPLETED' | 'CANCELLED'; sourceName: string; vehicleName: string | null;
  driverName: string | null; companyName: string; load: Line[]; stops: Stop[];
}

const time = (d: string | null) => (d ? new Date(d).toLocaleTimeString('ar-SA-u-nu-latn', { hour: '2-digit', minute: '2-digit' }) : '');

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}/public/trips/${path}`, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(Array.isArray(j.message) ? j.message.join('، ') : j.message ?? 'تعذّر الاتصال');
  return j as T;
}

/** موقع الجوال إن سمح السائق (ثوانٍ قليلة، وإلا يُسجّل التسليم بدونه) */
const where = () => new Promise<{ lat?: number; lng?: number }>((resolve) => {
  if (!navigator.geolocation) return resolve({});
  navigator.geolocation.getCurrentPosition((p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }), () => resolve({}), { timeout: 6000, maximumAge: 60_000 });
});

/** صفحة السائق: يفتحها من رابط الرحلة على جواله، ويسجّل عند كل فرع من استلم، أو سبب التعذّر */
function DriverTrip() {
  const token = useSearchParams().get('t') ?? '';
  const [trip, setTrip] = useState<Trip | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<{ id: string; mode: 'deliver' | 'fail' } | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [showLoad, setShowLoad] = useState(false);

  const load = useCallback(() => {
    if (!token) { setError('الرابط ناقص'); return; }
    call<Trip>(encodeURIComponent(token)).then(setTrip).catch((e) => setError((e as Error).message));
  }, [token]);
  useEffect(() => { load(); }, [load]);

  async function submit() {
    if (!open || !text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const path = `${encodeURIComponent(token)}/stops/${open.id}/${open.mode}`;
      setTrip(open.mode === 'deliver'
        ? await call<Trip>(path, { receivedBy: text.trim(), ...(await where()) })
        : await call<Trip>(path, { reason: text.trim() }));
      setOpen(null);
      setText('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!trip) return <main className="drv"><p className="drv-msg">{error ?? 'جارٍ التحميل…'}</p></main>;
  const left = trip.stops.filter((s) => s.status === 'PENDING').length;
  const next = trip.stops.find((s) => s.status === 'PENDING');
  const p = (l: Line, q: string) => packLabel(q, l.baseUnit, l.storageUnit, l.storageFactor);

  return (
    <main className="drv">
      <header className="drv-head">
        <div className="drv-co">{trip.companyName}</div>
        <h1>رحلة {trip.number}</h1>
        <div className="drv-sub">من {trip.sourceName} · {trip.date.slice(0, 10)}{trip.vehicleName ? ` · ${trip.vehicleName}` : ''}</div>
        <div className="drv-progress">
          {trip.status === 'PLANNED' ? 'لم تخرج الرحلة بعد: انتظر تأكيد المستودع'
            : trip.status === 'COMPLETED' ? 'انتهت الرحلة، شكرًا لك'
              : `باقي ${left} من ${trip.stops.length}`}
        </div>
      </header>

      {error && <div className="drv-err">{error}</div>}

      {trip.stops.map((s) => (
        <section key={s.id} className={`drv-stop ${s.status.toLowerCase()} ${next?.id === s.id ? 'next' : ''}`}>
          <div className="drv-stop-head">
            <span className="drv-seq">{s.seq}</span>
            <div>
              <h2>{s.branchName}</h2>
              <div className="drv-sub">{[s.address, s.city].filter(Boolean).join('، ') || '—'} · {s.requestNumber}</div>
            </div>
          </div>
          <ul className="drv-lines">{s.lines.map((l) => <li key={l.itemId}><span>{l.name}</span><b>{p(l, l.qty)}</b></li>)}</ul>
          {s.status === 'DELIVERED' && <div className="drv-done">✓ سُلّمت لـ {s.receivedBy} {time(s.deliveredAt)}</div>}
          {s.status === 'FAILED' && <div className="drv-fail">تعذّر التسليم: {s.failReason}</div>}
          {s.status === 'PENDING' && trip.status === 'DEPARTED' && (
            open?.id === s.id ? (
              <div className="drv-form">
                <label>{open.mode === 'deliver' ? 'اسم من استلم في الفرع' : 'سبب تعذّر التسليم'}
                  <input autoFocus value={text} onChange={(e) => setText(e.target.value)} />
                </label>
                <div className="drv-actions">
                  <button className="drv-btn" onClick={() => { setOpen(null); setText(''); }}>رجوع</button>
                  <button className={`drv-btn ${open.mode === 'deliver' ? 'ok' : 'bad'}`} disabled={busy || !text.trim()} onClick={submit}>
                    {open.mode === 'deliver' ? 'تأكيد التسليم' : 'تسجيل التعذّر'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="drv-actions">
                <button className="drv-btn" onClick={() => { setOpen({ id: s.id, mode: 'fail' }); setText(''); }}>تعذّر</button>
                <button className="drv-btn ok" onClick={() => { setOpen({ id: s.id, mode: 'deliver' }); setText(''); }}>تم التسليم</button>
              </div>
            )
          )}
        </section>
      ))}

      <button className="drv-link" onClick={() => setShowLoad(!showLoad)}>{showLoad ? 'إخفاء' : 'عرض'} قائمة التحميل كاملة</button>
      {showLoad && <ul className="drv-lines drv-load">{trip.load.map((l) => <li key={l.itemId}><span>{l.name}</span><b>{p(l, l.qty)}</b></li>)}</ul>}
      <footer className="drv-foot">الفرع يعدّ ما وصل ويؤكد الاستلام من الكاشير؛ هذا التسجيل يثبت وقت التسليم ومن استلم.</footer>
    </main>
  );
}

export default function DriverPage() {
  return <Suspense fallback={<main className="drv"><p className="drv-msg">جارٍ التحميل…</p></main>}><DriverTrip /></Suspense>;
}
