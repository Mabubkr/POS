'use client';

import { useSearchParams } from 'next/navigation';
import { FormEvent, Suspense, useEffect, useRef, useState } from 'react';
import { API, imageSrc } from '../../lib/api';

interface Info { name: string; nameEn: string | null; logoUrl: string | null }

const arabicDigits = (s: string) => s.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));

/**
 * صفحة تسجيل العميل في برنامج الولاء (يصلها بمسح QR). بلا تسجيل دخول ولا تطبيق.
 * لا تعرض أي بيانات عن العميل بعد التسجيل، حتى لا يُستخرج منها شيء عن جوال غيره.
 */
function JoinView() {
  const code = useSearchParams().get('c') ?? '';
  const [info, setInfo] = useState<Info | null>(null);
  const [bad, setBad] = useState(false);
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [consent, setConsent] = useState(false);
  const [website, setWebsite] = useState(''); // فخ الروبوتات: مخفي
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const openedAt = useRef(Date.now());

  useEffect(() => {
    document.title = 'برنامج الولاء';
    if (!code) { setBad(true); return; }
    fetch(`${API}/public/loyalty/${encodeURIComponent(code)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setInfo)
      .catch(() => setBad(true));
  }, [code]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const r = await fetch(`${API}/public/loyalty/${encodeURIComponent(code)}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: arabicDigits(phone).trim(), name: name.trim() || undefined, marketingConsent: consent, website, openedAt: openedAt.current }),
      });
      if (r.ok) setDone(true);
      else {
        const j = await r.json().catch(() => null);
        setError(typeof j?.message === 'string' ? j.message : Array.isArray(j?.message) ? j.message[0] : 'تعذّر التسجيل، حاول مرة أخرى');
      }
    } catch {
      setError('تعذّر الاتصال، تحقق من الإنترنت وحاول مرة أخرى');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="jn" dir="rtl" lang="ar">
      <style>{CSS}</style>
      <div className="jn-card">
        {bad ? (
          <>
            <h1>الرابط غير صالح</h1>
            <p className="jn-sub">برنامج الولاء غير مفعّل لهذا الرابط، اسأل الموظف عن رمز جديد.</p>
          </>
        ) : !info ? (
          <p className="jn-sub">جارٍ التحميل…</p>
        ) : done ? (
          <>
            <div className="jn-ok" aria-hidden>✓</div>
            <h1>تم تسجيلك</h1>
            <p className="jn-sub">من الآن، اذكر رقم جوالك عند الدفع في {info.name} لتجمع نقاطك على كل طلب.</p>
          </>
        ) : (
          <form onSubmit={submit}>
            {info.logoUrl && <img className="jn-logo" src={imageSrc(info.logoUrl) ?? undefined} alt="" />}
            <h1>انضم لبرنامج الولاء</h1>
            <p className="jn-sub">{info.name} — اجمع نقاطًا على كل طلب، تصلح في كل الفروع.</p>
            <label>
              رقم الجوال
              <input inputMode="tel" autoComplete="tel" dir="ltr" placeholder="05xxxxxxxx" required value={phone} onChange={(e) => setPhone(e.target.value)} />
            </label>
            <label>
              الاسم <span className="jn-opt">(اختياري)</span>
              <input autoComplete="name" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="jn-check">
              <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
              أوافق على استلام العروض والإشعارات من {info.name}، ويمكنني إيقافها في أي وقت.
            </label>
            {/* حقل مخفي لا يراه إنسان */}
            <input className="jn-hp" tabIndex={-1} autoComplete="off" aria-hidden value={website} onChange={(e) => setWebsite(e.target.value)} />
            {error && <p className="jn-err" role="alert">{error}</p>}
            <button type="submit" disabled={busy || !phone.trim()}>{busy ? 'جارٍ التسجيل…' : 'تسجيل'}</button>
          </form>
        )}
      </div>
    </main>
  );
}

export default function JoinPage() {
  return <Suspense fallback={null}><JoinView /></Suspense>;
}

const CSS = `
.jn{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;background:#F6F4F0;color:#17181A;font-size:16px}
.jn-card{width:100%;max-width:420px;background:#fff;border-radius:20px;padding:28px 22px;box-shadow:0 1px 2px rgba(0,0,0,.04),0 12px 32px rgba(20,20,20,.08);text-align:center}
.jn-card form{display:flex;flex-direction:column;gap:14px;text-align:right}
.jn h1{margin:0 0 4px;font-size:22px;text-align:center}
.jn-sub{margin:0 0 10px;color:#6B6F76;text-align:center;line-height:1.7}
.jn-logo{display:block;margin:0 auto 10px;max-width:96px;max-height:96px;border-radius:16px;object-fit:contain}
.jn label{display:flex;flex-direction:column;gap:6px;font-weight:600;font-size:14px}
.jn-opt{font-weight:400;color:#6B6F76}
.jn input:not([type=checkbox]){font:inherit;padding:13px 14px;border:1px solid rgba(20,20,20,.15);border-radius:12px;background:#fff;color:inherit}
.jn input:focus-visible{outline:2px solid #0F6B4C;outline-offset:1px}
.jn-check{flex-direction:row!important;align-items:flex-start;gap:10px!important;font-weight:400!important;line-height:1.6;color:#3b3e43}
.jn-check input{margin-top:5px;width:18px;height:18px;flex:none}
.jn-hp{position:absolute;left:-9999px;width:1px;height:1px;opacity:0}
.jn-err{margin:0;color:#B3261E;font-size:14px}
.jn button{font:inherit;font-weight:700;padding:14px;border:0;border-radius:12px;background:#0F6B4C;color:#fff;cursor:pointer}
.jn button:disabled{opacity:.55;cursor:default}
.jn-ok{width:64px;height:64px;margin:0 auto 12px;border-radius:50%;background:#E3F3EB;color:#0F6B4C;display:flex;align-items:center;justify-content:center;font-size:34px}
`;
