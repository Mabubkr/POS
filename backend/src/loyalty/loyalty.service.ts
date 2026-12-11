import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { normalizePhone } from './phone';

/** نقاط الطلب: ريال كامل من الإجمالي (بالهللات) × معدل المنشأة. لا كسور ولا أعداد عشرية. */
export function pointsFor(totalHalalas: number, perSar: number) {
  return Math.max(0, Math.floor(totalHalalas / 100)) * Math.max(0, perSar);
}

/** حصة الاسترجاع من نقاط الطلب الأصلي، مقرّبة للأسفل (لا نسترد أكثر مما مُنح) */
export function refundShare(earned: number, refundTotal: number, originalTotal: number) {
  if (earned <= 0 || originalTotal <= 0) return 0;
  return Math.min(earned, Math.floor((earned * Math.min(refundTotal, originalTotal)) / originalTotal));
}

@Injectable()
export class LoyaltyService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * يُستدعى من طابور معالجة الطلبات (يُعاد عند الفشل، فكل خطوة هنا آمنة التكرار):
   *  - طلب مدفوع برقم جوال ← عميل (يُنشأ إن لم يوجد) + نقاط
   *  - طلب أُلغي ← عكس نقاطه
   *  - طلب استرجاع ← عكس حصته من نقاط الأصل
   */
  async processOrder(orderId: string) {
    const o = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true, companyId: true, status: true, total: true, customerPhone: true, customerId: true, refundOfId: true, importedFrom: true,
      },
    });
    if (!o || o.importedFrom) return;
    const co = await this.prisma.company.findUnique({ where: { id: o.companyId }, select: { loyaltyEnabled: true, loyaltyEarnPerSar: true } });
    if (!co?.loyaltyEnabled) return;

    if (o.status === 'PAID') return this.earn({ ...o, perSar: co.loyaltyEarnPerSar });
    if (o.status === 'VOIDED') return this.reverseVoid(o);
    if (o.status === 'REFUNDED' && o.refundOfId) return this.reverseRefund(o);
  }

  private async earn(o: { id: string; companyId: string; total: number; customerPhone: string | null; customerId: string | null; perSar: number }) {
    const points = pointsFor(o.total, o.perSar);
    let customerId: string | null = null;
    if (o.customerId) {
      customerId = (await this.prisma.customer.findFirst({ where: { id: o.customerId, companyId: o.companyId }, select: { id: true } }))?.id ?? null;
    }
    if (!customerId) {
      const phone = normalizePhone(o.customerPhone);
      if (!phone) return;
      const c = await this.prisma.customer.upsert({
        where: { companyId_phone: { companyId: o.companyId, phone } },
        create: { companyId: o.companyId, phone }, update: {}, select: { id: true },
      });
      customerId = c.id;
    }
    await this.prisma.order.updateMany({ where: { id: o.id, customerId: null }, data: { customerId } });
    if (points > 0) await this.post({ companyId: o.companyId, customerId, orderId: o.id, kind: 'EARN', points });
  }

  private async reverseVoid(o: { id: string; companyId: string }) {
    const earned = await this.prisma.loyaltyEntry.findUnique({ where: { orderId_kind: { orderId: o.id, kind: 'EARN' } } });
    if (!earned || earned.points <= 0) return;
    await this.post({ companyId: o.companyId, customerId: earned.customerId, orderId: o.id, relatedOrderId: o.id, kind: 'REVERSE_VOID', points: -(await this.reversible(o.id, earned.points)) });
  }

  private async reverseRefund(o: { id: string; companyId: string; total: number; refundOfId: string | null }) {
    const original = await this.prisma.order.findFirst({ where: { id: o.refundOfId!, companyId: o.companyId }, select: { id: true, total: true } });
    if (!original) return;
    const earned = await this.prisma.loyaltyEntry.findUnique({ where: { orderId_kind: { orderId: original.id, kind: 'EARN' } } });
    if (!earned) return;
    const left = await this.reversible(original.id, earned.points);
    const points = Math.min(left, refundShare(earned.points, o.total, original.total));
    if (points > 0) await this.post({ companyId: o.companyId, customerId: earned.customerId, orderId: o.id, relatedOrderId: original.id, kind: 'REVERSE_REFUND', points: -points });
  }

  /** ما بقي من نقاط الأصل قابلًا للعكس (بعد إلغاء أو استرجاعات سابقة) */
  private async reversible(originalId: string, earned: number) {
    const r = await this.prisma.loyaltyEntry.aggregate({ where: { relatedOrderId: originalId }, _sum: { points: true } });
    return Math.max(0, earned + (r._sum.points ?? 0));
  }

  /** سطر الدفتر والرصيد في معاملة واحدة؛ التكرار (نفس الطلب ونفس النوع) يمرّ بصمت */
  private async post(e: { companyId: string; customerId: string; orderId?: string; relatedOrderId?: string; kind: string; points: number; note?: string }) {
    if (!e.points) return;
    try {
      await this.prisma.$transaction([
        this.prisma.loyaltyEntry.create({ data: e }),
        this.prisma.customer.update({ where: { id: e.customerId }, data: { loyaltyPoints: { increment: e.points } } }),
      ]);
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') return;
      throw err;
    }
  }

  /** تسوية يدوية من الإدارة (تصحيح أو مكافأة). تُسجَّل بسبب ولا يهبط الرصيد تحت الصفر. */
  async adjust(companyId: string, customerId: string, points: number, note: string) {
    const c = await this.prisma.customer.findFirst({ where: { id: customerId, companyId }, select: { id: true, loyaltyPoints: true } });
    if (!c) return null;
    const delta = Math.max(points, -c.loyaltyPoints);
    if (!delta) return c;
    await this.post({ companyId, customerId, kind: 'ADJUST', points: delta, note });
    return this.prisma.customer.findUnique({ where: { id: customerId } });
  }

  list(companyId: string, q?: string, take = 50, skip = 0) {
    const where: Prisma.CustomerWhereInput = { companyId, ...(q ? { OR: [{ phone: { contains: q } }, { name: { contains: q, mode: 'insensitive' } }] } : {}) };
    return Promise.all([
      this.prisma.customer.findMany({ where, orderBy: [{ loyaltyPoints: 'desc' }, { createdAt: 'desc' }], take, skip, select: { id: true, name: true, phone: true, loyaltyPoints: true, marketingConsent: true, joinedVia: true, createdAt: true } }),
      this.prisma.customer.count({ where }),
    ]);
  }
}
