import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Fx } from '../inventory/fx';
import { businessDay, journal, nextNumber, revalue } from '../inventory/ledger';
import { PrismaService } from '../prisma/prisma.service';
import { clearSupplyDocument, supplyLines } from '../zatca/supply-egs';
import { flowOf, shortDecision, SupplyFlow } from './flow';
import type { Actor } from './supply.service';

type Tx = Prisma.TransactionClient;
const TX = { timeout: 60_000, maxWait: 10_000 };

interface NoteLine { lineId: string; itemId: string; quantity: Fx; net: number }
type Req = { id: string; companyId: string; branchId: string; sourceId: string; franchiseeId: string | null; number: string; netAmount: number; taxRateBp: number; invoiceNumber: string | null };

/** حالة الإشعار حسب الإعداد. اليدوي لا يُلغى بـ OFF: يمر بالاعتماد */
function statusFor(f: SupplyFlow['franchiseShort'], source: 'SHORTAGE' | 'MANUAL', invoiceNet: number, net: number): 'APPROVED' | 'PENDING' | null {
  if (source === 'SHORTAGE') return shortDecision(f, invoiceNet, net);
  return shortDecision(f.mode === 'OFF' ? { ...f, mode: 'APPROVAL' } : f, invoiceNet, net);
}

/**
 * إنشاء إشعار دائن على فاتورة توريد امتياز (داخل معاملة).
 * يُرحَّل فورًا إن سمح الإعداد، وإلا ينتظر اعتماد المالية. null = لا إشعار (الإعداد OFF لنقص الاستلام).
 */
export async function createCreditNote(
  tx: Tx, r: Req, v: { source: 'SHORTAGE' | 'MANUAL' | 'PRICE'; reason: string; lines: NoteLine[]; userId: string | null; status?: 'APPROVED' | 'PENDING' },
) {
  const lines = v.lines.filter((l) => l.net > 0);
  const net = lines.reduce((s, l) => s + l.net, 0);
  if (!net) return null;
  const company = await tx.company.findUniqueOrThrow({ where: { id: r.companyId }, select: { supplyFlow: true } });
  // خصم السعر عند الاستلام يقرر حالته إعداد «سعر الاستلام»، لا إعداد نقص الاستلام
  const status = v.status ?? statusFor(flowOf(company.supplyFlow).franchiseShort, v.source === 'PRICE' ? 'MANUAL' : v.source, r.netAmount, net);
  if (!status) return null;
  const vat = Math.round((net * r.taxRateBp) / 10000);
  const note = await tx.supplyCreditNote.create({
    data: {
      companyId: r.companyId, requestId: r.id, number: await nextNumber(tx, r.companyId, 'SUPPLY_CREDIT_NOTE', 'CN'),
      source: v.source, status, reason: v.reason, taxRateBp: r.taxRateBp, netAmount: net, vatAmount: vat, totalAmount: net + vat,
      createdById: v.userId, ...(status === 'APPROVED' ? { decidedAt: new Date() } : {}),
      lines: { create: lines.map((l) => ({ lineId: l.lineId, itemId: l.itemId, quantity: l.quantity.toFixed(4), netAmount: l.net })) },
    },
  });
  if (status === 'APPROVED') await postCreditNote(tx, note.id, r);
  return note;
}

/**
 * الترحيل: ذمة الامتياز تنقص، والإيراد والضريبة ينقصان من المستودع المصدر.
 * التخفيض اليدوي للسعر يخفّض أيضًا قيمة مخزون الفرع (متوسط تكلفته) بما لا يزال عنده من الصنف.
 */
