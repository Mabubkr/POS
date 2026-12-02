'use client';

import { useEffect } from 'react';

/** الرابط القديم لدخول المنصة: الدخول الآن من صفحة واحدة للجميع */
export default function PlatformLogin() {
  useEffect(() => { window.location.replace('/login'); }, []);
  return <div className="login-wrap"><p className="muted">جارٍ التحويل إلى صفحة الدخول…</p></div>;
}
