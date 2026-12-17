import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, from, mergeMap, tap } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from './audit.service';
import { AuditRoute, Ctx, diff, matchRoute, Snap } from './audit.registry';

/** تعديلات تمس ما يسحبه الكاشير: تُحدّث علامة المنيو فتسحبه الأجهزة مع دفعها التالي (خلال ثوانٍ) */
const CASHIER_FACING = ['/admin/menu/', '/admin/promotions', '/admin/tenders', '/admin/channels', '/admin/branches', '/admin/company',
  '/admin/roles', '/admin/tables', '/admin/users', '/admin/import', '/admin/zatca', '/admin/devices', '/admin/retail'];

/**
 * يسجّل كل تعديل ناجح من لوحة التحكم: الحدث، من قام به، ولقطة «قبل/بعد» للكيانات المعروفة
 * (المنتجات والأسعار والأدوار والمستخدمين والإعدادات…) لاستخراج ما تغيّر بالضبط.
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest();
    const method: string = req.method;
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next.handle();
    const admin = req.admin as { userId: string; companyId: string; support?: { adminName: string; grantId: string } } | undefined;
    if (!admin) return next.handle();
    const path = String(req.originalUrl ?? req.url ?? '').split('?')[0].replace(/^\/api\/v1/, '');
    if (!path.startsWith('/admin/') && !path.startsWith('/auth/')) return next.handle();

    const m = matchRoute(method, path);
    const params = { ...(m?.params ?? {}), __user: admin.userId };
    const c: Ctx = { companyId: admin.companyId, params, body: req.body, res: undefined };
    const route = m?.route;

    return from(this.snapshot(route, c)).pipe(
      mergeMap((before) => next.handle().pipe(
        tap((res) => {
          c.res = res;
          if (CASHIER_FACING.some((p) => path.startsWith(p))) {
            void this.prisma.company.updateMany({ where: { id: admin.companyId }, data: { menuChangedAt: new Date() } }).catch(() => undefined);
          }
          void this.finish(route, c, before, admin, method, path, req);
        }),
      )),
    );
  }

  private async snapshot(route: AuditRoute | undefined, c: Ctx): Promise<Snap | null> {
    const id = route?.load && route.id?.(c);
    if (!id) return null;
    try { return await route!.load!(this.prisma as any, id, c); } catch { return null; }
  }

  private async finish(route: AuditRoute | undefined, c: Ctx, before: Snap | null, admin: { userId: string; companyId: string; support?: { adminName: string; grantId: string } }, method: string, path: string, req: any) {
    const id = route?.id?.(c) ?? null;
    let after: Snap | null = null;
    if (route?.load && id && route.method !== 'DELETE') {
      try { after = await route.load(this.prisma as any, id, c); } catch { after = null; }
    }
    const changes = route?.load ? diff(before, after) : null;
    // تعديل بلا تغيير فعلي (حفظ دون تعديل) لا يُسجَّل
    if (route?.load && route.method === 'PUT' && before && changes && !changes.length) return;
    const name = (after?.name ?? before?.name ?? c.res?.name ?? null) as string | null;
    await this.audit.record({
      companyId: admin.companyId,
      userId: admin.userId,
      // تعديلات الدعم الفني تُنسب لعضو فريق المنصة باسمه
      ...(admin.support ? { userName: `${admin.support.adminName} (الدعم الفني)` } : {}),
      action: route?.action ?? `${method} ${path}`,
      label: route?.label ?? `${method} ${path}`,
      entity: route?.entity ?? null,
      entityId: id,
      entityName: typeof name === 'string' ? name : null,
      changes,
      meta: (() => {
        const m = route?.meta ? route.meta(c) : route ? null : { body: c.body };
        return admin.support ? { ...(m && typeof m === 'object' ? m : {}), supportGrantId: admin.support.grantId } : m;
      })(),
      ip: req.ip ?? null, // trust proxy في main.ts: عنوان الزائر الحقيقي
    });
  }
}
