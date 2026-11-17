import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { PrismaService } from './prisma/prisma.service';
import { syncDiskToDb, uploadsMiddleware } from './storage/files';
import { dashboardMiddleware } from './storage/dashboard';
import { ServerErrorFilter } from './platform/errors';
import { corsOrigins, securityHeaders } from './security-headers';

async function bootstrap() {
  // على الخادم الفعلي: لا تشغيل بمفاتيح التطوير الافتراضية
  if (process.env.NODE_ENV === 'production' && (!process.env.JWT_SECRET || !process.env.DATA_KEY)) {
    throw new Error('JWT_SECRET and DATA_KEY must be set in production');
  }
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.setGlobalPrefix('api/v1');
  // خلف وكيل Render: نثق بأول وكيل فقط، فيكون req.ip عنوان الزائر الحقيقي (لا يُزوَّر بترويسة)
  app.set('trust proxy', 1);
  const production = process.env.NODE_ENV === 'production';
  app.use(securityHeaders(production));
  app.enableCors({ origin: corsOrigins(production) });
  // ملفات الاستيراد الكبيرة (آلاف الصفوف)
  app.useBodyParser('json', { limit: '10mb' });
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, transform: true }),
  );
  // الشعار وصور المنتجات: /uploads/... من القرص أو من قاعدة البيانات
  const prisma = app.get(PrismaService);
  // الأخطاء غير المتوقعة تُسجَّل لتظهر في لوحة المنصة
  app.useGlobalFilters(new ServerErrorFilter(prisma, app.get(HttpAdapterHost).httpAdapter));
  app.use('/uploads', uploadsMiddleware(prisma));
  await syncDiskToDb(prisma).catch(() => undefined);
  const dashboard = dashboardMiddleware();
  if (dashboard) app.use(dashboard);

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, '0.0.0.0');
  console.log(`POS backend running on http://localhost:${port}/api/v1`);
}
bootstrap();
