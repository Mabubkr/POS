import { BadRequestException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { createHash, pbkdf2Sync, timingSafeEqual } from 'crypto';
import { open, seal } from '../zatca/secret-box';

/**
 * رمز الكاشير (م2). الكاشير يتعرّف على الموظف من رمزه وحده وبدون إنترنت، فيحمل الجهاز «مفاتيح»
 * رموز موظفي فرعه. لذلك:
 *  • المفتاح لكل (موظف، فرع) = PBKDF2-SHA256 بملح الفرع وعدد تكرارات عالٍ: الجهاز يحسبه مرة واحدة
 *    لكل إدخال ويقارنه بالكل، ومفاتيح فرع لا تفيد في فرع آخر، ولا جداول جاهزة.
 *  • الرمز نفسه مشفّر عند الخادم (pinSealed) ليُشتق منه مفتاح أي فرع يُضاف له الموظف لاحقًا.
 *  • التفرد داخل الفرع (لا المنشأة): لا تتصادم رموز آلاف الموظفين، ولا يكشف رفضُ رمزٍ رموزَ فروع أخرى.
 *  • 6 أرقام لمن يملك صلاحيات المشرف، ولا رموز سهلة التخمين.
 * الرموز القديمة (SHA-256 بلا ملح) تبقى صالحة حتى تُعاد تعيينها، ويعرضها الخادم «بصيغة قديمة».
 */
export const PIN_ITERATIONS = 20_000;

export const pinKey = (pin: string, salt: string) => pbkdf2Sync(pin, salt, PIN_ITERATIONS, 32, 'sha256').toString('base64');
export const legacyPinHash = (pin: string) => createHash('sha256').update(pin).digest('hex');

/** صلاحيات تستحق رمزًا من 6 أرقام */
export const SUPERVISOR_PERMISSIONS = ['*', 'orders.void', 'orders.refund', 'orders.discount', 'shift.cash', 'zatca.manage'];
export const isSupervisor = (perms: string[]) => perms.some((p) => SUPERVISOR_PERMISSIONS.includes(p));

/** يرفض الرموز السهلة، ويشترط 6 أرقام للمشرفين */
export function assertPinStrength(pin: string, perms: string[]) {
  if (!/^\d{4,6}$/.test(pin)) throw new BadRequestException('الرمز من 4 إلى 6 أرقام');
  if (isSupervisor(perms) && pin.length < 6) {
    throw new BadRequestException('هذا الدور يملك صلاحيات مشرف (إلغاء، مرتجع، خصم، نقد، ربط الهيئة): الرمز 6 أرقام');
  }
  const d = pin.split('').map(Number);
  const same = d.every((x) => x === d[0]);
  const up = d.every((x, i) => i === 0 || x === (d[i - 1] + 1) % 10);
  const down = d.every((x, i) => i === 0 || x === (d[i - 1] + 9) % 10);
  if (same || up || down) throw new BadRequestException('رمز سهل التخمين (أرقام متكررة أو متسلسلة) — اختر رمزًا آخر');
}

type Db = PrismaClient | Prisma.TransactionClient;

/** الرمز الجديد يُخزَّن مشفّرًا، والتجزئة القديمة تُمحى */
export const pinData = (pin: string) => ({ pinSealed: seal(pin), pinHash: null });

/** مفاتيح الموظف لكل فروعه من رمزه المشفّر (بعد تغيير الرمز أو الفروع) */
export async function refreshPinKeys(db: Db, userId: string) {
  const user = await db.user.findUnique({ where: { id: userId }, select: { pinSealed: true, branches: { select: { branchId: true, branch: { select: { pinSalt: true } } } } } });
  if (!user) return;
  const pin = user.pinSealed ? open(user.pinSealed) : null;
  for (const b of user.branches) {
    await db.userBranch.update({
      where: { userId_branchId: { userId, branchId: b.branchId } },
      data: { pinKey: pin ? pinKey(pin, b.branch.pinSalt) : null },
    });
  }
}

/** الرمز غير مستخدم لموظف آخر في أي من هذه الفروع */
export async function assertPinFree(db: Db, companyId: string, pin: string, branchIds: string[], exceptUserId?: string) {
  if (!branchIds.length) return;
  const branches = await db.branch.findMany({ where: { companyId, id: { in: branchIds } }, select: { id: true, name: true, pinSalt: true } });
  const legacy = legacyPinHash(pin);
  for (const b of branches) {
    const other = exceptUserId ? { not: exceptUserId } : undefined;
    const clash =
      (await db.userBranch.findFirst({ where: { branchId: b.id, pinKey: pinKey(pin, b.pinSalt), userId: other, user: { isActive: true } } })) ||
      (await db.user.findFirst({ where: { companyId, id: other, isActive: true, pinHash: legacy, branches: { some: { branchId: b.id } } } }));
    if (clash) throw new BadRequestException(`الرمز مستخدم لموظف آخر في فرع «${b.name}» — اختر رمزًا آخر`);
  }
}

/** تحقق الخادم من رمز موظف في فرع (ربط الهيئة من الكاشير مثلًا) */
export async function verifyPinAt(db: Db, userId: string, branchId: string, pin: string) {
  const row = await db.userBranch.findUnique({
    where: { userId_branchId: { userId, branchId } },
    select: { pinKey: true, branch: { select: { pinSalt: true } }, user: { select: { pinHash: true } } },
  });
  if (!row) return false;
  const eq = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  if (row.pinKey) return eq(row.pinKey, pinKey(pin, row.branch.pinSalt));
  return !!row.user.pinHash && eq(row.user.pinHash, legacyPinHash(pin));
}
