import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'crypto';

// ───── كلمات مرور لوحة التحكم: scrypt مع ملح عشوائي ─────

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  const [algo, salt, hash] = stored.split('$');
  if (algo !== 'scrypt' || !salt || !hash) return false;
  const given = scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** رمز PIN للكاشير: SHA-256 لأن الجهاز يتحقق منه بدون إنترنت (يُستبدل لاحقًا) */
export const hashPin = (pin: string) => createHash('sha256').update(pin).digest('hex');

// ───── JWT (HS256) بدون مكتبات خارجية ─────

export interface AdminClaims {
  sub: string; // userId
  companyId: string;
  permissions: string[];
  /** platform = رمز مالك المنصة (لا يصلح للوحة الشركات والعكس) */
  /** tfa / tfa-platform: تذكرة الخطوة الثانية في الدخول، لا تصلح رمز دخول */
  scope?: 'platform' | 'support' | 'tfa' | 'tfa-platform';
  /** دخول الدعم الفني: الإذن، وعضو فريق المنصة واسمه، ونوع الإذن */
  sg?: string;
  sa?: string;
  sn?: string;
  /** إصدار الجلسة: يتغير عند «الخروج من كل الأجهزة» أو تغيير كلمة المرور */
  tv?: number;
  /** كلمة مرور مؤقتة لم تُغيَّر بعد: لا يُسمح إلا بتغييرها */
  mcp?: boolean;
  /** التحقق الثنائي إلزامي ولم يُفعَّل بعد: لا يُسمح إلا بإعداده */
  tfs?: boolean;
  exp: number; // ثوانٍ منذ 1970
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const secret = () => process.env.JWT_SECRET || 'dev-only-change-me';

export function signJwt(claims: Omit<AdminClaims, 'exp'>, ttlHours = 12): string {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({ ...claims, exp: Math.floor(Date.now() / 1000) + ttlHours * 3600 }));
  const sig = createHmac('sha256', secret()).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

export function verifyJwt(token: string): AdminClaims | null {
  const [header, payload, sig] = token.split('.');
  if (!header || !payload || !sig) return null;
  const expected = createHmac('sha256', secret()).update(`${header}.${payload}`).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as AdminClaims;
    return claims.exp > Date.now() / 1000 ? claims : null;
  } catch {
    return null;
  }
}
