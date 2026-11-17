import { NextFunction, Request, Response } from 'express';

/**
 * عدّاد طلبات HTTP خفيف (بلا مكتبات): عدد الطلبات وأزمنتها وأخطاء 5xx منذ آخر قراءة.
 * يقرؤه جامع موارد الخادم كل 15 ثانية ويصفّره.
 */
let durations: number[] = [];
let errors5xx = 0;

export function httpStatsMiddleware(req: Request, res: Response, next: NextFunction) {
  const t0 = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (durations.length < 50_000) durations.push(ms);
    if (res.statusCode >= 500) errors5xx++;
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
