'use client';

/**
 * التحقق الثنائي: إعداد التطبيق (رمز QR + أول رمز + رموز الاسترداد) وخطوة الرمز عند الدخول.
 * يُستعمل في «حسابي» بلوحة المنشأة وفي لوحة المنصة؛ الفرق في دالة الطلب والمسار فقط.
 */
import { FormEvent, useState } from 'react';
import { ErrorBox } from './Shell';
import { qrSvg } from '../lib/qr';

type Post = <T>(path: string, body: unknown) => Promise<T>;

/** خانة رمز من 6 أرقام (أو رمز استرداد) */
function CodeInput({ value, onChange, recovery, autoFocus }: { value: string; onChange: (v: string) => void; recovery?: boolean; autoFocus?: boolean }) {
  return recovery ? (
    <input dir="ltr" className="mono code-input" placeholder="XXXXX-XXXXX" maxLength={11} autoFocus={autoFocus}
      value={value} onChange={(e) => onChange(e.target.value.toUpperCase())} autoComplete="one-time-code" />
  ) : (
    <input dir="ltr" className="mono code-input" inputMode="numeric" placeholder="000000" maxLength={6} autoFocus={autoFocus}
      value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))} autoComplete="one-time-code" />
  );
}

/** الخطوة الثانية في صفحة الدخول */
export function TwoFactorStep({ onSubmit, onBack, busy, error }: {
  onSubmit: (code: string) => void; onBack: () => void; busy: boolean; error: string | null;
}) {
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const ready = recovery ? code.replace(/[^A-Z0-9]/g, '').length === 10 : code.length === 6;
  return (
    <>
      <h1>التحقق الثنائي</h1>
      <p className="muted">
        {recovery ? 'أدخل أحد رموز الاسترداد التي حفظتها عند التفعيل. كل رمز يُستعمل مرة واحدة.' : 'افتح تطبيق المصادقة على جوالك وأدخل الرمز الظاهر لحسابك.'}
      </p>
      <label>{recovery ? 'رمز الاسترداد' : 'رمز التحقق (6 أرقام)'}
        <CodeInput value={code} onChange={setCode} recovery={recovery} autoFocus />
      </label>
      <ErrorBox error={error} />
      <button className="btn primary" disabled={busy || !ready} onClick={(e) => { e.preventDefault(); onSubmit(code); }}>
        {busy ? 'جارٍ التحقق…' : 'تحقق ودخول'}
      </button>
      <div className="row-between small">
        <button type="button" className="link-btn" onClick={() => { setRecovery(!recovery); setCode(''); }}>
          {recovery ? 'استخدم رمز التطبيق' : 'فقدت جوالك؟ استخدم رمز استرداد'}
        </button>
        <button type="button" className="link-btn" onClick={onBack}>رجوع</button>
      </div>
    </>
  );
}

/** إعداد التحقق: زر البدء ← QR والسر ← أول رمز ← رموز الاسترداد */
export function TwoFactorSetup({ post, base, account, onEnabled }: {
  post: Post; base: string; account: string;
  /** بعد التفعيل: رمز الدخول الجديد (الجلسات الأخرى انتهت) */
  onEnabled: (token: string) => void;
}) {
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  async function run<T>(fn: () => Promise<T>) {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function enable(e: FormEvent) {
    e.preventDefault();
    const r = await run(() => post<{ token: string; recoveryCodes: string[] }>(`${base}/enable`, { code }));
    if (r) {
      setCodes(r.recoveryCodes);
      setToken(r.token);
    }
  }

  const text = codes ? `رموز استرداد التحقق الثنائي — ${account}\n${codes.join('\n')}\n` : '';
  function download() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    a.download = 'recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  if (codes) {
    return (
      <div className="fields">
        <div className="ok-box"><strong>تم تفعيل التحقق الثنائي.</strong> احفظ رموز الاسترداد الآن في مكان آمن: تدخل بها إن فقدت جوالك، وكل رمز مرة واحدة، ولن تظهر مرة أخرى.</div>
        <ol className="recovery-codes" dir="ltr">{codes.map((c) => <li key={c} className="mono">{c}</li>)}</ol>
        <div className="row-inline">
          <button type="button" className="btn small" onClick={() => navigator.clipboard?.writeText(text).then(() => setCopied(true)).catch(() => undefined)}>{copied ? 'نُسخت ✓' : 'نسخ'}</button>
          <button type="button" className="btn small" onClick={download}>تنزيل ملف</button>
        </div>
        <div><button type="button" className="btn primary" onClick={() => onEnabled(token!)}>حفظتها — متابعة</button></div>
      </div>
    );
  }

  if (!setup) {
    return (
      <div className="fields">
        <p className="muted" style={{ margin: 0 }}>
          بعد كلمة المرور يُطلب رمز من تطبيق على جوالك، مثل <bdi>Google Authenticator</bdi> أو <bdi>Microsoft Authenticator</bdi>، فلا تكفي كلمة المرور وحدها لمن عرفها.
        </p>
        <ErrorBox error={error} />
        <div>
          <button type="button" className="btn primary" disabled={busy}
            onClick={async () => { const r = await run(() => post<{ secret: string; uri: string }>(`${base}/setup`, {})); if (r) setSetup(r); }}>
            إعداد التحقق الثنائي
          </button>
        </div>
      </div>
    );
  }

  return (
    <form className="fields" onSubmit={enable}>
      <ol className="steps-list">
        <li>افتح تطبيق المصادقة واختر «إضافة حساب» ثم امسح الرمز:</li>
      </ol>
      <div className="tfa-qr" aria-label="رمز QR لإضافة الحساب" dangerouslySetInnerHTML={{ __html: qrSvg(setup.uri, { size: 180 }) }} />
      <p className="muted small" style={{ margin: 0 }}>
        لا تستطيع المسح؟ أدخل هذا المفتاح يدويًا: <span className="mono" dir="ltr">{setup.secret.match(/.{1,4}/g)!.join(' ')}</span>
      </p>
      <ol className="steps-list" start={2}>
        <li>أدخل الرمز المكوّن من 6 أرقام الظاهر في التطبيق:</li>
      </ol>
      <CodeInput value={code} onChange={setCode} autoFocus />
      <ErrorBox error={error} />
      <div><button className="btn primary" disabled={busy || code.length !== 6}>{busy ? 'جارٍ التحقق…' : 'تفعيل'}</button></div>
    </form>
  );
}
