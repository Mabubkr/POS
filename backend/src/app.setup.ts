import { ValidationPipe } from '@nestjs/common';
import { json } from 'express';
import { HttpAdapterHost } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaService } from './prisma/prisma.service';
import { syncDiskToDb, uploadsMiddleware } from './storage/files';
import { dashboardMiddleware } from './storage/dashboard';
import { ServerErrorFilter } from './platform/errors';
import { corsOrigins, securityHeaders } from './security-headers';
import { httpStatsMiddleware } from './platform/resources/http-stats';

/**
 * إعداد التطبيق (مشترك بين التشغيل والاختبارات، حتى تُختبر الإعدادات نفسها التي تعمل على الخادم).
 */
export async function configureApp(app: NestExpressApplication, opts: { serveDashboard?: boolean } = {}) {
  app.setGlobalPrefix('api/v1');
  // خلف وكيل Render: نثق بأول وكيل فقط، فيكون req.ip عنوان الزائر الحقيقي (لا يُزوَّر بترويسة)
  app.set('trust proxy', 1);
  const production = process.env.NODE_ENV === 'production';
  app.use(securityHeaders(production));
  // أزمنة الطلبات لرسوم «موارد الخادم» في لوحة المنصة
  app.use(httpStatsMiddleware);
  app.enableCors({ origin: corsOrigins(production) });
  // ث9: حجم الطلب 1 ميجابايت للعموم؛ والاستيراد (آلاف الصفوف) ودفعات الكاشير (فواتير موقّعة) حتى 10
  for (const path of ['/api/v1/admin/import', '/api/v1/sync/push']) app.use(path, json({ limit: '10mb' }));
  app.useBodyParser('json', { limit: '1mb' });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  const prisma = app.get(PrismaService);
  // الأخطاء غير المتوقعة تُسجَّل لتظهر في لوحة المنصة
  app.useGlobalFilters(new ServerErrorFilter(prisma, app.get(HttpAdapterHost).httpAdapter));
  // الشعار وصور المنتجات: /uploads/... من القرص أو من قاعدة البيانات
  app.use('/uploads', uploadsMiddleware(prisma));
  await syncDiskToDb(prisma).catch(() => undefined);
  if (opts.serveDashboard !== false) {
    const dashboard = dashboardMiddleware();
    if (dashboard) app.use(dashboard);
  }
}