async function postCreditNote(tx: Tx, noteId: string, r: Req) {
  const n = await tx.supplyCreditNote.findUniqueOrThrow({ where: { id: noteId }, include: { lines: true } });
  // تخفيض السعر (يدوي أو عند الاستلام) يخفّض قيمة المخزون؛ النقص لا يمسّه لأنه لم يدخل الرصيد أصلًا
  if (n.source !== 'SHORTAGE') {
    for (const l of n.lines) {
      await revalue(tx, { companyId: r.companyId, branchId: r.branchId, itemId: l.itemId, type: 'COST_VARIANCE', refType: 'SUPPLY_CREDIT', refId: n.id, refLineId: l.lineId, note: n.number }, -l.netAmount);
    }
  }
  await journal(tx, {
    companyId: r.companyId, branchId: r.sourceId, date: await businessDay(tx, r.companyId, r.sourceId), refType: 'SUPPLY_CREDIT', refId: n.id,
    memo: `إشعار دائن ${n.number} على فاتورة توريد ${r.invoiceNumber ?? ''} — ${r.number}`,
    lines: [
      { account: '4200', amount: n.netAmount, branchId: r.sourceId },
      { account: '2200', amount: n.vatAmount, branchId: r.sourceId },
      { account: '1200', amount: -n.totalAmount, branchId: r.branchId, franchiseeId: r.franchiseeId! },
    ],
  });
  // الإشعار على فاتورة مصدّقة يُصدَّق هو أيضًا (قياسي 381 يشير للفاتورة الأصلية)؛ فواتير ما قبل التفعيل لا مرجع مصدّقًا لها
  const original = await tx.supplyZatcaDoc.findFirst({ where: { requestId: r.id, creditNoteId: null }, select: { id: true } });
  if (original && r.invoiceNumber) {
    const names = await tx.inventoryItem.findMany({ where: { id: { in: n.lines.map((l) => l.itemId) } }, select: { id: true, name: true } });
    await clearSupplyDocument(tx, {
      companyId: r.companyId, requestId: r.id, creditNoteId: n.id, type: 'CREDIT_NOTE', number: n.number,
      sourceId: r.sourceId, franchiseeId: r.franchiseeId!,
      lines: supplyLines(
        n.lines.map((l) => ({ name: names.find((i) => i.id === l.itemId)?.name ?? 'صنف', quantity: Number(l.quantity), net: l.netAmount })),
        n.taxRateBp, n.vatAmount,
      ),
      subtotal: n.netAmount, vatAmount: n.vatAmount, total: n.totalAmount,
      billingReference: r.invoiceNumber, creditReason: n.reason,
    });
  }
}

const reqSelect = { id: true, companyId: true, branchId: true, sourceId: true, franchiseeId: true, number: true, netAmount: true, taxRateBp: true, invoiceNumber: true, status: true } as const;

@Injectable()
export class CreditNotesService {
  constructor(private readonly prisma: PrismaService) {}

  private inScope(a: Actor, r: { branchId: string; sourceId: string; franchiseeId?: string | null }) {
    if (a.franchiseeId && r.franchiseeId !== a.franchiseeId) return false;
    return !a.branchIds || a.branchIds.includes(r.branchId) || a.branchIds.includes(r.sourceId);
  }
  /** الإشعار الدائن يخفّض ما على شركة الامتياز: تصدره وتعتمده المنشأة، لا الامتياز */
  private seller(a: Actor) {
    if (a.franchiseeId) throw new ForbiddenException('الإشعار الدائن تصدره المنشأة وتعتمده؛ شركة الامتياز تطّلع عليه فقط');
  }

  async list(a: Actor, f: { status?: string; requestId?: string; skip?: number; take?: number }) {
    const rows = await this.prisma.supplyCreditNote.findMany({
      where: {
        companyId: a.companyId, ...(f.status ? { status: f.status } : {}), ...(f.requestId ? { requestId: f.requestId } : {}),
        ...(a.branchIds || a.franchiseeId ? { request: {
          ...(a.branchIds ? { OR: [{ branchId: { in: a.branchIds } }, { sourceId: { in: a.branchIds } }] } : {}),
          ...(a.franchiseeId ? { franchiseeId: a.franchiseeId } : {}),
        } } : {}),
      },
      orderBy: { createdAt: 'desc' }, skip: f.skip ?? 0, take: f.take ?? 200,
      include: { lines: true, request: { select: { number: true, invoiceNumber: true, branchId: true, sourceId: true, franchiseeId: true, totalAmount: true } } },
    });
    const mine = rows.filter((r) => this.inScope(a, r.request));
    const [branches, items, users] = await Promise.all([
      this.prisma.branch.findMany({ where: { id: { in: [...new Set(mine.map((r) => r.request.branchId))] } }, select: { id: true, name: true } }),
      this.prisma.inventoryItem.findMany({ where: { id: { in: [...new Set(mine.flatMap((r) => r.lines.map((l) => l.itemId)))] } }, select: { id: true, name: true, baseUnit: true } }),
      this.prisma.user.findMany({ where: { id: { in: [...new Set(mine.flatMap((r) => [r.createdById, r.decidedById].filter((x): x is string => !!x)))] } }, select: { id: true, name: true } }),
    ]);
    return mine.map((r) => ({
      ...r,
      branchName: branches.find((b) => b.id === r.request.branchId)?.name ?? '',
      createdByName: users.find((u) => u.id === r.createdById)?.name ?? null,
      decidedByName: users.find((u) => u.id === r.decidedById)?.name ?? null,
      lines: r.lines.map((l) => ({ ...l, quantity: l.quantity.toString(), name: items.find((i) => i.id === l.itemId)?.name ?? '', baseUnit: items.find((i) => i.id === l.itemId)?.baseUnit ?? '' })),
    }));
  }

