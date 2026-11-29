import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DeviceContext } from '../auth/device-auth.guard';
import { businessDateOf, DEFAULT_TZ } from '../org/business-day';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BATCH = 200;
const int = (v: unknown, min: number, max: number) => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null);

/** سجل الأصناف المحذوفة من الطلبات قبل الدفع: يصل من الجهاز بعد المزامنة، والمكرر يُتجاهل بمعرّفه */
@Injectable()
export class CartRemovalsService {
  constructor(private readonly prisma: PrismaService) {}

  async record(device: DeviceContext, body: unknown) {
    const list = Array.isArray((body as { removals?: unknown })?.removals) ? ((body as { removals: unknown[] }).removals as Record<string, unknown>[]) : [];
    const items = list.slice(0, MAX_BATCH);
    const userIds = [...new Set(items.map((i) => i?.userId).filter((x): x is string => typeof x === 'string' && UUID.test(x)))];
    const shiftIds = [...new Set(items.map((i) => i?.shiftId).filter((x): x is string => typeof x === 'string' && UUID.test(x)))];
    const [users, shifts, branch, company] = await Promise.all([
      userIds.length ? this.prisma.user.findMany({ where: { id: { in: userIds }, companyId: device.companyId }, select: { id: true } }) : [],
      shiftIds.length ? this.prisma.shift.findMany({ where: { id: { in: shiftIds }, branchId: device.branchId }, select: { id: true, businessDate: true } }) : [],
      this.prisma.branch.findUniqueOrThrow({ where: { id: device.branchId }, select: { dayCutoffMinutes: true, timezone: true } }),
      this.prisma.company.findUniqueOrThrow({ where: { id: device.companyId }, select: { dayCutoffMinutes: true } }),
    ]);
    const okUser = new Set(users.map((u) => u.id));
    const shiftDate = new Map(shifts.map((s) => [s.id, s.businessDate]));
    const cutoff = branch.dayCutoffMinutes ?? company.dayCutoffMinutes;
    const now = Date.now();

    const data: {
      id: string; companyId: string; branchId: string; deviceId: string; userId: string | null; shiftId: string | null; productId: string | null;
      name: string; unitPrice: number; quantity: number; cartTotal: number; businessDate: Date; removedAt: Date;
    }[] = [];
    let rejected = 0;
    for (const i of items) {
      const id = typeof i?.id === 'string' && UUID.test(i.id) ? i.id : null;
      const unitPrice = int(i?.unitPrice, 0, 100_000_000);
      const quantity = int(i?.quantity, 1, 1000);
      const cartTotal = int(i?.cartTotal, 0, 1_000_000_000);
      const name = typeof i?.name === 'string' ? i.name.trim().slice(0, 160) : '';
      const at = typeof i?.at === 'string' ? new Date(i.at) : null;
      // وقت بعيد في المستقبل أو غير صالح: خطأ في ساعة الجهاز، يُرفض بدل أن يلوّث تقارير يوم آخر
      if (!id || unitPrice == null || quantity == null || cartTotal == null || !name || !at || isNaN(+at) || +at > now + 86400_000) { rejected++; continue; }
      const shiftId = typeof i.shiftId === 'string' && shiftDate.has(i.shiftId) ? i.shiftId : null;
      data.push({
        id, companyId: device.companyId, branchId: device.branchId, deviceId: device.deviceId,
        userId: typeof i.userId === 'string' && okUser.has(i.userId) ? i.userId : null,
        shiftId, productId: typeof i.productId === 'string' && UUID.test(i.productId) ? i.productId : null,
        name, unitPrice, quantity, cartTotal,
        // يوم عمل الوردية إن عُرفت، وإلا من وقت الحذف بتوقيت الفرع
        businessDate: (shiftId ? shiftDate.get(shiftId) : null) ?? businessDateOf(at, cutoff, branch.timezone || DEFAULT_TZ),
        removedAt: at,
      });
    }
    const r = data.length ? await this.prisma.cartRemoval.createMany({ data, skipDuplicates: true }) : { count: 0 };
    return { accepted: r.count, duplicates: data.length - r.count, rejected, ids: data.map((d) => d.id) };
  }
}
