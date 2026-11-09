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
import { PrismaService } from '../prisma/prisma.service';
import { AdminClaims, verifyJwt } from './crypto';
import { can } from './permissions';
import { companyState, featureForPath, forgetCompany, userActive } from './access';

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

/** للأجهزة: هل الشركة موقوفة (أو انتهت تجربتها)؟ */
export async function companySuspended(prisma: PrismaService, companyId: string) {
  return (await companyState(prisma, companyId)).suspended;
}
export const forgetCompanyStatus = (companyId: string) => forgetCompany(companyId);

/** مصادقة مستخدمي لوحة التحكم عبر  Authorization: Bearer <jwt> */
@Injectable()
export class AdminAuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly prisma: PrismaService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const auth: string | undefined = req.headers['authorization'];
    const claims: AdminClaims | null = auth?.startsWith('Bearer ') ? verifyJwt(auth.slice(7)) : null;
    if (!claims || claims.scope === 'platform') throw new UnauthorizedException('Login required');
    // مستخدم أُوقف أو سجّل الخروج من كل الأجهزة → الرمز القديم لم يعد صالحًا
    if (!(await userActive(this.prisma, claims.sub, claims.tv))) throw new UnauthorizedException('Login required');
    const company = await companyState(this.prisma, claims.companyId);
    if (company.suspended) throw new ForbiddenException(company.reason ?? 'حساب المنشأة موقوف');
    // خاصية خارج باقة المنشأة
    const feature = featureForPath(req.originalUrl ?? req.url ?? '');
    if (feature && !company.features.includes(feature)) {
      throw new ForbiddenException('هذه الخاصية غير مشمولة في باقة منشأتك — تواصل مع مزوّد النظام للترقية');
    }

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
