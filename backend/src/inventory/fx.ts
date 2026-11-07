/**
 * حساب عشري دقيق بفاصلة ثابتة (6 خانات) باستخدام BigInt — بدون أخطاء الأعداد العشرية العائمة.
 * كل القيم المالية بالهللة، والكميات بالوحدة الأساسية.
 */
/** أي قيمة رقمية: Fx أو رقم أو نص أو Decimal من قاعدة البيانات */
export type FxLike = Fx | number | string | bigint | { toString(): string } | null | undefined;

const SCALE = 1_000_000n;
const DIGITS = 6;

export class Fx {
  private constructor(readonly raw: bigint) {}

  static readonly ZERO = new Fx(0n);

  static of(v: FxLike): Fx {
    if (v instanceof Fx) return v;
    if (v == null) return Fx.ZERO;
    if (typeof v === 'bigint') return new Fx(v * SCALE);
    const s = typeof v === 'number' ? v.toFixed(DIGITS) : v.toString().trim();
    const m = /^(-)?(\d*)(?:\.(\d*))?$/.exec(s);
    if (!m) throw new Error(`رقم غير صالح: ${s}`);
    const [, neg, int = '', frac = ''] = m;
    // تقريب نصف للأعلى عند أكثر من 6 خانات
    const f = (frac + '0000000').slice(0, DIGITS + 1);
    let raw = BigInt(int || '0') * SCALE + BigInt(f.slice(0, DIGITS));
    if (Number(f[DIGITS]) >= 5) raw += 1n;
    return new Fx(neg ? -raw : raw);
  }

  add(o: FxLike): Fx { return new Fx(this.raw + Fx.of(o).raw); }
  sub(o: FxLike): Fx { return new Fx(this.raw - Fx.of(o).raw); }
  neg(): Fx { return new Fx(-this.raw); }
  abs(): Fx { return this.raw < 0n ? this.neg() : this; }

  mul(o: FxLike): Fx {
    return new Fx(divRound(this.raw * Fx.of(o).raw, SCALE));
  }

  div(o: FxLike): Fx {
    const d = Fx.of(o).raw;
    if (d === 0n) throw new Error('قسمة على صفر');
    return new Fx(divRound(this.raw * SCALE, d));
  }

  cmp(o: FxLike): number {
    const r = Fx.of(o).raw;
    return this.raw < r ? -1 : this.raw > r ? 1 : 0;
  }
  isZero() { return this.raw === 0n; }
  isNeg() { return this.raw < 0n; }
  isPos() { return this.raw > 0n; }
  min(o: Fx): Fx { return this.cmp(o) <= 0 ? this : o; }
  max(o: Fx): Fx { return this.cmp(o) >= 0 ? this : o; }

  /** تقريب لعدد صحيح (هللة) نصف للأعلى بعيدًا عن الصفر */
  round(): number { return Number(divRound(this.raw, SCALE)); }
  /** تقريب لعدد خانات محدد */
  toFixed(digits = DIGITS): string {
    const factor = 10n ** BigInt(DIGITS - digits);
    const r = divRound(this.raw, factor);
    const neg = r < 0n;
    const a = neg ? -r : r;
    const base = 10n ** BigInt(digits);
    const int = a / base;
    const frac = (a % base).toString().padStart(digits, '0');
    return `${neg ? '-' : ''}${int}${digits ? '.' + frac : ''}`;
  }
  toString() { return this.toFixed(DIGITS); }
  toNumber() { return Number(this.raw) / Number(SCALE); }
}

/** قسمة صحيحة مع تقريب نصف بعيدًا عن الصفر */
function divRound(a: bigint, b: bigint): bigint {
  const neg = (a < 0n) !== (b < 0n);
  const aa = a < 0n ? -a : a;
  const bb = b < 0n ? -b : b;
  const q = (aa * 2n + bb) / (bb * 2n);
  return neg ? -q : q;
}

/**
 * توزيع مبلغ صحيح (هللة) على أسطر بنسبة أوزانها، بحيث يساوي المجموع المبلغ تمامًا
 * (طريقة الباقي الأكبر).
 */
export function allocate(amount: number, weights: number[]): number[] {
  const total = weights.reduce((a, b) => a + b, 0);
  if (!amount || !total) return weights.map(() => 0);
  const exact = weights.map((w) => (amount * w) / total);
  const floors = exact.map((x) => Math.floor(x));
  let rest = amount - floors.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (rest <= 0) break;
    floors[i]++;
    rest--;
  }
  return floors;
}
