import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * حد محاولات الدخول الفاشلة (لوحة التحكم ولوحة المنصة):
 *  • لكل بريد: 5 محاولات خاطئة خلال 15 دقيقة ← إيقاف 15 دقيقة لهذا البريد.
 *  • لكل عنوان IP: 30 محاولة خاطئة خلال 15 دقيقة ← إيقاف 15 دقيقة لهذا العنوان (تخمين على حسابات كثيرة).
 * الدخول الناجح يمسح عدّاد البريد. العدّادات في ذاكرة الخادم (نسخة واحدة من الخادم حاليًا).
 */
const WINDOW = 15 * 60_000;
const MAX_PER_EMAIL = 5;
const MAX_PER_IP = 30;

type Entry = { n: number; first: number; until: number };
const hits = new Map<string, Entry>();

function entry(key: string, now: number) {
  let e = hits.get(key);
  if (!e || (now - e.first > WINDOW && e.until <= now)) {
    e = { n: 0, first: now, until: 0 };
    hits.set(key, e);
  }
  return e;
}

/** يرمي 429 إن كان البريد أو العنوان موقوفًا الآن */
export function assertLoginAllowed(scope: string, email: string, ip: string | null | undefined) {
  const now = Date.now();
  for (const key of [`${scope}:e:${email.toLowerCase()}`, ip ? `${scope}:i:${ip}` : null]) {
    if (!key) continue;
    const e = hits.get(key);
    if (e && e.until > now) {
      const min = Math.ceil((e.until - now) / 60_000);
      const unit = min === 1 ? 'دقيقة' : min === 2 ? 'دقيقتين' : min <= 10 ? `${min} دقائق` : `${min} دقيقة`;
      throw new HttpException(`محاولات دخول خاطئة كثيرة — حاول بعد ${unit}`, HttpStatus.TOO_MANY_REQUESTS);
    }
  }
}

export function loginFailed(scope: string, email: string, ip: string | null | undefined) {
  const now = Date.now();
  const add = (key: string, max: number) => {
    const e = entry(key, now);
    e.n++;
    if (e.n >= max) e.until = now + WINDOW;
  };
  add(`${scope}:e:${email.toLowerCase()}`, MAX_PER_EMAIL);
  if (ip) add(`${scope}:i:${ip}`, MAX_PER_IP);
  // تنظيف دوري بسيط حتى لا تكبر الذاكرة
  if (hits.size > 50_000) for (const [k, e] of hits) if (e.until <= now && now - e.first > WINDOW) hits.delete(k);
}

export function loginSucceeded(scope: string, email: string) {
  hits.delete(`${scope}:e:${email.toLowerCase()}`);
}
