'use client';

import { Fragment, useCallback, useEffect, useState } from 'react';
import Shell, { ErrorBox, Modal } from '../../components/Shell';
import { API_ORIGIN, api, getToken, post, put, sar } from '../../lib/api';
import { arDays } from '../../lib/arabic';

interface Settings { mode: string; env: string; providerUrl: string | null; hasProviderKey: boolean }
interface ZDevice {
  id: string;
  name: string;
  branch: { name: string };
  zatcaStatus: 'NONE' | 'COMPLIANCE' | 'ACTIVE' | 'FAILED';
  zatcaEnv: string | null;
  zatcaCsidExpires: string | null;
  zatcaKeyOnDevice?: boolean;
  /** م8: الشهادة منتهية أو تنتهي خلال 30 يومًا */
  certExpiry?: { level: 'expired' | 'urgent' | 'soon'; days: number; text: string } | null;
  zatcaOnboardedAt: string | null;
  zatcaLog: { step: string; ok: boolean; detail?: string }[] | null;
  invoiceCounter: number;
  pendingDocuments: number;
}
interface Summary {
  mode: string;
  env: string;
  vatNumber: string | null;
  byStatus: Record<string, number>;
  byType: Record<string, number>;
}
interface Doc {
  id: string;
  type: 'INVOICE' | 'CREDIT_NOTE';
  number: string;
  icv: number;
  total: number;
  vatAmount: number;
  status: string;
  attempts: number;
  lastError: string | null;
  response: { warnings?: string[]; errors?: string[]; simulated?: boolean } | null;
  issuedAt: string;
  branch: { name: string };
  device: { name: string };
  order: { orderNumber: number };
}

const STATUS: Record<string, { label: string; cls: string }> = {
  PENDING: { label: 'بانتظار الإرسال', cls: 'b-wait' },
  REPORTED: { label: 'مقبولة', cls: 'b-ok' },
  WARNING: { label: 'مقبولة بتحذير', cls: 'b-warn' },
  REJECTED: { label: 'مرفوضة', cls: 'b-err' },
  FAILED: { label: 'فشل الإرسال', cls: 'b-err' },
};
const MODES = [
  { v: 'OFF', label: 'متوقف', hint: 'لا تُصدر مستندات إلكترونية' },
  { v: 'SIMULATION', label: 'تحقق محلي', hint: 'يُصدر XML والتسلسل ويتحقق محليًا دون إرسال' },
  { v: 'DIRECT', label: 'ربط مباشر', hint: 'نوقّع ونرسل لمنصة فاتورة بأنفسنا — يحتاج ربط كل جهاز برمز OTP' },
  { v: 'PROVIDER', label: 'مزوّد وسيط', hint: 'يرسل المزوّد المعتمد نيابة عنا — يحتاج رابط ومفتاح واجهته' },
];
const ENVS = [
  { v: 'SANDBOX', label: 'بوابة المطورين', hint: 'تجربة مجانية — OTP: 123345' },
  { v: 'SIMULATION', label: 'المحاكاة', hint: 'OTP من بوابة فاتورة (بيئة المحاكاة)' },
  { v: 'PRODUCTION', label: 'الإنتاج', hint: 'التشغيل الفعلي — OTP من بوابة فاتورة' },
];
const DEVICE_STATUS: Record<string, { label: string; cls: string }> = {
  NONE: { label: 'غير مربوط', cls: 'b-wait' },
  COMPLIANCE: { label: 'ربط غير مكتمل', cls: 'b-warn' },
  ACTIVE: { label: 'مربوط', cls: 'b-ok' },
  FAILED: { label: 'فشل الربط', cls: 'b-err' },
};

