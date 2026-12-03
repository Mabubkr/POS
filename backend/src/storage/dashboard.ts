import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { existsSync, statSync } from 'fs';
import { join, normalize } from 'path';

/**
 * على الخادم السحابي: يخدم لوحة التحكم (ملفات Next.js الثابتة من dashboard/out)
 * من نفس الخادم، فيصبح للوحة والكاشير رابط واحد. محليًا لا يوجد المجلد فلا يعمل شيء.
 */
export function dashboardMiddleware() {
  const root = process.env.DASHBOARD_DIR ?? join(process.cwd(), '..', 'dashboard', 'out');
  if (!existsSync(join(root, 'index.html'))) return null;
  new Logger('Dashboard').log(`Serving dashboard from ${root}`);
  const file = (p: string) => (existsSync(p) && statSync(p).isFile() ? p : null);
  const notFound = file(join(root, '404.html'));

  return (req: Request, res: Response, next: NextFunction) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.startsWith('/api/') || req.path.startsWith('/uploads/')) return next();
    let decoded: string;
    try { decoded = decodeURIComponent(req.path); } catch { return res.status(400).end(); }
    const rel = normalize(decoded).replace(/^([/\\])+/, '');
    if (rel.includes('..')) return res.status(400).end();
    const hit = file(join(root, rel)) ?? file(join(root, `${rel.replace(/[/\\]$/, '')}.html`)) ?? (rel === '' ? join(root, 'index.html') : null);
    // المسار تحقّقنا منه داخل مجلد اللوحة؛ dotfiles: Express 5 يرفض أي مسار فيه مجلد يبدأ بنقطة (مثل .next-e2e)
    if (!hit) return notFound ? res.status(404).sendFile(notFound, { dotfiles: 'allow' }) : res.status(404).end();
    // ملفات البناء ذات البصمة تُخزَّن طويلًا، والصفحات تُجلب جديدة دائمًا
    res.setHeader('Cache-Control', rel.startsWith('_next/static/') ? 'public, max-age=31536000, immutable' : 'no-cache');
    res.sendFile(hit, { dotfiles: 'allow' });
  };
}
