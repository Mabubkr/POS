/** عناصر ثلاثية الأبعاد عايمة (صور WebP شفافة في public/landing): عملة وبطاقة دفع وجهاز نقاط بيع */

// رقم العملة المستخدمة لكل موضع (c1..c8 في التنسيق) ضمن coin1..coin8
const COIN_FILE: Record<string, number> = { c1: 6, c2: 7, c3: 3, c4: 1, c5: 2, c6: 5, c7: 8, c8: 4 };

export function Coin({ className = '' }: { className?: string }) {
  const k = /\bc[1-8]\b/.exec(className)?.[0] ?? 'c1';
  return <img className={`lp-art ${className}`} src={`/landing/coin${COIN_FILE[k]}.webp`} alt="" aria-hidden decoding="async" />;
}

export function PayCard({ className = '' }: { className?: string }) {
  return <img className={`lp-art ${className}`} src="/landing/card.webp" alt="" aria-hidden decoding="async" />;
}

export function PosTerminal({ className = '' }: { className?: string }) {
  return <img className={`lp-art ${className}`} src="/landing/terminal.webp" alt="" aria-hidden decoding="async" />;
}

export function Sparkle({ className = '' }: { className?: string }) {
  return (
    <svg className={`lp-art ${className}`} viewBox="0 0 24 24" aria-hidden>
      <path d="M12 0c1 7 5 11 12 12-7 1-11 5-12 12-1-7-5-11-12-12C7 11 11 7 12 0z" fill="#fde68a" />
    </svg>
  );
}
