import { signJwt } from '../auth/crypto';
import { PlatformRole, ROLE_ABILITIES, ROLE_LABELS } from './platform.guard';

/**
 * رمز دخول المنصة بقيود الحساب الحالية: كلمة مرور مؤقتة تُغيَّر أولًا (mcp)،
 * ثم التحقق الثنائي الإلزامي لكل الفريق (tfs) — قبلهما لا يُتاح إلا تغييرهما.
 */
export const platformToken = (a: { id: string; tokenVersion: number; totpEnabledAt: Date | null; mustChangePassword: boolean }) =>
  signJwt({
    sub: a.id, companyId: '', permissions: [], scope: 'platform', tv: a.tokenVersion,
    ...(a.mustChangePassword ? { mcp: true } : {}), ...(a.totpEnabledAt ? {} : { tfs: true }),
  }, 8);

/** بيانات عضو فريق المنصة كما تعرضها الواجهة */
export function platformMe(a: { name: string; email: string; role: string; mustChangePassword?: boolean; totpEnabledAt?: Date | null; totpRecovery?: string[] }) {
  const role = a.role as PlatformRole;
  return {
    name: a.name, email: a.email, role, roleLabel: ROLE_LABELS[role], abilities: ROLE_ABILITIES[role] ?? [],
    mustChangePassword: !!a.mustChangePassword,
    twoFactor: { enabled: !!a.totpEnabledAt, required: true, recoveryLeft: a.totpRecovery?.length ?? 0 },
  };
}
