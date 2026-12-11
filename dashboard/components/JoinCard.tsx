'use client';

import { CSSProperties, FormEvent, useRef, useState } from 'react';
import { API, imageSrc } from '../lib/api';
import './join.css';

export interface JoinInfo {
  name: string; nameEn?: string | null; logoUrl: string | null;
  color: string | null; dark: boolean; coverUrl: string | null;
  title: string | null; subtitle: string | null; perks: string[];
}

export const DEFAULT_JOIN_COLOR = '#0F6B4C';
const arabicDigits = (s: string) => s.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));

/**
 * بطاقة انضمام العميل لبرنامج الولاء. تُستخدم في الصفحة العامة وفي معاينة لوحة التحكم
 * (preview: لا ترسل شيئًا). لا تعرض أي بيانات عن العميل بعد التسجيل.
 */
export default function JoinCard({ info, code, preview = false }: { info: JoinInfo; code?: string; preview?: boolean }) {
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [consent, setConsent] = useState(false);
  const [website, setWebsite] = useState(''); // فخ الروبوتات
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const openedAt = useRef(Date.now());

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (preview) return;
    setError(null);
    setBusy(true);
    try {
      const r = await fetch(`${API}/public/loyalty/${encodeURIComponent(code ?? '')}/join`, {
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

  const title = info.title?.trim() || 'انضم لبرنامج الولاء';
  const subtitle = info.subtitle?.trim() || 'اجمع نقاطًا على كل طلب، تصلح في كل فروعنا.';
  const style = { '--jn': info.color || DEFAULT_JOIN_COLOR } as CSSProperties;
  const cover = info.coverUrl ? { backgroundImage: `url(${imageSrc(info.coverUrl)})` } : undefined;

  return (
    <div className={`jn ${info.dark ? 'jn-dark' : ''}`} style={style} dir="rtl" lang="ar">
      <div className="jn-cover" style={cover} />
      <div className="jn-sheet">
        <div className="jn-box">
          <div className="jn-logo">{info.logoUrl ? <img src={imageSrc(info.logoUrl) ?? undefined} alt="" /> : info.name.slice(0, 1)}</div>
          {done ? (
            <>
              <div className="jn-ok" aria-hidden>✓</div>
              <h1>أهلًا بك في {info.name}</h1>
              <p className="jn-sub">تم تسجيلك. اذكر رقم جوالك عند الدفع لتجمع نقاطك على كل طلب.</p>
            </>
          ) : (
            <form onSubmit={submit}>
              <div>
                <h1>{title}</h1>
                <p className="jn-sub" style={{ marginBottom: 0 }}>{subtitle}</p>
              </div>
              {info.perks.length > 0 && <ul className="jn-perks">{info.perks.map((p, i) => <li key={i}>{p}</li>)}</ul>}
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
              <input className="jn-hp" tabIndex={-1} autoComplete="off" aria-hidden value={website} onChange={(e) => setWebsite(e.target.value)} />
              {error && <p className="jn-err" role="alert">{error}</p>}
              <button className="jn-btn" type="submit" disabled={busy || (!preview && !phone.trim())}>{busy ? 'جارٍ التسجيل…' : 'انضمام'}</button>
            </form>
          )}
        </div>
        <div className="jn-foot">برنامج الولاء بواسطة زمام</div>
      </div>
    </div>
  );
}
