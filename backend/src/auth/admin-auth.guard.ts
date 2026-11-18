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
import { companyState, featureForPath, forgetCompany, userAccess } from './access';
import { BRANCH_OF, centralOnly, DataScope, scopeOf } from './scope';
import { hasSecretField, platformAdminActive, supportGrant } from './support-access';
import { TFA_SETUP_PATHS } from './two-factor';

export interface AdminContext {
  userId: string;
  companyId: string;
  permissions: string[];
  /** نطاق البيانات: الفروع المسموحة (null = كل الفروع) */
  branchIds?: string[] | null;
  /** لمستخدمي شركة امتياز: الشركة نفسها */
  franchiseeId?: string | null;
  scope?: DataScope;
  /** فروع مشتراة: تاريخ بدء الملكية الحالية (لا تُعرض مبيعاتها قبله) */
  since?: Record<string, string> | null;
  /** جلسة دخول الدعم الفني (فريق المنصة) بإذن المنشأة */
  support?: { grantId: string; adminId: string; adminName: string; mode: 'READ' | 'EDIT'; expiresAt: string };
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
    if (!claims || (claims.scope && claims.scope !== 'support')) throw new UnauthorizedException('Login required');
    let support: AdminContext['support'];
    // الصلاحيات الفعلية: من الدور الحالي للمستخدم، لا المحفوظة في الرمز وقت الدخول
    let permissions = claims.permissions;
    if (claims.scope === 'support') {
      // دخول الدعم الفني: الإذن يُتحقق منه في كل طلب، فالإلغاء أو انتهاء المدة يُنهي الجلسة فورًا
      const g = claims.sg ? await supportGrant(this.prisma, claims.sg) : null;
      if (!g || g.companyId !== claims.companyId || g.revoked || g.expiresAt <= Date.now() || !(await platformAdminActive(this.prisma, claims.sa))) {
        throw new UnauthorizedException('انتهى إذن دخول الدعم الفني أو أُلغي');
      }
      const path = String(req.originalUrl ?? req.url ?? '').split('?')[0].replace(/^\/api\/v1/, '');
      const write = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
      if (path.startsWith('/admin/support-access') || (write && path.startsWith('/auth/'))) {
        throw new ForbiddenException('هذا الإجراء غير متاح لفريق الدعم');
      }
      if (write && g.mode !== 'EDIT') throw new ForbiddenException('دخول الدعم الفني للقراءة فقط — يلزم إذن تعديل من مدير المنشأة');
      if (write && hasSecretField(req.body)) throw new ForbiddenException('لا يستطيع فريق الدعم تعيين كلمات المرور أو رموز PIN');
      support = { grantId: claims.sg!, adminId: claims.sa!, adminName: claims.sn ?? '', mode: g.mode, expiresAt: new Date(Math.min(g.expiresAt, claims.exp * 1000)).toISOString() };
    } else {
      const live = await userAccess(this.prisma, claims.sub, claims.tv);
      // مستخدم أُوقف أو سجّل الخروج من كل الأجهزة → الرمز القديم لم يعد صالحًا
      if (!live) throw new UnauthorizedException('Login required');
      permissions = live;
      // كلمة مرور مؤقتة أو تحقق ثنائي إلزامي لم يُعَدّ: لا شيء قبلهما إلا بيانات الجلسة وإعدادهما والخروج
      if (claims.mcp || claims.tfs) {
        const path = String(req.originalUrl ?? req.url ?? '').split('?')[0].replace(/^\/api\/v1/, '');
        if (claims.mcp && !['/auth/me', '/auth/me/password', '/auth/logout-all', '/auth/features', '/demo/status'].includes(path)) {
          throw new ForbiddenException('كلمة مرورك مؤقتة — غيّرها أولًا من «حسابي»');
        }
        if (claims.tfs && !TFA_SETUP_PATHS.includes(path)) {
          throw new ForbiddenException('التحقق الثنائي مطلوب في منشأتك — فعّله أولًا من «حسابي»');
        }
      }
    }
    const company = await companyState(this.prisma, claims.companyId);
    if (company.suspended) throw new ForbiddenException(company.reason ?? 'حساب المنشأة موقوف');
    // خاصية خارج باقة المنشأة
    const feature = featureForPath(req.originalUrl ?? req.url ?? '');
    if (feature && !company.features.includes(feature)) {
      throw new ForbiddenException('هذه الخاصية غير مشمولة في باقة منشأتك — تواصل مع مزوّد النظام للترقية');
    }

    const required = this.reflector.getAllAndOverride<string[] | undefined>(PERM_KEY, [ctx.getHandler(), ctx.getClass()]);
    for (const key of [PERM_KEY, ALSO_KEY]) {
      const anyOf = this.reflector.getAllAndOverride<string[] | undefined>(key, [ctx.getHandler(), ctx.getClass()]);
      if (anyOf && !can(permissions, anyOf)) {
        throw new ForbiddenException(`لا تملك الصلاحية المطلوبة (${anyOf.join(' / ')})`);
      }
    }

    // نطاق البيانات: مدير منطقة، شركة امتياز، أو فروع محددة
    const scope = await scopeOf(this.prisma, claims.sub);
    if (scope.branchIds) {
      const method: string = req.method;
      const route = String(req.route?.path ?? '').replace(/^\/api\/v1/, '');
      // سعر المنتج وتوفره في فرع من فروعه مسموح (إيقاف صنف نفد مثلًا)؛ باقي تعديل المنيو مركزي
      const branchLevel = route === '/admin/menu/products/:id/branch-price';
      if (!branchLevel && centralOnly(method, required)) {
        throw new ForbiddenException(`هذه الشاشة للإدارة المركزية؛ صلاحيتك محصورة في ${scope.label}`);
      }
      // أي فرع يُذكر صراحة في الطلب يجب أن يكون داخل النطاق
      const named = [req.query?.branchId, req.body?.branchId, ...(Array.isArray(req.body?.branchIds) ? req.body.branchIds : [])]
        .filter((x): x is string => typeof x === 'string' && x.length > 0);
      if (named.some((b) => !scope.branchIds!.includes(b))) throw new ForbiddenException('هذا الفرع خارج نطاق صلاحيتك');
      // سجل يتبع فرعًا (جهاز، فاتورة شراء، يوم عمل…)
      const id = req.params?.id;
      if (id) {
        for (const [re, branchOf] of BRANCH_OF) {
          if (!re.test(route)) continue;
          const ids = (await branchOf(this.prisma, id)).filter((x) => x !== null);
          if (!ids.length || !ids.some((b) => scope.branchIds!.includes(b!))) throw new ForbiddenException('هذا السجل يتبع فرعًا خارج نطاق صلاحيتك');
          break;
        }
      }
      // إنشاء فرع جديد للإدارة المركزية فقط
      // إضافة الفروع وتعديل بياناتها الأساسية (المنطقة، الملكية، الامتياز) للإدارة المركزية
      if ((method === 'POST' && route === '/admin/branches') || (method === 'PUT' && route === '/admin/branches/:id')) {
        throw new ForbiddenException('إضافة الفروع وتعديل بياناتها للإدارة المركزية');
      }
    }

    req.admin = {
      userId: claims.sub,
      companyId: claims.companyId,
      permissions,
      branchIds: scope.branchIds,
      franchiseeId: scope.franchiseeId,
      scope: scope.scope,
      since: scope.since ?? null,
      support,
    } satisfies AdminContext;
    return true;
  }
}

export const CurrentAdmin = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AdminContext => ctx.switchToHttp().getRequest().admin,
);
