import { PrismaService } from '../prisma/prisma.service';

/**
 * دخول الدعم الفني المؤقت: التحقق من الإذن في كل طلب (مع ذاكرة قصيرة 10 ثوانٍ
 * حتى يسري الإلغاء خلال ثوانٍ دون ضغط على قاعدة البيانات).
 */
interface GrantState { companyId: string; mode: 'READ' | 'EDIT'; expiresAt: number; revoked: boolean }
const grants = new Map<string, { v: GrantState | null; at: number }>();
const admins = new Map<string, { active: boolean; at: number }>();
const TTL = 10_000;

export async function supportGrant(prisma: PrismaService, id: string): Promise<GrantState | null> {
  const hit = grants.get(id);
  if (hit && Date.now() - hit.at < TTL) return hit.v;
  const g = await prisma.supportAccess.findUnique({ where: { id } });
  const v = g ? { companyId: g.companyId, mode: (g.mode === 'EDIT' ? 'EDIT' : 'READ') as GrantState['mode'], expiresAt: +g.expiresAt, revoked: !!g.revokedAt } : null;
  grants.set(id, { v, at: Date.now() });
  return v;
}
export const forgetGrant = (id: string) => grants.delete(id);

/** عضو فريق المنصة ما زال نشطًا (إيقافه يُنهي جلسات دعمه فورًا) */
export async function platformAdminActive(prisma: PrismaService, id: string | undefined) {
  if (!id) return false;
  const hit = admins.get(id);
  if (hit && Date.now() - hit.at < TTL) return hit.active;
  const a = await prisma.platformAdmin.findUnique({ where: { id }, select: { isActive: true } });
  admins.set(id, { active: !!a?.isActive, at: Date.now() });
  return !!a?.isActive;
}

/** الإذن الساري الآن للمنشأة (واحد على الأكثر) */
export function activeGrant(prisma: PrismaService, companyId: string) {
  return prisma.supportAccess.findFirst({
    where: { companyId, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  });
}

/**
 * المستخدم الداخلي «الدعم الفني» في المنشأة: تُنسب إليه تعديلات الدعم في السجلات
 * (مع اسم عضو الفريق في سجل التدقيق). غير نشط، بلا كلمة مرور ولا PIN، ولا يظهر في القوائم.
 */
export async function supportUserId(prisma: PrismaService, companyId: string): Promise<string> {
  const u = await prisma.user.findFirst({ where: { companyId, isSystem: true }, select: { id: true } });
  if (u) return u.id;
  const role = (await prisma.role.findFirst({ where: { companyId, permissions: { has: '*' } } }))
    ?? (await prisma.role.upsert({
      where: { companyId_name: { companyId, name: 'الدعم الفني' } },
      update: {},
      create: { companyId, name: 'الدعم الفني', permissions: ['*'] },
    }));
  const created = await prisma.user.create({
    data: { companyId, roleId: role.id, name: 'الدعم الفني (فريق المنصة)', isActive: false, isSystem: true, dataScope: 'ALL' },
  });
  return created.id;
}

/** حقول سرية لا يستطيع الدعم تعيينها حتى بإذن التعديل */
export function hasSecretField(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  return Object.entries(body as Record<string, unknown>).some(([k, v]) => /password|^pin$|pinCode|secret|token/i.test(k) && v != null && v !== '');
}
