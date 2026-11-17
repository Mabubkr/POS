import type { NextFunction, Request, Response } from 'express';

/**
 * ترويسات الأمان لكل الردود (الواجهة والـ API):
 *  • CSP: السكربتات والاتصالات من نفس الموقع فقط، والخطوط من Google Fonts.
 *    ('unsafe-inline' للسكربت مطلوب لأن Next.js في التصدير الثابت يضع سكربتات مضمّنة؛
 *     السياسة مع ذلك تمنع تحميل سكربت من أي موقع خارجي أو إرسال البيانات إليه.)
 *  • منع تضمين اللوحة في إطار من موقع آخر، إلا صفحة المنيو العامة /m.
 *  • HSTS على الخادم الفعلي فقط (HTTPS).
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
];

export function securityHeaders(production: boolean) {
  return (req: Request, res: Response, next: NextFunction) => {
    // المنيو العامة قد تُضمَّن في موقع المطعم؛ باقي الصفحات لا تُضمَّن إلا في اللوحة نفسها
    const publicMenu = req.path === '/m' || req.path.startsWith('/m/');
    res.setHeader('Content-Security-Policy', [...CSP, `frame-ancestors ${publicMenu ? '*' : "'self'"}`].join('; '));
    if (!publicMenu) res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    if (production) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  };
}

/**
 * CORS: اللوحة والمنيو تُخدَمان من نفس الموقع، والكاشير تطبيق أصلي لا يحتاج CORS.
 * على الخادم الفعلي لا يُسمح لمواقع أخرى إلا بما في CORS_ORIGINS (مفصولة بفواصل)،
 * وفي التطوير يُسمح للكل (اللوحة على منفذ آخر).
 */
export function corsOrigins(production: boolean): boolean | string[] {
  const list = (process.env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (list.length) return list;
  return !production;
}
