import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { deleteUpload, saveUpload } from '../storage/files';
import { postPetty } from './petty';
import { Actor } from './supply.service';

const IMAGE_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const TX = { timeout: 60_000, maxWait: 10_000 };

/** المشتريات النقدية من الفروع: القائمة ومراجعة المحاسب وصورة الإيصال */
@Injectable()
export class PettyService {
  constructor(private readonly prisma: PrismaService) {}

  async list(a: Actor, f: { status?: string; branchId?: string; from?: string; to?: string; limit?: number }) {
    const where: Prisma.PettyPurchaseWhereInput = {
      companyId: a.companyId,
      ...(f.status ? { status: f.status } : {}),
      ...(f.branchId ? { branchId: f.branchId } : a.branchIds ? { branchId: { in: a.branchIds } } : {}),
      ...(f.from || f.to ? { businessDate: { ...(f.from ? { gte: new Date(f.from) } : {}), ...(f.to ? { lte: new Date(f.to) } : {}) } } : {}),
    };
    const rows = await this.prisma.pettyPurchase.findMany({
      where, orderBy: { createdAt: 'desc' }, take: Math.min(f.limit ?? 100, 300),
      include: { lines: { include: { item: { select: { name: true, baseUnit: true, purchaseUnit: true, purchaseFactor: true } } } } },
    });
    const [branches, users] = await Promise.all([
      this.prisma.branch.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.branchId))] } }, select: { id: true, name: true } }),
      this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.flatMap((r) => [r.createdById, r.decidedById].filter((x): x is string => !!x)))] } }, select: { id: true, name: true } }),
    ]);
    const nameOf = (xs: { id: string; name: string }[], id: string | null) => (id ? xs.find((x) => x.id === id)?.name ?? null : null);
    return rows.map((r) => ({
      ...r,
      branchName: nameOf(branches, r.branchId),
      createdByName: nameOf(users, r.createdById),
      decidedByName: nameOf(users, r.decidedById),
      lines: r.lines.map((l) => ({
        id: l.id, itemId: l.itemId, name: l.item.name, quantity: l.quantity.toString(), total: l.total,
        baseUnit: l.item.baseUnit, purchaseUnit: l.item.purchaseUnit, purchaseFactor: l.item.purchaseFactor.toString(),
      })),
    }));
  }

  private async load(a: Actor, id: string) {
    const p = await this.prisma.pettyPurchase.findFirst({ where: { id, companyId: a.companyId }, include: { lines: true } });
    if (!p || (a.branchIds && !a.branchIds.includes(p.branchId))) throw new NotFoundException('المشتريات غير موجودة');
    return p;
  }

  /**
   * المحاسب: اعتماد (تدخل المخزون بسعرها) أو رفض (لا تدخل المخزون، ويبقى المبلغ مصروفًا نثريًا من الدرج).
   * الدرج لا يتأثر في الحالتين: النقد خرج فعلًا.
   */
  async decide(a: Actor, id: string, approve: boolean, note?: string) {
    const p = await this.load(a, id);
    if (p.status !== 'PENDING') throw new ConflictException('المشتريات ليست بانتظار المراجعة');
    if (!approve && !note?.trim()) throw new BadRequestException('اكتب سبب الرفض');
    if (approve && p.lines.reduce((s, l) => s + l.total, 0) !== p.total) {
      throw new BadRequestException('أصناف المشتريات لا تساوي المبلغ المصروف، لا يمكن اعتمادها — ارفضها ليبقى المبلغ مصروفًا نثريًا');
    }
    await this.prisma.$transaction(async (tx) => {
      const n = await tx.pettyPurchase.updateMany({
        where: { id, status: 'PENDING' },
        data: { status: approve ? 'APPROVED' : 'REJECTED', decidedById: a.userId ?? null, decidedAt: new Date(), decisionNote: note?.trim() || null },
      });
      if (!n.count) throw new ConflictException('تغيّرت حالة المشتريات، أعد التحميل');
      if (approve) await postPetty(tx, id, a.userId ?? null);
    }, TX);
    return (await this.list(a, {})).find((r) => r.id === id) ?? { id };
  }

  /** صورة الإيصال (من الكاشير أو اللوحة). إن كانت تنتظر الصورة فقط تُعتمد بوصولها */
  async attachReceipt(a: Actor, id: string, file: { mimetype: string; buffer: Buffer } | undefined) {
    const p = await this.load(a, id);
    if (!file) throw new BadRequestException('لم يُرسل ملف');
    const ext = IMAGE_TYPES[file.mimetype];
    if (!ext) throw new BadRequestException('الصيغ المسموحة: JPG, PNG, WEBP');
    const url = `/uploads/petty/${id}-${randomUUID().slice(0, 8)}.${ext}`;
    await saveUpload(this.prisma, url, file.mimetype, file.buffer);
    await deleteUpload(this.prisma, p.receiptUrl);
    await this.prisma.$transaction(async (tx) => {
      await tx.pettyPurchase.update({ where: { id }, data: { receiptUrl: url } });
      if (p.status === 'PENDING' && p.pendingReason === 'NO_RECEIPT') {
        const n = await tx.pettyPurchase.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'APPROVED', pendingReason: null } });
        if (n.count) await postPetty(tx, id, null);
      }
    }, TX);
    return { id, receiptUrl: url };
  }
}
