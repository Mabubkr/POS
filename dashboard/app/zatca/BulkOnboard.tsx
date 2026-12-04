'use client';

import { useMemo, useState } from 'react';
import { ErrorBox, Modal } from '../../components/Shell';
import { post } from '../../lib/api';
import { ZDevice } from './DevicesCard';

interface Res { deviceId: string; ok: boolean; status?: string; error?: string }

/**
 * ربط أجهزة كثيرة بالهيئة دفعة واحدة: رموز OTP تُولَّد من بوابة فاتورة دفعة (لكل رقم ضريبي على حدة:
 * المنشأة، أو كل شركة امتياز بسجلها) وتُلصق هنا سطرًا لكل رمز، فتُوزَّع على الأجهزة بالترتيب.
 * كل رمز صالح ساعة ولجهاز واحد؛ تُرسل الدفعات تباعًا وتظهر نتيجة كل جهاز.
 */
export default function BulkOnboard({ devices, env, envLabel, onClose }: { devices: ZDevice[]; env: string; envLabel: string; onClose: () => void }) {
  const pending = devices.filter((d) => d.zatcaStatus !== 'ACTIVE' || d.zatcaEnv !== env);
  const owners = useMemo(() => [...new Set(pending.map((d) => d.branch.franchisee?.name ?? ''))].sort(), [pending]);
  const [owner, setOwner] = useState(owners[0] ?? '');
  const list = pending.filter((d) => (d.branch.franchisee?.name ?? '') === owner);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const [results, setResults] = useState<Res[]>([]);
  const [error, setError] = useState<string | null>(null);

  const chosen = list.filter((d) => !off.has(d.id));
  const otps = text.split(/[\s,،]+/).map((x) => x.trim()).filter(Boolean);
  const bad = otps.filter((o) => !/^\d{6}$/.test(o));
  const dupes = otps.length !== new Set(otps).size;
  const pairs = chosen.slice(0, otps.length).map((d, i) => ({ deviceId: d.id, otp: otps[i] }));
  const name = (id: string) => devices.find((d) => d.id === id);

  async function run() {
    setBusy(true);
    setError(null);
    setResults([]);
    setDone(0);
    try {
      for (let k = 0; k < pairs.length; k += 10) {
        const r = await post<Res[]>('/admin/zatca/devices/onboard-bulk', { items: pairs.slice(k, k + 10) });
        setResults((x) => [...x, ...r]);
        setDone(Math.min(k + 10, pairs.length));
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const okCount = results.filter((r) => r.ok).length;

  return (
    <Modal title="ربط جماعي للأجهزة" size="wide" onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>{results.length ? 'إغلاق' : 'إلغاء'}</button>
      <button className="btn primary" disabled={busy || !pairs.length || !!bad.length || dupes} onClick={run}>
        {busy ? `جارٍ الربط… ${done} من ${pairs.length}` : `ربط ${pairs.length} جهاز`}
      </button>
    </>}>
      <div className="fields">
        <p className="muted small">
          البيئة: <strong>{envLabel}</strong>. من بوابة «فاتورة» للرقم الضريبي نفسه: «تسجيل وحدة جديدة» ← اطلب عدد رموز يساوي عدد الأجهزة،
          والصقها هنا (سطر أو مسافة بين الرموز). الرموز صالحة ساعة، ولكل جهاز رمز.
        </p>
        {owners.length > 1 && (
          <label>الرقم الضريبي (المالك)
            <select value={owner} onChange={(e) => { setOwner(e.target.value); setOff(new Set()); }}>
              {owners.map((o) => <option key={o} value={o}>{o ? `امتياز: ${o}` : 'المنشأة'}</option>)}
            </select>
          </label>
        )}
        {!list.length && <p className="muted">كل الأجهزة مربوطة في هذه البيئة.</p>}
        {!!list.length && (
          <div className="table-scroll" style={{ maxHeight: 260 }}>
            <table>
              <thead><tr><th></th><th>الجهاز</th><th>الفرع</th><th>الرمز</th></tr></thead>
              <tbody>
                {list.map((d) => {
                  const i = chosen.findIndex((x) => x.id === d.id);
                  return (
                    <tr key={d.id} className={off.has(d.id) ? 'dim' : ''}>
                      <td><input type="checkbox" aria-label={`اختيار ${d.name}`} checked={!off.has(d.id)} onChange={(e) => {
                        const n = new Set(off);
                        if (e.target.checked) n.delete(d.id); else n.add(d.id);
                        setOff(n);
                      }} /></td>
                      <td>{d.name}</td>
                      <td className="small">{d.branch.name}</td>
                      <td className="mono small">{i >= 0 && otps[i] ? otps[i] : <span className="muted">—</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <label>رموز OTP ({otps.length} رمز لـ {chosen.length} جهاز)
          <textarea rows={4} dir="ltr" value={text} onChange={(e) => setText(e.target.value)} placeholder={'123456\n654321'} />
        </label>
        {!!bad.length && <p className="error-box">رموز غير صحيحة (6 أرقام): {bad.slice(0, 5).join('، ')}</p>}
        {dupes && <p className="error-box">رمز مكرر: لكل جهاز رمز مختلف</p>}
        {otps.length > chosen.length && <p className="muted small">الرموز الزائدة ({otps.length - chosen.length}) لن تُستخدم.</p>}
        {otps.length > 0 && otps.length < chosen.length && <p className="muted small">سيُربط أول {otps.length} جهاز فقط؛ الباقي يحتاج رموزًا.</p>}
        {!!results.length && (
          <>
            <h3>النتيجة: {okCount} نجح، {results.length - okCount} تعذّر</h3>
            <table>
              <tbody>
                {results.map((r) => (
                  <tr key={r.deviceId}>
                    <td>{name(r.deviceId)?.name ?? r.deviceId}<div className="muted small">{name(r.deviceId)?.branch.name}</div></td>
                    <td>{r.ok ? <span className="badge b-ok">مربوط</span> : <span className="badge b-err">تعذّر</span>}</td>
                    <td className="small">{r.error}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        <ErrorBox error={error} />
      </div>
    </Modal>
  );
}
