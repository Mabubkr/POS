/**
 * التحقق الثنائي (TOTP — RFC 6238) لحسابات لوحة التحكم ولوحة المنصة:
 * رمز من 6 أرقام يتغير كل 30 ثانية في تطبيق مثل Google Authenticator أو Microsoft Authenticator،
 * ورموز استرداد لمرة واحدة عند فقد الجوال. السر يُخزَّن مشفّرًا بـ DATA_KEY.
 */
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'crypto';
import { open, seal } from '../zatca/secret-box';
import { signJwt, verifyJwt } from './crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP = 30;

export function base32(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function unbase32(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** الرمز عند خطوة زمنية معينة (كل 30 ثانية خطوة) */
export function totpAt(secret: string, step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', unbase32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, '0');
}

export const stepOf = (ms = Date.now()) => Math.floor(ms / 1000 / STEP);

/**
 * يتحقق من الرمز مع سماحية خطوة واحدة قبل وبعد (فرق ساعة الجوال).
 * يعيد الخطوة المطابقة، ويرفض خطوة سبق استعمالها (لا يُعاد استعمال الرمز نفسه).
 */
export function verifyTotp(secret: string, code: string, lastStep: number | null | undefined, now = Date.now()): number | null {
  const c = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const cur = stepOf(now);
  for (const s of [cur, cur - 1, cur + 1]) {
    if (lastStep != null && s <= lastStep) continue;
    const a = Buffer.from(totpAt(secret, s));
    if (timingSafeEqual(a, Buffer.from(c))) return s;
  }
  return null;
}

export const newSecret = () => base32(randomBytes(20));

export function otpauthUri(issuer: string, account: string, secret: string) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP}`;
}

// ── رموز الاسترداد: 8 رموز بصيغة XXXXX-XXXXX، تُخزَّن مُجزّأة وتُستعمل مرة واحدة ──
const RC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const hashCode = (c: string) => createHash('sha256').update(c.toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex');

export function newRecoveryCodes(n = 8) {
  const codes = Array.from({ length: n }, () => {
    const s = Array.from({ length: 10 }, () => RC[randomInt(RC.length)]).join('');
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
  return { codes, hashes: codes.map(hashCode) };
}

/** يعيد قائمة الرموز المتبقية بعد استعمال الرمز، أو null إن لم يطابق */
export function useRecoveryCode(hashes: string[], code: string): string[] | null {
  const h = hashCode(code);
  return hashes.includes(h) ? hashes.filter((x) => x !== h) : null;
}

/** حالة التحقق الثنائي المحفوظة على الحساب (مستخدم أو عضو فريق المنصة) */
export interface TfaRecord {
  totpSecret: string | null;
  totpPending: string | null;
  totpEnabledAt: Date | null;
  totpLastStep: number | null;
  totpRecovery: string[];
}

/** نتيجة التحقق من رمز الدخول: التحديث المطلوب على الحساب، أو null إن كان خاطئًا */
export function checkLoginCode(r: TfaRecord, code: string): Partial<TfaRecord> | null {
  if (!r.totpSecret) return null;
  const step = verifyTotp(open(r.totpSecret), code, r.totpLastStep);
  if (step != null) return { totpLastStep: step };
  const rest = useRecoveryCode(r.totpRecovery, code);
  return rest ? { totpRecovery: rest } : null;
}

/** بداية التفعيل: سر جديد ينتظر أول رمز صحيح */
export function beginSetup(issuer: string, account: string) {
  const secret = newSecret();
  return { pending: seal(secret), secret, uri: otpauthUri(issuer, account, secret) };
}

/** إكمال التفعيل بأول رمز من التطبيق: يعيد بيانات الحفظ ورموز الاسترداد (تُعرض مرة واحدة) */
export function finishSetup(r: TfaRecord, code: string) {
  if (!r.totpPending) return null;
  const secret = open(r.totpPending);
  const step = verifyTotp(secret, code, null);
  if (step == null) return null;
  const rc = newRecoveryCodes();
  return {
    data: { totpSecret: r.totpPending, totpPending: null, totpEnabledAt: new Date(), totpLastStep: step, totpRecovery: rc.hashes },
    recoveryCodes: rc.codes,
  };
}

export const TFA_OFF = { totpSecret: null, totpPending: null, totpEnabledAt: null, totpLastStep: null, totpRecovery: [] as string[] };

// ── تذكرة الخطوة الثانية: بعد كلمة المرور الصحيحة، صالحة 5 دقائق، ولا تصلح رمز دخول ──
export const tfaTicket = (kind: 'admin' | 'platform', id: string, tv: number) =>
  signJwt({ sub: id, companyId: '', permissions: [], scope: kind === 'platform' ? 'tfa-platform' : 'tfa', tv }, 5 / 60);

export function readTicket(kind: 'admin' | 'platform', ticket: string) {
  const c = verifyJwt(ticket);
  return c && c.scope === (kind === 'platform' ? 'tfa-platform' : 'tfa') ? c : null;
}

/** سياسة المنشأة: من يُلزَم بالتحقق الثنائي (OFF | ADMINS | ALL) */
export function tfaRequired(policy: string | null | undefined, permissions: string[]) {
  if (policy === 'ALL') return true;
  if (policy === 'ADMINS') return permissions.some((p) => p === '*' || p === 'org.users' || p === 'org.settings');
  return false;
}

/** المسارات المتاحة قبل إعداد التحقق الإلزامي (بيانات الجلسة والإعداد نفسه والخروج) */
export const TFA_SETUP_PATHS = ['/auth/me', '/auth/me/2fa', '/auth/me/2fa/setup', '/auth/me/2fa/enable', '/auth/me/password', '/auth/logout-all', '/auth/features', '/demo/status'];
export const PLATFORM_TFA_SETUP_PATHS = ['/platform/me', '/platform/me/2fa', '/platform/me/2fa/setup', '/platform/me/2fa/enable', '/platform/me/password'];
