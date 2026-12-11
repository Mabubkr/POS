/**
 * إحصاء الطلبات لكل مسار (أبطأ الشاشات): دوال خالصة بلا قاعدة بيانات لتُختبر بدقة.
 * المفتاح «الطريقة + نمط المسار» (مثل GET /api/v1/admin/branches/:id) لا الرابط الفعلي، حتى لا يتشتت العدّ على المعرّفات.
 */
export const SLOW_MS = Number(process.env.SLOW_REQUEST_MS) || 700;
const MAX_ROUTES = 300; // سقف المفاتيح في النافذة الواحدة (حماية الذاكرة من روابط عشوائية)
const MAX_SAMPLES = 2000; // أزمنة محفوظة لكل مسار لحساب النسبة المئوية

export interface RouteRow {
  method: string;
  route: string;
  count: number;
  sumMs: number;
  p95Ms: number;
  maxMs: number;
  slow: number;
  err5xx: number;
}

interface Acc {
  method: string;
  route: string;
  count: number;
  sumMs: number;
  maxMs: number;
  slow: number;
  err5xx: number;
  samples: number[];
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** رابط بلا نمط مسجّل (404 أو ملفات الواجهة): نوحّده حتى لا تتكاثر المفاتيح */
export function normalizePath(path: string): string {
  const p = path.split('?')[0].replace(UUID, ':id').replace(/\/\d+(?=\/|$)/g, '/:n');
  if (/\.(js|css|map|png|jpe?g|svg|ico|webp|woff2?|ttf|json|txt)$/i.test(p) || p.startsWith('/_next') || p.startsWith('/assets')) return '(ملفات الواجهة)';
  return p.length > 120 ? p.slice(0, 120) : p;
}

export function pct(values: number[], p: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

export class RouteStats {
  private map = new Map<string, Acc>();

  record(method: string, route: string, ms: number, status: number) {
    const key = `${method} ${route}`;
    let a = this.map.get(key);
    if (!a) {
      if (this.map.size >= MAX_ROUTES) return;
      a = { method, route, count: 0, sumMs: 0, maxMs: 0, slow: 0, err5xx: 0, samples: [] };
      this.map.set(key, a);
    }
    a.count++;
    a.sumMs += ms;
    if (ms > a.maxMs) a.maxMs = ms;
    if (ms >= SLOW_MS) a.slow++;
    if (status >= 500) a.err5xx++;
    if (a.samples.length < MAX_SAMPLES) a.samples.push(ms);
  }

  /** يقرأ ما تجمّع ويصفّره؛ [limit] مسارات: الأكثر بطئًا أولًا ثم الأثقل زمنًا */
  take(limit = 40): RouteRow[] {
    const rows = [...this.map.values()].map<RouteRow>((a) => ({
      method: a.method, route: a.route, count: a.count, sumMs: Math.round(a.sumMs),
      p95Ms: Math.round(pct(a.samples, 95)), maxMs: Math.round(a.maxMs), slow: a.slow, err5xx: a.err5xx,
    }));
    this.map = new Map();
    return sortRoutes(rows).slice(0, limit);
  }
}

export const sortRoutes = <T extends { slow: number; sumMs: number }>(rows: T[]): T[] =>
  [...rows].sort((a, b) => b.slow - a.slow || b.sumMs - a.sumMs);

/** دمج ملخصات فترات متعددة لنفس المسار (المتوسط موزون بعدد الطلبات، و95% الأعلى بين الفترات) */
export function mergeRoutes(rows: RouteRow[]): (RouteRow & { avgMs: number })[] {
  const m = new Map<string, RouteRow>();
  for (const r of rows) {
    const k = `${r.method} ${r.route}`;
    const c = m.get(k);
    if (!c) m.set(k, { ...r });
    else {
      c.count += r.count;
      c.sumMs += r.sumMs;
      c.slow += r.slow;
      c.err5xx += r.err5xx;
      c.p95Ms = Math.max(c.p95Ms, r.p95Ms);
      c.maxMs = Math.max(c.maxMs, r.maxMs);
    }
  }
  return sortRoutes([...m.values()]).map((r) => ({ ...r, avgMs: r.count ? Math.round(r.sumMs / r.count) : 0 }));
}
