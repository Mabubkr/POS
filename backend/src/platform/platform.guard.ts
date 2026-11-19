import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../prisma/prisma.service';
import { verifyJwt } from '../auth/crypto';
import { PLATFORM_TFA_SETUP_PATHS } from '../auth/two-factor';

/**
 * أدوار فريق المنصة:
 *  OWNER   كل شيء: الفريق، الباقات، النسخ الاحتياطي
 *  MANAGER الشركات والباقات والدعم والديمو
 *  SUPPORT الدعم الفني، صحة النظام والأخطاء، عرض الشركات
 *  SALES   طلبات الديمو والمتابعة، عرض الشركات
 */
export const PLATFORM_ROLES = ['OWNER', 'MANAGER', 'SUPPORT', 'SALES'] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];
export const ROLE_LABELS: Record<PlatformRole, string> = { OWNER: 'مالك', MANAGER: 'مدير', SUPPORT: 'دعم فني', SALES: 'مبيعات' };

/** ما يستطيع كل دور فعله — يُرسل للوحة لإظهار/إخفاء الأزرار */
export const ROLE_ABILITIES: Record<PlatformRole, string[]> = {
  OWNER: ['companies.manage', 'companies.password', 'companies.access', 'plans.manage', 'team.manage', 'backup', 'errors.resolve', 'support', 'demo', 'contact'],
  MANAGER: ['companies.manage', 'companies.password', 'companies.access', 'plans.manage', 'errors.resolve', 'support', 'demo', 'contact'],
  // الدعم يدخل حساب المنشأة بإذنها فقط (دخول الدعم المؤقت)، ولا يغيّر كلمات مرورها
  SUPPORT: ['companies.access', 'errors.resolve', 'support'],
  SALES: ['demo', 'contact'],
};

const ROLES_KEY = 'platformRoles';
/** الأدوار المسموح لها (بدون = كل أعضاء الفريق) */
export const PlatformRoles = (...roles: PlatformRole[]) => SetMetadata(ROLES_KEY, roles);

export interface PlatformCtx { adminId: string; role: PlatformRole; name: string }

// حالة العضو في الذاكرة 30 ثانية
const cache = new Map<string, { active: boolean; role: PlatformRole; name: string; tv: number; at: number }>();
export const forgetPlatformAdmin = (id: string) => cache.delete(id);

@Injectable()
export class PlatformGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService, private readonly reflector: Reflector) {}
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest();
    const auth: string | undefined = req.headers['authorization'];
    const claims = auth?.startsWith('Bearer ') ? verifyJwt(auth.slice(7)) : null;
    if (!claims || claims.scope !== 'platform') throw new UnauthorizedException('Login required');
    let m = cache.get(claims.sub);
    if (!m || Date.now() - m.at > 30_000) {
      const a = await this.prisma.platformAdmin.findUnique({ where: { id: claims.sub } });
      m = { active: !!a?.isActive, role: (a?.role ?? 'SALES') as PlatformRole, name: a?.name ?? '', tv: a?.tokenVersion ?? -1, at: Date.now() };
      cache.set(claims.sub, m);
    }
    if (!m.active || (claims.tv ?? 0) !== m.tv) throw new UnauthorizedException('Login required');
    // كلمة مرور مؤقتة ثم التحقق الثنائي الإلزامي: قبلهما لا يُتاح إلا تغيير كلمة المرور وإعداد التحقق
    if (claims.mcp || claims.tfs) {
      const path = String(req.originalUrl ?? req.url ?? '').split('?')[0].replace(/^\/api\/v1/, '');
      if (claims.mcp && !['/platform/me', '/platform/me/password'].includes(path)) {
        throw new ForbiddenException('كلمة مرورك مؤقتة — غيّرها أولًا');
      }
      if (claims.tfs && !PLATFORM_TFA_SETUP_PATHS.includes(path)) throw new ForbiddenException('فعّل التحقق الثنائي أولًا لحماية حساب المنصة');
    }
    const allowed = this.reflector.getAllAndOverride<PlatformRole[] | undefined>(ROLES_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (allowed && !allowed.includes(m.role)) throw new ForbiddenException('دورك في فريق المنصة لا يسمح بهذا الإجراء');
    req.platform = { adminId: claims.sub, role: m.role, name: m.name } satisfies PlatformCtx;
    return true;
  }
}
export const CurrentPlatform = createParamDecorator((_: unknown, ctx: ExecutionContext): PlatformCtx => ctx.switchToHttp().getRequest().platform);
