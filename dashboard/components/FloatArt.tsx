/** عناصر توضيحية عايمة (SVG خفيفة بلا صور خارجية): عملة وبطاقة دفع وجهاز نقاط بيع، لروح «نقاط البيع» في الصفحة التعريفية */

export function Coin({ className = '' }: { className?: string }) {
  return (
    <svg className={`lp-art ${className}`} viewBox="0 0 80 80" aria-hidden>
      <defs>
        <linearGradient id="lpCoinA" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fde68a" /><stop offset=".5" stopColor="#fbbf24" /><stop offset="1" stopColor="#b45309" />
        </linearGradient>
        <linearGradient id="lpCoinB" x1="1" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fef3c7" /><stop offset="1" stopColor="#f59e0b" />
        </linearGradient>
      </defs>
      <circle cx="40" cy="40" r="37" fill="url(#lpCoinA)" />
      <circle cx="40" cy="40" r="29" fill="url(#lpCoinB)" stroke="#b45309" strokeOpacity=".35" strokeWidth="2" />
      <path d="M31 29h18l-14 22h14" fill="none" stroke="#92400e" strokeWidth="5.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M16 24a28 28 0 0 1 20-14" fill="none" stroke="#fff" strokeOpacity=".7" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function PayCard({ className = '' }: { className?: string }) {
  return (
    <svg className={`lp-art ${className}`} viewBox="0 0 170 108" aria-hidden>
      <defs>
        <linearGradient id="lpCard" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#8b5cf6" /><stop offset=".55" stopColor="#5b21b6" /><stop offset="1" stopColor="#2e1065" />
        </linearGradient>
      </defs>
      <rect width="170" height="108" rx="14" fill="url(#lpCard)" />
      <rect width="170" height="108" rx="14" fill="none" stroke="#fff" strokeOpacity=".28" />
      <path d="M0 70c40-30 80 18 170-14v52a14 14 0 0 1-14 14H14A14 14 0 0 1 0 108z" fill="#fff" fillOpacity=".07" />
      <rect x="18" y="26" width="30" height="23" rx="5" fill="#fbbf24" />
      <path d="M18 37.5h30M33 26v23" stroke="#b45309" strokeOpacity=".55" strokeWidth="1.5" />
      <rect x="18" y="64" width="84" height="6" rx="3" fill="#fff" fillOpacity=".55" />
      <rect x="18" y="78" width="52" height="6" rx="3" fill="#fff" fillOpacity=".3" />
      <circle cx="136" cy="82" r="11" fill="#ef4444" fillOpacity=".9" />
      <circle cx="148" cy="82" r="11" fill="#f59e0b" fillOpacity=".9" />
    </svg>
  );
}

export function PosTerminal({ className = '' }: { className?: string }) {
  const keys: [number, number, string][] = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) keys.push([44 + c * 26, 118 + r * 34 / 1.5, '#c4b5fd']);
  const colors = ['#fbbf24', '#34d399', '#f87171'];
  return (
    <svg className={`lp-art ${className}`} viewBox="0 0 170 240" aria-hidden>
      <defs>
        <linearGradient id="lpPosBody" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#6d3fd0" /><stop offset="1" stopColor="#24104f" />
        </linearGradient>
        <linearGradient id="lpPosScr" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ecfdf5" /><stop offset="1" stopColor="#bbf7d0" />
        </linearGradient>
      </defs>
      <path d="M52 8h72a4 4 0 0 1 4 4v50H48V12a4 4 0 0 1 4-4z" fill="#fff" />
      <path d="M58 20h56M58 30h40M58 40h50M58 50h30" stroke="#c4b5fd" strokeWidth="3" strokeLinecap="round" />
      <rect x="14" y="58" width="142" height="172" rx="22" fill="url(#lpPosBody)" />
      <rect x="14" y="58" width="142" height="172" rx="22" fill="none" stroke="#fff" strokeOpacity=".3" strokeWidth="1.5" />
      <rect x="24" y="68" width="122" height="38" rx="9" fill="#150a33" />
      <rect x="28" y="72" width="114" height="30" rx="6" fill="url(#lpPosScr)" />
      <path d="M70 87l9 9 20-20" fill="none" stroke="#16a34a" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
      {keys.map(([x, y, f], i) => (
        <rect key={i} x={x - 9} y={y} width="22" height="16" rx="5" fill={i >= 9 ? colors[i - 9] : f} fillOpacity={i >= 9 ? 1 : 0.85} />
      ))}
      <path d="M26 66c20-8 70-10 118-2" stroke="#fff" strokeOpacity=".35" strokeWidth="2" fill="none" strokeLinecap="round" />
    </svg>
  );
}

export function Sparkle({ className = '' }: { className?: string }) {
  return (
    <svg className={`lp-art ${className}`} viewBox="0 0 24 24" aria-hidden>
      <path d="M12 0c1 7 5 11 12 12-7 1-11 5-12 12-1-7-5-11-12-12C7 11 11 7 12 0z" fill="#fde68a" />
    </svg>
  );
}
