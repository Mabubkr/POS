'use client';
import { useCallback, useEffect, useState } from 'react';
import { api, canAny, put } from '../lib/api';
import { useFrame } from './AppFrame';
import { ErrorBox } from './Shell';

interface Versions { minBuild: number | null; versions: { version: string | null; build: number | null; devices: number; blocked: boolean }[] }

/**
 * نسخ تطبيق الكاشير على أجهزة الفروع، وأقل نسخة مسموحة: الجهاز الأقدم يتوقف عن البيع ويطلب التحديث
 * (وطلباته المحفوظة تُرفع). لضمان وصول أي تصحيح لكل الفروع.
 */
export default function CashierVersions() {
  const { session } = useFrame();
  const canSet = canAny(session, ['org.settings']);
  const [v, setV] = useState<Versions | null>(null);
  const [min, setMin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<Versions>('/admin/devices/versions').then((x) => { setV(x); setMin(x.minBuild ? String(x.minBuild) : ''); }).catch(() => {}), []);
  useEffect(() => { load(); }, [load]);
  if (!v || !v.versions.length) return null;

  const total = v.versions.reduce((s, x) => s + x.devices, 0);
  const latest = v.versions.find((x) => x.build)?.build ?? null;
  const unknown = v.versions.filter((x) => !x.build).reduce((s, x) => s + x.devices, 0);
  const old = v.versions.filter((x) => latest && x.build && x.build < latest).reduce((s, x) => s + x.devices, 0);
  async function save(build: number | null) {
    setError(null);
    try {
      const x = await put<Versions>('/admin/devices/min-version', { minBuild: build });
      setV(x);
      setMin(x.minBuild ? String(x.minBuild) : '');
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <details className="card">
      <summary>
        <strong>نسخ تطبيق الكاشير</strong>
        <span className="muted small"> · {total} جهاز{old ? ` · ${old} على نسخة أقدم من الأحدث` : latest ? ' · كلها على الأحدث' : ''}{unknown ? ` · ${unknown} لم تبلّغ نسختها بعد (تُعرف بعد أول مزامنة بالنسخة الجديدة)` : ''}{v.minBuild ? ` · أقل نسخة مسموحة: ${v.minBuild}` : ''}</span>
      </summary>
      <table>
        <thead><tr><th>النسخة</th><th>رقم البناء</th><th>الأجهزة</th><th>الحالة</th></tr></thead>
        <tbody>
          {v.versions.map((x) => (
            <tr key={`${x.version}-${x.build}`}>
              <td dir="ltr" className="mono">{x.version ?? '—'}</td>
              <td className="mono">{x.build ?? <span className="muted">لم يُبلَّغ (نسخة قديمة جدًا)</span>}</td>
              <td>{x.devices}</td>
              <td>{x.blocked ? <span className="badge b-err">متوقف عن البيع حتى يُحدَّث</span> : x.build === latest ? <span className="badge b-ok">الأحدث</span> : <span className="badge b-warn">أقدم</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {canSet && (
        <div className="row-inline">
          <label>أقل رقم بناء مسموح
            <input dir="ltr" inputMode="numeric" style={{ width: '8rem' }} value={min} placeholder="بلا قيد" onChange={(e) => setMin(e.target.value.replace(/\D/g, ''))} />
          </label>
          <button className="btn small" onClick={() => {
            const n = min ? Number(min) : null;
            const stop = n ? v.versions.filter((x) => (x.build ?? 0) < n).reduce((s, x) => s + x.devices, 0) : 0;
            if (!n || confirm(`${stop} جهاز سيتوقف عن البيع حتى يُحدَّث التطبيق. متابعة؟`)) save(n);
          }}>حفظ</button>
          {v.minBuild && <button className="btn small ghost" onClick={() => save(null)}>إلغاء القيد</button>}
        </div>
      )}
      <p className="muted small">الجهاز الأقدم من الحد يعرض «حدّث التطبيق» ويتوقف عن البيع، وما حفظه بلا إنترنت يُرفع تلقائيًا.</p>
      <ErrorBox error={error} />
    </details>
  );
}
