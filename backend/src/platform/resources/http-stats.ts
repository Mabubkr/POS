import { NextFunction, Request, Response } from 'express';
import { normalizePath, RouteStats } from './route-stats';

/**
 * عدّاد طلبات HTTP خفيف (بلا مكتبات): عدد الطلبات وأزمنتها وأخطاء 5xx منذ آخر قراءة.
 * يقرؤه جامع موارد الخادم كل 15 ثانية ويصفّره. وبالتوازي إحصاء لكل مسار (أبطأ الشاشات) يُقرأ كل 5 دقائق.
 */
let durations: number[] = [];
let errors5xx = 0;
const routes = new RouteStats();

export function httpStatsMiddleware(req: Request, res: Response, next: NextFunction) {
  const t0 = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (durations.length < 50_000) durations.push(ms);
    if (res.statusCode >= 500) errors5xx++;
    if (req.method === 'OPTIONS') return;
    // نمط المسار المسجّل (مثل /admin/branches/:id) إن وُجد، وإلا الرابط موحَّدًا
    const pattern = typeof req.route?.path === 'string' ? `${req.baseUrl ?? ''}${req.route.path}` : normalizePath(req.originalUrl ?? req.url);
    if (pattern.endsWith('/health')) return; // فحوص الاستضافة الدورية لا تعكس تجربة المستخدم
    routes.record(req.method, pattern, ms, res.statusCode);
  });
  next();
}

/** يقرأ ما تجمّع ويصفّره */
export function takeHttpStats() {
  const d = durations;
  const e = errors5xx;
  durations = [];
  errors5xx = 0;
  return { durations: d, errors5xx: e };
}

/** مسارات آخر فترة (يصفّرها) */
export const takeRouteStats = (limit = 40) => routes.take(limit);
