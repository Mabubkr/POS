'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import JoinCard, { JoinInfo } from '../../components/JoinCard';
import { API } from '../../lib/api';

/** صفحة تسجيل العميل في برنامج الولاء (يصلها بمسح QR). بلا تسجيل دخول ولا تطبيق. */
function JoinView() {
  const code = useSearchParams().get('c') ?? '';
  const [info, setInfo] = useState<JoinInfo | null>(null);
  const [bad, setBad] = useState(false);

  useEffect(() => {
    document.title = 'برنامج الولاء';
    if (!code) { setBad(true); return; }
    fetch(`${API}/public/loyalty/${encodeURIComponent(code)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setInfo)
      .catch(() => setBad(true));
  }, [code]);

  if (info) return <JoinCard info={info} code={code} />;
  return (
    <main dir="rtl" style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, textAlign: 'center', color: '#6B6F76', background: '#F4F2EE' }}>
      {bad ? <div><h1 style={{ color: '#17181A', fontSize: 22 }}>الرابط غير صالح</h1><p>برنامج الولاء غير مفعّل لهذا الرابط، اسأل الموظف عن رمز جديد.</p></div> : <p>جارٍ التحميل…</p>}
    </main>
  );
}

export default function JoinPage() {
  return <Suspense fallback={null}><JoinView /></Suspense>;
}
