import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/**
 * حماية آخر مدير: يجب أن يبقى في المنشأة مستخدم واحد على الأقل نشط، دوره فيه «*»، وعنده كلمة مرور للوحة.
 * يُستدعى داخل transaction قبل أي تغيير قد يكسر ذلك (تعديل صلاحيات دور، إيقاف موظف، تغيير دوره).
 * القفل على صف المنشأة يمنع طلبين متزامنين من إزالة آخر مديرين معًا.
 * لا يمنع إلا التغيير الذي ينزل بالعدد إلى صفر (إن كان صفرًا أصلًا فالتغيير لا يزيده سوءًا).
 */
export interface AdminChange {
  /** دور تُغيَّر صلاحياته */
  role?: { id: string; permissions: string[] };
  /** مستخدم يُوقَف أو يُغيَّر دوره */
  user?: { id: string; isActive?: boolean; roleId?: string };
}

export const LAST_ADMIN_MSG = 'لا يمكن تنفيذ هذا التغيير: لن يبقى في المنشأة أي مدير نشط بصلاحيات كاملة وكلمة مرور للوحة';

export async function guardLastAdmin(tx: Prisma.TransactionClient, companyId: string, c: AdminChange) {
  await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${companyId}::uuid FOR UPDATE`;
  const [users, roles] = await Promise.all([
    tx.user.findMany({ where: { companyId, isSystem: false }, select: { id: true, isActive: true, roleId: true, passwordHash: true } }),
    tx.role.findMany({ where: { companyId }, select: { id: true, permissions: true } }),
  ]);
  const perms = new Map(roles.map((r) => [r.id, r.permissions]));
  const admins = (after: boolean) => users.filter((u) => {
    let active = u.isActive;
    let roleId = u.roleId;
    if (after && c.user?.id === u.id) {
      if (c.user.isActive !== undefined) active = c.user.isActive;
      if (c.user.roleId) roleId = c.user.roleId;
    }
    const p = after && c.role && roleId === c.role.id ? c.role.permissions : perms.get(roleId) ?? [];
    return active && !!u.passwordHash && p.includes('*');
  }).length;
  if (admins(true) === 0 && admins(false) > 0) throw new BadRequestException(LAST_ADMIN_MSG);
}