export default function ZatcaPage() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [providerKey, setProviderKey] = useState('');
  const [devices, setDevices] = useState<ZDevice[]>([]);
  const [onboarding, setOnboarding] = useState<ZDevice | null>(null);
  const [supplyUnit, setSupplyUnit] = useState<SupplyUnit | null>(null);
  const [onboardingUnit, setOnboardingUnit] = useState(false);

  const loadSettings = useCallback(async () => {
    try {
      const [s, d, u] = await Promise.all([
        api<Settings>('/admin/zatca/settings'), api<ZDevice[]>('/admin/zatca/devices'), api<SupplyUnit>('/admin/zatca/supply-unit'),
      ]);
      setSettings(s);
      setDevices(d);
      setSupplyUnit(u);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { loadSettings(); }, [loadSettings]);

  async function saveSettings(patch: Partial<Settings> & { providerKey?: string }) {
    if (!settings) return;
    setError(null);
    try {
      const next = await put<Settings>('/admin/zatca/settings', {
        mode: patch.mode ?? settings.mode,
        env: patch.env ?? settings.env,
        // يُرسل الرابط فقط عند تعديله، حتى لا يمنع حفظ الطريقة أو البيئة
        ...(patch.providerUrl !== undefined ? { providerUrl: patch.providerUrl } : {}),
        ...(patch.providerKey ? { providerKey: patch.providerKey } : {}),
      });
      setSettings(next);
      setProviderKey('');
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const load = useCallback(async () => {
    try {
      const q = new URLSearchParams({ page: String(page), ...(status ? { status } : {}) });
      const [s, d] = await Promise.all([
        api<Summary>('/admin/zatca/summary'),
        api<{ total: number; rows: Doc[] }>(`/admin/zatca/documents?${q}`),
      ]);
      setSummary(s);
      setDocs(d.rows);
      setTotal(d.total);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [page, status]);
  useEffect(() => { load(); }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  async function downloadXml(d: Doc) {
    const res = await fetch(`${API_ORIGIN}/api/v1/admin/zatca/documents/${d.id}/xml`, {
      headers: { Authorization: `Bearer ${getToken()}` },
    });
    const url = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: `${d.number}.xml` });
    a.click();
    URL.revokeObjectURL(url);
  }

  const count = (k: string) => summary?.byStatus[k] ?? 0;

  return (
    <Shell
      title="الفوترة الإلكترونية (ZATCA)"
      actions={<button className="btn" onClick={() => act(() => post('/admin/zatca/run', {}))}>معالجة الآن</button>}
    >
      <ErrorBox error={error} />
      {summary && (
        <>
          {settings && (
            <div className="card">
              <h2>طريقة الإرسال</h2>
              <div className="mode-row">
                {MODES.map((m) => (
                  <label key={m.v} className={`mode ${settings.mode === m.v ? 'on' : ''}`}>
                    <input type="radio" name="mode" hidden checked={settings.mode === m.v}
                      onChange={() => saveSettings({ mode: m.v })} />
                    <strong>{m.label}</strong>
                    <span className="muted small">{m.hint}</span>
                  </label>
                ))}
              </div>

              {settings.mode === 'DIRECT' && (
                <>
                  <h3>بيئة منصة فاتورة</h3>
                  <div className="mode-row">
                    {ENVS.map((e) => (
                      <label key={e.v} className={`mode ${settings.env === e.v ? 'on' : ''}`}>
                        <input type="radio" name="env" hidden checked={settings.env === e.v}
                          onChange={() => saveSettings({ env: e.v })} />
                        <strong>{e.label}</strong>
                        <span className="muted small">{e.hint}</span>
                      </label>
                    ))}
                  </div>
                  <p className="muted small">تغيير البيئة يتطلب إعادة ربط الأجهزة في البيئة الجديدة.</p>
                </>
              )}

              {settings.mode === 'PROVIDER' && (
                <div className="fields mt">
                  <label>رابط واجهة المزوّد (API URL)
                    <input dir="ltr" defaultValue={settings.providerUrl ?? ''} placeholder="https://…"
                      onBlur={(e) => e.target.value !== (settings.providerUrl ?? '') && saveSettings({ providerUrl: e.target.value })} />
                  </label>
                  <label>مفتاح الواجهة (API Key){settings.hasProviderKey && <span className="muted small"> — محفوظ (اتركه فارغًا لإبقائه)</span>}
                    <input dir="ltr" type="password" value={providerKey} onChange={(e) => setProviderKey(e.target.value)} />
                  </label>
                  <div>
                    <button className="btn small" disabled={!providerKey} onClick={() => saveSettings({ providerKey })}>حفظ المفتاح</button>
                  </div>
                  <p className="muted small">الموصّل عام؛ عند اختيار المزوّد يُطابق مع صيغة واجهته.</p>
                </div>
              )}

              {!summary.vatNumber && (
                <div className="warn-box">لا يوجد رقم ضريبي للمنشأة — أضفه من صفحة بيانات المنشأة، وإلا ستُرفض كل الفواتير.</div>
              )}
            </div>
          )}

          {settings?.mode === 'DIRECT' && supplyUnit && (
            <div className="card mt">
              <h2>فواتير التوريد لشركات الامتياز (ضريبية قياسية)</h2>
              <p className="muted small">
                فاتورة التوريد وإشعاراتها الدائنة تُصدَّق من هيئة الزكاة قبل خروج البضاعة، ولا تُصرف الطلبات إن تعذّر التصديق.
                تحتاج وحدة إصدار واحدة للمنشأة (OTP من بوابة فاتورة ← تسجيل وحدة جديدة، نوع الفواتير: ضريبية قياسية).
                تتطلب أيضًا العنوان الوطني لكل شركة امتياز وللمستودع المورّد.
              </p>
              <div className="row">
                <span className={supplyUnit.status === 'ACTIVE' ? 'badge ok' : 'badge warn'}>
                  {{ NONE: 'غير مربوطة', COMPLIANCE: 'قيد الربط', ACTIVE: 'مفعّلة', FAILED: 'فشل الربط' }[supplyUnit.status] ?? supplyUnit.status}
                </span>
                {supplyUnit.status === 'ACTIVE' && supplyUnit.csidExpires && (
                  <span className="muted small">الشهادة صالحة حتى {new Date(supplyUnit.csidExpires).toLocaleDateString('en-GB')} · عدد المستندات: {supplyUnit.icv.toLocaleString('en-US')}</span>
                )}
                <button className="btn small" onClick={() => setOnboardingUnit(true)}>{supplyUnit.status === 'ACTIVE' ? 'إعادة الربط' : 'ربط الوحدة'}</button>
              </div>
              {supplyUnit.status !== 'ACTIVE' && (
                <div className="warn-box mt">وحدة التوريد غير مفعّلة: صرف طلبات الامتياز سيُرفض حتى يكتمل الربط.</div>
              )}
              {supplyUnit.status === 'FAILED' && supplyUnit.log.length > 0 && (
                <ul className="steps-log">
                  {supplyUnit.log.map((s, i) => (
                    <li key={i} className={s.ok ? 'ok' : 'bad'}><span>{s.ok ? '✔' : '✘'}</span> {s.step}{s.detail && <div className="muted small">{s.detail}</div>}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {settings?.mode === 'DIRECT' && (
            <div className="card mt">
              <h2>ربط أجهزة الكاشير بمنصة فاتورة</h2>
              <p className="muted small">
                كل جهاز كاشير وحدة إصدار مستقلة (EGS) لها شهادة خاصة. للحصول على OTP: بوابة فاتورة ← تسجيل وحدة جديدة.
                في بوابة المطورين استخدم 123345.
              </p>
              {devices.some((d) => d.certExpiry) && (
                <div className="warn-box">
                  <strong>شهادات أجهزة تحتاج تجديدًا:</strong>
                  <ul className="cert-list">
                    {devices.filter((d) => d.certExpiry).map((d) => (
                      <li key={d.id}><strong>{d.name}</strong> ({d.branch.name}): {d.certExpiry!.text}</li>
                    ))}
                  </ul>
                </div>
              )}
              <table>
                <thead><tr><th>الجهاز</th><th>الحالة</th><th>البيئة</th><th>الشهادة حتى</th><th>آخر فاتورة</th><th>معلّقة</th><th></th></tr></thead>
                <tbody>
                  {devices.map((d) => {
                    const st = DEVICE_STATUS[d.zatcaStatus] ?? DEVICE_STATUS.NONE;
                    const envMismatch = d.zatcaStatus === 'ACTIVE' && d.zatcaEnv !== settings.env;
                    return (
                      <tr key={d.id}>
                        <td><strong>{d.name}</strong><div className="muted small">{d.branch.name}</div></td>
                        <td><span className={`badge ${st.cls}`}>{st.label}</span>
                          {envMismatch && <div className="warn-text small">مربوط ببيئة أخرى</div>}</td>
                        <td className="small">{ENVS.find((e) => e.v === d.zatcaEnv)?.label ?? '—'}</td>
                        <td className="small">
                          {d.zatcaCsidExpires ? d.zatcaCsidExpires.slice(0, 10) : '—'}
                          {d.certExpiry && (
                            <div className={d.certExpiry.level === 'soon' ? 'warn-text small' : 'danger-text small'}>
                              {d.certExpiry.level === 'expired' ? 'منتهية' : `باقي ${arDays(d.certExpiry.days)}`}
                            </div>
                          )}
                        </td>
                        <td className="small">{d.invoiceCounter}</td>
                        <td className="small">{d.pendingDocuments}</td>
                        <td>
                          <button className="btn small" onClick={() => setOnboarding(d)}>
                            {d.zatcaStatus === 'ACTIVE' && !envMismatch ? 'إعادة الربط' : 'ربط'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {!devices.length && <tr><td colSpan={7} className="muted">لا توجد أجهزة كاشير نشطة</td></tr>}
                </tbody>
              </table>
            </div>
          )}

          <section className="kpis mt">
            <Kpi label="فواتير" value={summary.byType.INVOICE ?? 0} />
            <Kpi label="إشعارات دائنة" value={summary.byType.CREDIT_NOTE ?? 0} />
            <Kpi label="مقبولة" value={count('REPORTED') + count('WARNING')} />
            <Kpi label="بانتظار الإرسال" value={count('PENDING')} />
            <Kpi label="مرفوضة / فشل" value={count('REJECTED') + count('FAILED')} warn={count('REJECTED') + count('FAILED') > 0} />
          </section>
        </>
      )}

      <div className="toolbar mt">
        <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">كل الحالات</option>
          {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        <span className="muted small">{total} مستند</span>
      </div>

      <div className="card">
        <table>
          <thead>
            <tr><th>الرقم</th><th>النوع</th><th>الطلب</th><th>الفرع / الجهاز</th><th>الإجمالي</th><th>الضريبة</th><th>التاريخ</th><th>الحالة</th><th></th></tr>
          </thead>
          <tbody>
            {docs.map((d) => {
              const st = STATUS[d.status] ?? { label: d.status, cls: '' };
              const notes = [...(d.response?.errors ?? []), ...(d.response?.warnings ?? [])];
              return (
                <Fragment key={d.id}>
                  <tr>
                    <td dir="ltr"><code>{d.number}</code></td>
                    <td>{d.type === 'INVOICE' ? 'فاتورة' : 'إشعار دائن'}</td>
                    <td>#{d.order.orderNumber}</td>
                    <td className="small">{d.branch.name}<div className="muted">{d.device.name}</div></td>
                    <td>{sar(d.total)}</td>
                    <td>{sar(d.vatAmount)}</td>
                    <td className="small">{new Date(d.issuedAt).toLocaleString('en-GB')}</td>
                    <td>
                      <span className={`badge ${st.cls}`}>{st.label}</span>
                      {(notes.length > 0 || d.lastError) && (
                        <button className="btn ghost small" onClick={() => setOpen(open === d.id ? null : d.id)}>التفاصيل</button>
                      )}
                    </td>
                    <td className="row-actions">
                      <button className="btn ghost small" onClick={() => downloadXml(d)}>XML</button>
                      {['REJECTED', 'FAILED', 'WARNING'].includes(d.status) && (
                        <button className="btn ghost small" onClick={() => act(() => post(`/admin/zatca/documents/${d.id}/retry`, {}))}>إعادة</button>
                      )}
                    </td>
                  </tr>
                  {open === d.id && (
                    <tr className="detail-row">
                      <td colSpan={9}>
                        {d.lastError && <div className="error-box">{d.lastError}</div>}
                        <ul>{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
                        {d.response?.simulated && <p className="muted small">نتيجة محاكاة محلية — لم يُرسل للمنصة.</p>}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {!docs.length && <tr><td colSpan={9} className="muted">لا توجد مستندات بعد — تُصدر تلقائيًا مع كل طلب مدفوع</td></tr>}
          </tbody>
        </table>
        {total > 50 && (
          <div className="pager">
            <button className="btn small" disabled={page === 1} onClick={() => setPage(page - 1)}>السابق</button>
            <span className="small">صفحة {page} من {Math.ceil(total / 50)}</span>
            <button className="btn small" disabled={page * 50 >= total} onClick={() => setPage(page + 1)}>التالي</button>
          </div>
        )}
      </div>
      {onboarding && settings && (
        <OnboardModal
          title={`ربط ${onboarding.name}`}
          endpoint={`/admin/zatca/devices/${onboarding.id}/onboard`}
          intro="سيُنشأ مفتاح وطلب شهادة للجهاز، ثم تُجرى فحوصات المطابقة الثلاثة (فاتورة، إشعار دائن، إشعار مدين)، ثم تُطلب شهادة الإنتاج. بعدها تُوقَّع فواتير هذا الجهاز وتُرسل تلقائيًا."
          envLabel={ENVS.find((e) => e.v === settings.env)?.label ?? settings.env}
          onClose={() => { setOnboarding(null); loadSettings(); load(); }}
        />
      )}
      {onboardingUnit && settings && (
        <OnboardModal
          title="ربط وحدة فواتير التوريد"
          endpoint="/admin/zatca/supply-unit/onboard"
          intro="سيُنشأ مفتاح الوحدة على الخادم وتُطلب شهادتها، ثم تُجرى فحوصات المطابقة (فاتورة، إشعار دائن، إشعار مدين قياسية)، ثم تُطلب شهادة الإنتاج. بعدها تُصدَّق فواتير التوريد من الهيئة تلقائيًا عند الصرف."
          envLabel={ENVS.find((e) => e.v === settings.env)?.label ?? settings.env}
          onClose={() => { setOnboardingUnit(false); loadSettings(); }}
        />
      )}
    </Shell>
  );
}

interface SupplyUnit {
  mode: string; env: string; status: 'NONE' | 'COMPLIANCE' | 'ACTIVE' | 'FAILED'; csidExpires: string | null; onboardedAt: string | null;
  icv: number; log: { step: string; ok: boolean; detail?: string }[]; enforced: boolean;
}

function OnboardModal({ title, endpoint, intro, envLabel, onClose }: { title: string; endpoint: string; intro: string; envLabel: string; onClose: () => void }) {
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ status: string; log: { step: string; ok: boolean; detail?: string }[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      setResult(await post<{ status: string; log: { step: string; ok: boolean; detail?: string }[] }>(endpoint, { otp }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`${title} — ${envLabel}`} onClose={onClose}
      footer={result
        ? <button className="btn primary" onClick={onClose}>إغلاق</button>
        : <>
            <ErrorBox error={error} />
            <button className="btn" onClick={onClose}>إلغاء</button>
            <button className="btn primary" disabled={busy || otp.length !== 6} onClick={run}>{busy ? 'جارٍ الربط… (حتى دقيقة)' : 'ربط'}</button>
          </>}>
      {!result ? (
        <div className="fields">
          <p className="muted small">{intro}</p>
          <label>رمز OTP (6 أرقام)
            <input dir="ltr" inputMode="numeric" maxLength={6} value={otp} autoFocus
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))} />
          </label>
        </div>
      ) : (
        <>
          <div className={result.status === 'ACTIVE' ? 'ok-box' : 'error-box'}>
            {result.status === 'ACTIVE' ? 'تم الربط بنجاح' : 'لم يكتمل الربط'}
          </div>
          <ul className="steps-log">
            {result.log.map((s, i) => (
              <li key={i} className={s.ok ? 'ok' : 'bad'}>
                <span>{s.ok ? '✔' : '✘'}</span> {s.step}
                {s.detail && <div className="muted small">{s.detail}</div>}
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}

function Kpi({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  return (
    <div className={`kpi ${warn ? 'warn' : ''}`}>
      <div className="muted small">{label}</div>
      <div className="kpi-value">{value.toLocaleString('en-US')}</div>
    </div>
  );
}
