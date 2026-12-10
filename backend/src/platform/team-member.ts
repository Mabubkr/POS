import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { PlatformRole } from './platform.guard';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * مسؤول متابعة (تذكرة، طلب تواصل، طلب ديمو): عضو نشط في فريق المنصة بدور يعمل على هذا النوع.
 * null يزيل الإسناد. غير ذلك 400 (كان المعرّف غير الصالح يصل للقاعدة فيرجع 500).
 */
export async function assertTeamMember(prisma: PrismaService, id: string | null | undefined, roles: PlatformRole[]) {
  if (id === undefined || id === null || id === '') return;
  if (!UUID.test(id)) throw new BadRequestException('المسؤول غير صالح');
  const a = await prisma.platformAdmin.findUnique({ where: { id }, select: { isActive: true, role: true } });
  if (!a?.isActive || !roles.includes(a.role as PlatformRole)) throw new BadRequestException('المسؤول ليس عضوًا نشطًا في الفريق المختص');
}
