import { ArgumentsHost, Catch, HttpException, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { createHash } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { sendToSentry } from './sentry';

export type ErrorSource = 'SERVER' | 'DASHBOARD' | 'CASHIER' | 'PLATFORM';

/** المسار بدون المعرّفات والأرقام: /admin/products/1b2c… → /admin/products/:id */
export const normalizePath = (p?: string | null) =>
  (p ?? '').split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ':id').replace(/\/\d+(?=\/|$)/g, '/:n').slice(0, 200);

/**
 * يسجّل الخطأ مجمّعًا: نفس الرسالة من نفس المكان = سطر واحد يزيد عدّاده.
 * لا يرمي أبدًا (تسجيل الخطأ لا يجب أن يسبب خطأً آخر).
 */
export async function recordError(prisma: PrismaService, e: {
  source: ErrorSource; message: string; detail?: string | null; path?: string | null; companyId?: string | null; version?: string | null;
}) {
  try {
    const message = String(e.message || 'خطأ غير معروف').slice(0, 500);
    const path = normalizePath(e.path);
    // التوقيع بدون الأرقام المتغيرة داخل الرسالة
    const signature = createHash('sha1')
      .update(`${e.source}|${message.replace(/\d+/g, '#')}|${path}|${e.companyId ?? ''}`)
      .digest('hex');
    // نسخة لـ Sentry (على الخادم الفعلي): تنبيهات فورية ومتابعة خارج لوحة المنصة
    sendToSentry({ source: e.source, message, detail: e.detail, path, companyId: e.companyId, version: e.version, signature });
    await prisma.errorLog.upsert({
      where: { signature },
      create: {
        signature, source: e.source, message, path, detail: e.detail?.slice(0, 4000) ?? null,
        companyId: e.companyId ?? null, version: e.version?.slice(0, 40) ?? null,
      },
      // يعود للظهور كخطأ جديد إن كان قد حُلّ سابقًا
      update: { count: { increment: 1 }, lastAt: new Date(), resolvedAt: null, detail: e.detail?.slice(0, 4000) ?? undefined, version: e.version?.slice(0, 40) ?? undefined },
    });
  } catch {
    /* تجاهل */
  }
}

/** كل خطأ غير متوقع في الخادم (500) يُسجَّل ليظهر في لوحة المنصة، ثم يُعاد للعميل كالمعتاد */
@Catch()
export class ServerErrorFilter extends BaseExceptionFilter {
  private readonly log = new Logger('Error');
  constructor(private readonly prisma: PrismaService, adapter: ConstructorParameters<typeof BaseExceptionFilter>[0]) {
    super(adapter);
  }

  catch(exception: unknown, host: ArgumentsHost) {
    // أخطاء Express نفسها (حجم طلب كبير 413، JSON تالف 400، ملف غير موجود 404) تحمل حالتها: ليست أخطاء خادم
    const own = (exception as { status?: unknown; statusCode?: unknown } | null)?.status ?? (exception as { statusCode?: unknown } | null)?.statusCode;
    const status = exception instanceof HttpException ? exception.getStatus() : typeof own === 'number' && own >= 400 && own < 600 ? own : 500;
    if (status >= 500) {
      const req = host.switchToHttp().getRequest();
      const err = exception as Error;
      this.log.error(`${req?.method} ${req?.originalUrl}: ${err?.message}`, err?.stack);
      void recordError(this.prisma, {
        source: req?.platform ? 'PLATFORM' : 'SERVER',
        message: err?.message ?? String(exception),
        detail: err?.stack ?? null,
        path: `${req?.method ?? ''} ${req?.originalUrl ?? ''}`,
        companyId: req?.admin?.companyId ?? req?.device?.companyId ?? null,
        version: process.env.RENDER_GIT_COMMIT?.slice(0, 7) ?? null,
      });
    }
    if (!(exception instanceof HttpException) && status < 500) {
      const res = host.switchToHttp().getResponse();
      if (!res.headersSent) return res.status(status).json({ statusCode: status, message: (exception as Error)?.message ?? 'Bad request' });
    }
    super.catch(exception, host);
  }
}
