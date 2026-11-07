import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AdminClaims, verifyJwt } from './crypto';
import { can } from './permissions';

export interface AdminContext {
  userId: string;
  companyId: string;
  permissions: string[];
}

const PERM_KEY = 'requiredPermission';
const ALSO_KEY = 'alsoRequiredPermission';
/**
 * الصلاحية المطلوبة (يكفي أيٌّ منها)، مثل @RequirePermission('menu.products').
 * على الدالة تتجاوز ما على الفئة. بدون مفاتيح = يكفي تسجيل الدخول.
 */
export const RequirePermission = (...anyOf: string[]) => SetMetadata(PERM_KEY, anyOf);
/** شرط إضافي يجب تحقيقه أيضًا (مثل: استيراد البيانات + صلاحية القائمة المستوردة) */
export const AlsoRequire = (...anyOf: string[]) => SetMetadata(ALSO_KEY, anyOf);

/** مصادقة مستخدمي لوحة التحكم عبر  Authorization: Bearer <jwt> */
@Injectable()
export class AdminAuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest();
    const auth: string | undefined = req.headers['authorization'];
    const claims: AdminClaims | null = auth?.startsWith('Bearer ') ? verifyJwt(auth.slice(7)) : null;
    if (!claims) throw new UnauthorizedException('Login required');

    for (const key of [PERM_KEY, ALSO_KEY]) {
      const anyOf = this.reflector.getAllAndOverride<string[] | undefined>(key, [ctx.getHandler(), ctx.getClass()]);
      if (anyOf && !can(claims.permissions, anyOf)) {
        throw new ForbiddenException(`لا تملك الصلاحية المطلوبة (${anyOf.join(' / ')})`);
      }
    }

    req.admin = {
      userId: claims.sub,
      companyId: claims.companyId,
      permissions: claims.permissions,
    } satisfies AdminContext;
    return true;
  }
}

export const CurrentAdmin = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AdminContext => ctx.switchToHttp().getRequest().admin,
);
