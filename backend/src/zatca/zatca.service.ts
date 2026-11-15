import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Prisma, ZatcaDocType, ZatcaDocument } from '@prisma/client';
import { sellerOf } from '../org/seller';
import { ownerAt } from '../org/ownership';
import { PrismaService } from '../prisma/prisma.service';
import {
  INITIAL_PIH, UblDocument, buildCanonicalXml, buildQr, finalXml, hashXml,
} from './ubl';
import {
  DirectProvider, HttpProviderAdapter, NotReadyError, SimulationProvider, ZatcaProvider,
} from './providers';
import { onboardDevice } from './onboarding';

const PAYMENT_MEANS: Record<string, string> = { CASH: '10', CARD: '48', ONLINE: '30', OTHER: '1' };
const MAX_ATTEMPTS = 8;

type FullOrder = Prisma.OrderGetPayload<{
  include: { items: true; payments: true; branch: { include: { company: true; franchisee: true } } };
}>;

@Injectable()
export class ZatcaService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('ZATCA');
  private timer?: NodeJS.Timeout;
  private running = false;
  private lastBackfill = 0;
  private readonly providers: Record<string, ZatcaProvider> = {
    SIMULATION: new SimulationProvider(),
    DIRECT: new DirectProvider(),
    PROVIDER: new HttpProviderAdapter(),
  };

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    this.timer = setInterval(() => this.tick().catch((e) => this.log.error(e)), 20_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** يُستدعى بعد مزامنة طلب: يصدر الفاتورة، والإشعار الدائن إن أُلغي الطلب. لا يرمي أخطاء. */
  async onOrderSynced(orderId: string) {
    try {
      await this.ensureDocuments(orderId);
    } catch (e) {
      this.log.warn(`order ${orderId}: ${(e as Error).message} (will retry)`);
    }
  }

  private async ensureDocuments(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { items: true, payments: true, branch: { include: { company: true, franchisee: true } } },
    }).then((o) => (o ? this.atSaleOwner(o) : o));
    if (!order || (order.status !== 'PAID' && order.status !== 'VOIDED' && order.status !== 'REFUNDED')) return;
    if (order.branch.company.zatcaMode === 'OFF') return;

    // المرتجع: إشعار دائن بمبلغ المرتجع فقط، مرجعه فاتورة الطلب الأصلي
    if (order.status === 'REFUNDED') {
      if (!order.refundOfId) return;
      await this.ensureDocuments(order.refundOfId);
      const original = await this.prisma.zatcaDocument.findUnique({ where: { orderId_type: { orderId: order.refundOfId, type: 'INVOICE' } } });
      if (!original) return; // الأصل لم يُصدر بعد — يُعاد لاحقًا
      await this.issue(order, 'CREDIT_NOTE', original.number);
      return;
    }

    const invoice = await this.issue(order, 'INVOICE');
    if (order.status === 'VOIDED') await this.issue(order, 'CREDIT_NOTE', invoice.number);
  }

  /** إصدار مستند مع حجز الرقم التسلسلي وسلسلة التجزئة للجهاز داخل معاملة واحدة */
  private async issue(order: FullOrder, type: ZatcaDocType, billingReference?: string) {
    const existing = await this.prisma.zatcaDocument.findUnique({
      where: { orderId_type: { orderId: order.id, type } },
    });
    if (existing) return existing;

    return this.prisma.$transaction(async (tx) => {
      // قفل صف الجهاز حتى لا يحصل مستندان على نفس الرقم
      const [dev] = await tx.$queryRaw<{ invoiceCounter: number; lastInvoiceHash: string | null }[]>`
        SELECT "invoiceCounter", "lastInvoiceHash" FROM "Device" WHERE id = ${order.deviceId}::uuid FOR UPDATE`;
      const icv = dev.invoiceCounter + 1;
      const previousHash = dev.lastInvoiceHash ?? INITIAL_PIH;
      const ubl = this.toUbl(order, type, icv, previousHash, billingReference);
      const canonical = buildCanonicalXml(ubl);
      const hash = hashXml(canonical);

      const doc = await tx.zatcaDocument.create({
        data: {
          id: ubl.uuid,
          companyId: order.companyId,
          branchId: order.branchId,
          deviceId: order.deviceId,
          orderId: order.id,
          type,
          number: ubl.number,
          icv,
          hash,
          previousHash,
          xml: finalXml(canonical),
          qrCode: buildQr(ubl, hash),
          total: order.total,
          vatAmount: order.vatAmount,
          issuedAt: ubl.issuedAt,
        },
      });
      await tx.device.update({
        where: { id: order.deviceId },
        data: { invoiceCounter: icv, lastInvoiceHash: hash },
      });
      return doc;
    });
  }

  /** البائع يوم البيع (فرع انتقلت ملكيته لاحقًا يبقى بائعه في فواتيره السابقة المالك القديم) */
  private async atSaleOwner(order: FullOrder): Promise<FullOrder> {
    const o = await ownerAt(this.prisma, order.branchId, order.businessDate);
    if (!o || (o.ownership === order.branch.ownership && (o.franchiseeId ?? null) === (order.branch.franchiseeId ?? null))) return order;
    const fr = o.franchiseeId ? await this.prisma.franchisee.findUnique({ where: { id: o.franchiseeId } }) : null;
    return { ...order, branch: { ...order.branch, ownership: o.ownership, franchiseeId: o.franchiseeId, franchisee: fr } };
  }

  private toUbl(order: FullOrder, type: ZatcaDocType, icv: number, previousHash: string, billingReference?: string): UblDocument {
    const b = order.branch;
    const c = sellerOf(b);
    const prefix = { INVOICE: 'INV', CREDIT_NOTE: 'CN', DEBIT_NOTE: 'DN' }[type];
    const mainPayment = [...order.payments].sort((x, y) => y.amount - x.amount)[0];
    return {
      type,
      // رقم الفاتورة المطبوع على الإيصال هو نفسه المُبلَّغ للهيئة؛ إلغاء الطلب كاملًا يأخذ رقمه مع -C
      number: order.invoiceNumber
        ? (type === 'CREDIT_NOTE' && order.status === 'VOIDED' ? `${order.invoiceNumber}-C` : order.invoiceNumber)
        : `${prefix}-${order.deviceId.slice(0, 4).toUpperCase()}-${String(icv).padStart(6, '0')}`,
      uuid: randomUUID(),
      issuedAt: type === 'INVOICE' ? order.paidAt ?? order.createdAt : order.voidedAt ?? new Date(),
      icv,
      previousHash,
      seller: {
        name: c.name,
        vatNumber: c.vatNumber ?? '',
        crNumber: c.crNumber,
        street: b.street,
        buildingNumber: b.buildingNumber,
        district: b.district,
        city: b.city,
        postalCode: b.postalCode,
      },
      lines: order.items.map((i) => ({
        name: i.nameSnapshot,
        quantity: i.quantity,
        net: i.lineTotal,
        vat: i.unitPrice * i.quantity - i.lineTotal,
        taxRateBp: i.taxRateBp,
      })),
      discountNet: order.discount,
      subtotal: order.subtotal,
      vatAmount: order.vatAmount,
      total: order.total,
      paymentMeansCode: PAYMENT_MEANS[mainPayment?.method ?? 'CASH'] ?? '10',
      billingReference,
      creditReason: order.voidReason ?? undefined,
    };
  }

  /** دورة العمل: إصدار المستندات الناقصة، ثم إرسال المعلّق */
  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      // البحث عن طلبات بلا مستندات كل 5 دقائق (الإصدار يتم أصلًا عند المزامنة؛ هذا لما تعثّر)
      if (Date.now() - this.lastBackfill > 5 * 60_000) {
        this.lastBackfill = Date.now();
        await this.backfill();
      }
      await this.submitPending();
    } finally {
      this.running = false;
    }
  }

  /** طلبات مدفوعة/ملغاة بدون مستندات (مثلًا طلبات قبل تفعيل الخاصية، أو تعثّر سابق) */
  private async backfill() {
    // آخر 3 أيام فقط (مهلة الإبلاغ 24 ساعة) ولكل منشأة مفعّلة: لا يمر على ملايين الطلبات القديمة (فهرس companyId, createdAt)
    const since = new Date(Date.now() - 3 * 86400_000);
    const companies = await this.prisma.company.findMany({ where: { zatcaMode: { not: 'OFF' } }, select: { id: true } });
    for (const c of companies) {
      const missing = await this.prisma.order.findMany({
        where: {
          companyId: c.id,
          createdAt: { gte: since },
          status: { in: ['PAID', 'VOIDED', 'REFUNDED'] },
          OR: [
            { status: { in: ['PAID', 'VOIDED'] }, zatcaDocuments: { none: { type: 'INVOICE' } } },
            { status: { in: ['VOIDED', 'REFUNDED'] }, zatcaDocuments: { none: { type: 'CREDIT_NOTE' } } },
          ],
        },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
        take: 100,
      });
      for (const o of missing) await this.onOrderSynced(o.id);
    }
  }

  private async submitPending() {
    const docs = await this.prisma.zatcaDocument.findMany({
      where: { status: 'PENDING', nextAttemptAt: { lte: new Date() } },
      orderBy: [{ deviceId: 'asc' }, { icv: 'asc' }],
      take: 50,
    });
    for (const doc of docs) await this.submit(doc);
  }

  async submit(doc: ZatcaDocument) {
    const order = await this.atSaleOwner(await this.prisma.order.findUniqueOrThrow({
      where: { id: doc.orderId },
      include: { items: true, payments: true, branch: { include: { company: true, franchisee: true } } },
    }));
    const company = order.branch.company;
    if (company.zatcaMode === 'OFF') return;
    const provider = this.providers[company.zatcaMode] ?? this.providers.SIMULATION;
    const device = await this.prisma.device.findUniqueOrThrow({ where: { id: doc.deviceId } });
    // نعيد بناء بيانات المستند كما صدر (نفس الرقم والـ UUID والتاريخ)
    const original = doc.type !== 'INVOICE'
      ? await this.prisma.zatcaDocument.findUnique({ where: { orderId_type: { orderId: order.refundOfId ?? doc.orderId, type: 'INVOICE' } } })
      : null;
    const ubl: UblDocument = {
      ...this.toUbl(order, doc.type, doc.icv, doc.previousHash, original?.number),
      uuid: doc.id,
      number: doc.number,
      issuedAt: doc.issuedAt,
    };
    try {
      const res = await provider.submit({ doc, ubl, device, company });
      await this.prisma.zatcaDocument.update({
        where: { id: doc.id },
        data: {
          status: res.status,
          response: res.response,
          lastError: res.status === 'REJECTED' ? JSON.stringify(res.response).slice(0, 2000) : null,
          attempts: { increment: 1 },
          submittedAt: new Date(),
          ...(res.xml ? { xml: res.xml } : {}),
          ...(res.qrCode ? { qrCode: res.qrCode } : {}),
        },
      });
    } catch (e) {
      if (e instanceof NotReadyError) {
        // الجهاز أو المزوّد غير جاهز: ننتظر 10 دقائق دون احتساب محاولة
        await this.prisma.zatcaDocument.update({
          where: { id: doc.id },
          data: { lastError: e.message, nextAttemptAt: new Date(Date.now() + 10 * 60_000) },
        });
        return;
      }
      const attempts = doc.attempts + 1;
      // إعادة المحاولة بفواصل متزايدة: 1، 2، 4، 8… دقائق
      await this.prisma.zatcaDocument.update({
        where: { id: doc.id },
        data: {
          attempts,
          lastError: (e as Error).message.slice(0, 2000),
          status: attempts >= MAX_ATTEMPTS ? 'FAILED' : 'PENDING',
          nextAttemptAt: new Date(Date.now() + 60_000 * 2 ** (attempts - 1)),
        },
      });
    }
  }

  /** ربط جهاز بمنصة فاتورة (الربط المباشر) */
  async onboard(companyId: string, deviceId: string, otp: string) {
    const result = await onboardDevice(this.prisma, companyId, deviceId, otp);
    if (result.status === 'ACTIVE') {
      // المستندات المعلّقة لهذا الجهاز تُرسل الآن
      await this.prisma.zatcaDocument.updateMany({
        where: { deviceId, status: 'PENDING' },
        data: { nextAttemptAt: new Date() },
      });
      this.tick().catch((e) => this.log.error(e));
    }
    return result;
  }

  /** إعادة المحاولة يدويًا من لوحة التحكم */
  async retry(companyId: string, id: string) {
    const doc = await this.prisma.zatcaDocument.findFirst({ where: { id, companyId } });
    if (!doc) return null;
    const reset = await this.prisma.zatcaDocument.update({
      where: { id },
      data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), lastError: null },
    });
    await this.submit(reset);
    return this.prisma.zatcaDocument.findUnique({ where: { id }, select: { id: true, status: true, lastError: true } });
  }
}