  /** المالية: تخفيض سعر/تسوية على فاتورة توريد امتياز (بمبلغ لكل سطر قبل الضريبة) */
  async createManual(a: Actor, requestId: string, v: { reason: string; lines: { lineId: string; amount: number }[] }) {
    this.seller(a);
    if (!v.reason?.trim()) throw new BadRequestException('اكتب سبب الإشعار الدائن');
    return this.prisma.$transaction(async (tx) => {
      // قفل الطلب: إشعاران متزامنان على السطر نفسه يتسلسلان، فيرى الثاني مجموع الأول قبل فحص تجاوز قيمة السطر
      await tx.$queryRaw`SELECT id FROM "SupplyRequest" WHERE id = ${requestId}::uuid AND "companyId" = ${a.companyId}::uuid FOR UPDATE`;
      const r = await tx.supplyRequest.findFirst({ where: { id: requestId, companyId: a.companyId }, select: { ...reqSelect, lines: true } });
      if (!r) throw new NotFoundException('الطلب غير موجود');
      if (!this.inScope(a, r)) throw new ForbiddenException('هذا الطلب خارج نطاق صلاحيتك');
      if (!r.franchiseeId || !r.invoiceNumber) throw new BadRequestException('الإشعار الدائن لفواتير توريد الامتياز فقط');
      if (!['ISSUED', 'RECEIVED'].includes(r.status)) throw new BadRequestException('الطلب بلا فاتورة توريد بعد');
      const prev = await tx.supplyCreditNoteLine.groupBy({
        by: ['lineId'], where: { note: { requestId, status: { not: 'REJECTED' } } }, _sum: { netAmount: true },
      });
      const lines: NoteLine[] = [];
      for (const g of v.lines) {
        if (!(g.amount > 0)) continue;
        const l = r.lines.find((x) => x.id === g.lineId);
        if (!l) throw new BadRequestException('سطر غير موجود في الطلب');
        const used = prev.find((p) => p.lineId === l.id)?._sum.netAmount ?? 0;
        if (used + g.amount > l.lineAmount) throw new BadRequestException('مجموع الإشعارات على السطر يتجاوز قيمته في الفاتورة');
        lines.push({ lineId: l.id, itemId: l.itemId, quantity: Fx.of(0), net: Math.round(g.amount) });
      }
      if (!lines.length) throw new BadRequestException('أدخل مبلغًا لسطر واحد على الأقل');
      return createCreditNote(tx, r, { source: 'MANUAL', reason: v.reason.trim(), lines, userId: a.userId ?? null });
    }, TX);
  }

  async decide(a: Actor, id: string, approve: boolean, note?: string) {
    this.seller(a);
    if (!approve && !note?.trim()) throw new BadRequestException('اكتب سبب الرفض');
    await this.prisma.$transaction(async (tx) => {
      const n = await tx.supplyCreditNote.findFirst({ where: { id, companyId: a.companyId }, include: { request: { select: reqSelect } } });
      if (!n || !this.inScope(a, n.request)) throw new NotFoundException('الإشعار غير موجود');
      const done = await tx.supplyCreditNote.updateMany({
        where: { id, status: 'PENDING' },
        data: { status: approve ? 'APPROVED' : 'REJECTED', decidedById: a.userId ?? null, decidedAt: new Date(), decisionNote: note?.trim() || null },
      });
      if (!done.count) throw new ConflictException('الإشعار ليس بانتظار الاعتماد');
      if (approve) await postCreditNote(tx, id, n.request);
    }, TX);
    return (await this.list(a, {})).find((x) => x.id === id);
  }
}
