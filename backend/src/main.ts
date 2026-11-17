import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';

async function bootstrap() {
  // على الخادم الفعلي: لا تشغيل بمفاتيح التطوير الافتراضية
  if (process.env.NODE_ENV === 'production' && (!process.env.JWT_SECRET || !process.env.DATA_KEY)) {
    throw new Error('JWT_SECRET and DATA_KEY must be set in production');
  }
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  await configureApp(app);
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, '0.0.0.0');
  console.log(`POS backend running on http://localhost:${port}/api/v1`);
}
bootstrap();
