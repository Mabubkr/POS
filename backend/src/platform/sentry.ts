import { randomUUID } from 'crypto';
import type { ErrorSource } from './errors';

/**
 * تحويل الأخطاء إلى Sentry بلا مكتبة: كل خطأ يمر بـ recordError (أخطاء الخادم، وأخطاء اللوحة
 * من المتصفح، وأخطاء الكاشير التي يرسلها مع المزامنة ولو تأخرت لانقطاع الشبكة) يُرسل لمشروع مصدره.
 *
 * يعمل على الخادم الفعلي فقط (NODE_ENV=production) ما لم يُضبط SENTRY_DISABLED=1،
 * ولكل مصدر مفتاح يمكن تغييره بمتغير بيئة. لا يُرسل أي بيانات شخصية: الرسالة والمسار والمكدس فقط.
 */
const DEFAULT_DSN: Record<'SERVER' | 'DASHBOARD' | 'CASHIER', string> = {
  SERVER: 'https://fad46196b72342f5485e8d64ff5a4b79@o4512465664671744.ingest.de.sentry.io/4512465670438992',
  DASHBOARD: 'https://d554ed7e423325675dccc77ca5330990@o4512465664671744.ingest.de.sentry.io/4512465670570064',
  CASHIER: 'https://1ecd99d43dca2b91067ca80f6b190b29@o4512465664671744.ingest.de.sentry.io/4512465670635600',
};

interface Dsn { url: string; key: string; raw: string }

function parse(raw: string | undefined): Dsn | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    const project = u.pathname.replace(/^\/+/, '');
    if (!u.username || !project) return null;
    return { url: `${u.protocol}//${u.host}/api/${project}/envelope/`, key: u.username, raw };
  } catch {
    return null;
  }
}

function dsnFor(source: ErrorSource): Dsn | null {
  if (process.env.SENTRY_DISABLED === '1') return null;
  const key = source === 'PLATFORM' ? 'SERVER' : source;
  const fromEnv = process.env[`SENTRY_DSN_${key}`];
  if (fromEnv !== undefined) return parse(fromEnv); // متغير فارغ = إيقاف هذا المصدر
  return process.env.NODE_ENV === 'production' ? parse(DEFAULT_DSN[key]) : null;
}

// حد بسيط: الخطأ نفسه لا يُرسل أكثر من 20 مرة في الدقيقة (حلقة خطأ في كاشير لا تُغرق الحصة)
const recent = new Map<string, { at: number; n: number }>();
function allowed(signature: string) {
  const now = Date.now();
  const r = recent.get(signature);
  if (!r || now - r.at > 60_000) {
    if (recent.size > 5000) recent.clear();
    recent.set(signature, { at: now, n: 1 });
    return true;
  }
  return ++r.n <= 20;
}

const PLATFORM: Record<ErrorSource, string> = { SERVER: 'node', PLATFORM: 'node', DASHBOARD: 'javascript', CASHIER: 'dart' };

export interface SentryEvent {
  source: ErrorSource;
  message: string;
  detail?: string | null;
  path?: string | null;
  companyId?: string | null;
  version?: string | null;
  signature: string;
}

/** يبني الحدث بصيغة Sentry: نوع الخطأ من أول الرسالة، والتجميع بتوقيعنا (المصدر + الرسالة بلا أرقام + المسار) */
export function buildEnvelope(e: SentryEvent, dsn: string) {
  const eventId = randomUUID().replace(/-/g, '');
  const [type, ...rest] = e.message.includes(': ') ? e.message.split(': ') : ['Error', e.message];
  const event = {
    event_id: eventId,
    timestamp: Date.now() / 1000,
    platform: PLATFORM[e.source],
    level: 'error',
    logger: e.source.toLowerCase(),
    environment: process.env.SENTRY_ENVIRONMENT ?? (process.env.DEMO_ENABLED === '1' ? 'demo' : process.env.NODE_ENV ?? 'development'),
    release: e.version ?? undefined,
    server_name: 'zimam',
    transaction: e.path ?? undefined,
    fingerprint: [e.signature],
    exception: { values: [{ type: type.slice(0, 100), value: (rest.length ? rest.join(': ') : e.message).slice(0, 1000) }] },
    tags: { source: e.source, path: e.path ?? undefined, company: e.companyId ?? undefined },
    extra: e.detail ? { detail: e.detail } : undefined,
  };
  const header = { event_id: eventId, dsn, sent_at: new Date().toISOString() };
  return `${JSON.stringify(header)}\n${JSON.stringify({ type: 'event' })}\n${JSON.stringify(event)}\n`;
}

/** يرسل ولا ينتظر ولا يرمي: Sentry معطّل أو بطيء لا يؤثر على الطلب */
export function sendToSentry(e: SentryEvent) {
  const dsn = dsnFor(e.source);
  if (!dsn || !allowed(e.signature)) return;
  const body = buildEnvelope(e, dsn.raw);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  fetch(dsn.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-sentry-envelope',
      'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${dsn.key}, sentry_client=zimam/1.0`,
    },
    body,
    signal: ctrl.signal,
  }).catch(() => undefined).finally(() => clearTimeout(timer));
}
