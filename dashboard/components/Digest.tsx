'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, canAny, getSession, hasFeature } from '../lib/api';

export interface DigestData { day: string; generatedAt: string; lines: { tone: 'good' | 'bad' | 'info'; text: string; link?: string }[] }

const ICON = { good: '▲', bad: '●', info: '•' } as const;

/** الملخص اليومي الذكي: أبرز ما تغيّر أمس وما يحتاج انتباهًا (يظهر في لوحة القيادة وصفحة التحليلات) */
export default function Digest({ compact }: { compact?: boolean }) {
  const [d, setD] = useState<DigestData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const s = getSession();
  const allowed = hasFeature(s, 'insights') && canAny(s, ['insights.view']);
  useEffect(() => {
    if (!allowed) return;
    api<DigestData>('/admin/insights/digest').then(setD).catch((e) => setError(e.message));
  }, [allowed]);
  if (!allowed || (compact && (error || !d))) return null;

  return (
    <section className="card digest">
      <div className="card-head">
        <div>
          <h3 style={{ margin: 0 }}>الملخص الذكي</h3>
          <div className="small faint">ليوم العمل {d?.day ?? '…'} · يُحدَّث كل 30 دقيقة</div>
        </div>
        {compact && <Link href="/insights" className="btn small ghost">التحليلات الذكية</Link>}
      </div>
      {error && <p className="neg small">{error}</p>}
      {!d && !error && <p className="muted small">جارٍ التحليل…</p>}
      {d && (
        <ul className="digest-lines">
          {d.lines.map((l, i) => (
            <li key={i} className={`t-${l.tone}`}>
              <span className="dot" aria-hidden>{ICON[l.tone]}</span>
              <span>{l.text}{l.link && <> <Link href={l.link} className="small">التفاصيل</Link></>}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
