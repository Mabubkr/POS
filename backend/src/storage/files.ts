import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { existsSync, promises as fs } from 'fs';
import { join } from 'path';
import { PrismaService } from '../prisma/prisma.service';

/** مجلد الملفات المحلي (نسخة سريعة على جهاز التطوير؛ المرجع هو قاعدة البيانات) */
export const UPLOAD_DIR = join(process.cwd(), 'uploads');
const MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

const local = (url: string) => join(UPLOAD_DIR, ...url.replace(/^\/uploads\//, '').split('/'));

/** حفظ ملف مرفوع: قاعدة البيانات + نسخة على القرص */
export async function saveUpload(prisma: PrismaService, url: string, mime: string, data: Buffer) {
  await prisma.storedFile.upsert({ where: { path: url }, update: { mime, data, size: data.length }, create: { path: url, mime, data, size: data.length } });
  const file = local(url);
  await fs.mkdir(join(file, '..'), { recursive: true });
  await fs.writeFile(file, data).catch(() => undefined);
}

export async function deleteUpload(prisma: PrismaService, url?: string | null) {
  if (!url?.startsWith('/uploads/')) return;
  await prisma.storedFile.delete({ where: { path: url } }).catch(() => undefined);
  await fs.unlink(local(url)).catch(() => undefined);
}

/** يخدم /uploads/* من القرص إن وُجد وإلا من قاعدة البيانات */
export function uploadsMiddleware(prisma: PrismaService) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    // رابط مشوّه (%E0%A4%A…) يُرفض بـ400 بدل خطأ خادم يلوّث سجل الأخطاء
    let path: string;
    try { path = decodeURIComponent(req.path); } catch { return res.status(400).end(); }
    const url = `/uploads${path}`;
    if (url.includes('..')) return res.status(400).end();
    const file = local(url);
    res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
    if (existsSync(file)) return res.sendFile(file);
    const row = await prisma.storedFile.findUnique({ where: { path: url } }).catch(() => null);
    if (!row) return res.status(404).end();
    res.type(row.mime).send(Buffer.from(row.data));
  };
}

/** عند التشغيل: ينسخ الصور الموجودة على القرص إلى قاعدة البيانات (مرة واحدة لكل ملف) */
export async function syncDiskToDb(prisma: PrismaService) {
  const log = new Logger('Uploads');
  let n = 0;
  for (const kind of ['products', 'company']) {
    const dir = join(UPLOAD_DIR, kind);
    const names = await fs.readdir(dir).catch(() => [] as string[]);
    for (const name of names) {
      const url = `/uploads/${kind}/${name}`;
      if (await prisma.storedFile.findUnique({ where: { path: url }, select: { path: true } })) continue;
      const data = await fs.readFile(join(dir, name));
      await prisma.storedFile.create({ data: { path: url, mime: MIME[name.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream', size: data.length, data } });
      n++;
    }
  }
  if (n) log.log(`${n} uploaded files copied into the database`);
}
