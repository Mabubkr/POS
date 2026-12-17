import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createPublicKey, randomUUID, verify } from 'crypto';
import { Prisma, ZatcaDocType, ZatcaDocument } from '@prisma/client';
import { sellerOf } from '../org/seller';
import { ownerAt } from '../org/ownership';
import { PrismaService } from '../prisma/prisma.service';
import { recordError } from '../platform/errors';
import { exclusive } from '../prisma/job-lease';
import {
  INITIAL_PIH, UblDocument, buildCanonicalXml, buildQr, finalXml, hashXml,
} from './ubl';
import {
  DirectProvider, HttpProviderAdapter, NotReadyError, SimulationProvider, ZatcaProvider,
} from './providers';
import { onboardDevice } from './onboarding';
import { countryOf } from '../org/countries';
import { DeviceDocInput, isB64Hash, ublFromDevice } from './device-documents';
import { assembleSigned, CertParts, certificateFromToken } from './signer';
import { certificateRef, certParts, documentXml } from './document-xml';
import { ublQuantity } from '../retail/measure';

const PAYMENT_MEANS: Record<string, string> = { CASH: '10', CARD: '48', ONLINE: '30', OTHER: '1' };
const SUBMIT_BATCH = 200;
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
    // الاختبارات تشغّل عدة نسخ متوازية على قاعدة واحدة: تستدعي الطابور بنفسها بدل المؤقت
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => exclusive(this.prisma, 'zatca.queue', 5 * 60_000, () => this.tick()).catch((e) => this.log.error(e)), 20_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** يُستدعى بعد مزامنة طلب: يصدر الفاتورة، والإشعار الدائن إن أُلغي الطلب. لا يرمي أخطاء. */
  async onOrderSynced(orderId: string, deviceDocs?: DeviceDocInput[]) {
    try {
      await this.processOrder(orderId, deviceDocs);
    } catch (e) {
      this.log.warn(`order ${orderId}: ${(e as Error).message} (will retry)`);
    }
  }

  /** مستندات الطلب: ما وقّعه الجهاز، أو ما يصدره الخادم. يرمي عند التعثّر (يعيد المحاولة طابور الطلبات) */
  async processOrder(orderId: string, deviceDocs?: DeviceDocInput[]) {
    if (deviceDocs?.length) await this.acceptDeviceDocuments(orderId, deviceDocs);
    await this.ensureDocuments(orderId);
  }

  // ───── المستندات الموقّعة على جهاز الكاشير (ح1-4) ─────

  /** شهادة الجهاز الحالية (عامة) ومفتاحه العام */
  private deviceCert(device: { zatcaToken: string | null }): CertParts | null {
    if (!device.zatcaToken) return null;
    return certParts(certificateFromToken(device.zatcaToken));
  }

  /**
   * يستلم ما وقّعه الجهاز: يعيد بناء الشكل القانوني من بيانات الجهاز، ويتحقق من التجزئة والتوقيع
   * ومطابقة المبالغ للطلب ورمز QR المطبوع، ثم يجمّع الملف الموقّع ويضعه في طابور الإرسال.
   * مستند لا يجتاز التحقق يُسجَّل «فشل» بسببه (لا يُرسل للهيئة) ليُراجع.
   */
  async acceptDeviceDocuments(orderId: string, docs: DeviceDocInput[]) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, companyId: true, branchId: true, deviceId: true, status: true, total: true, vatAmount: true },
    });
    if (!order) return;
    const device = await this.prisma.device.findUniqueOrThrow({ where: { id: order.deviceId } });
    if (!device.zatcaKeyOnDevice || !device.zatcaDeviceKey) {
      this.log.warn(`order ${orderId}: device ${device.id} sent signed documents but is not linked with an on-device key`);
      return;
    }
    const key = createPublicKey({ key: Buffer.from(device.zatcaDeviceKey, 'base64'), format: 'der', type: 'spki' });
    const cert = this.deviceCert(device);
    if (!cert) return;
    const certificateId = await certificateRef(this.prisma, order.companyId, device.id, cert.certificateBase64);

    for (const d of docs) {
      const allowed = d.type === 'INVOICE' ? ['PAID', 'VOIDED'] : d.type === 'CREDIT_NOTE' ? ['VOIDED', 'REFUNDED'] : [];
      if (!allowed.includes(order.status)) continue;
      const exists = await this.prisma.zatcaDocument.findUnique({ where: { orderId_type: { orderId, type: d.type as ZatcaDocType } } });
      if (exists) continue;

      const problems: string[] = [];
      let ubl: UblDocument;
      try {
        ubl = ublFromDevice(d.ubl);
      } catch (e) {
        this.log.warn(`order ${orderId}: ${(e as Error).message}`);
        continue; // لا يمكن حفظ مستند بلا بيانات صالحة
      }
      if (ubl.type !== d.type) problems.push('نوع المستند لا يطابق بياناته');
      const canonical = buildCanonicalXml(ubl);
      const hash = hashXml(canonical);
      if (!isB64Hash(d.hash) || hash !== d.hash) problems.push('تجزئة المستند على الخادم لا تطابق ما وقّعه الجهاز');
      let validSig = false;
      try {
        validSig = verify('sha256', Buffer.from(d.hash, 'base64'), key, Buffer.from(d.signature, 'base64'));
      } catch {
        validSig = false;
      }
      if (!validSig) problems.push('توقيع الجهاز غير صالح لمفتاحه المسجّل');
      if (ubl.total !== order.total || ubl.vatAmount !== order.vatAmount) problems.push('مبالغ المستند لا تطابق الطلب');
      const signingTime = new Date(d.signingTime);
      if (Number.isNaN(signingTime.getTime())) problems.push('وقت التوقيع غير صالح');

      const signed = problems.length ? null : assembleSigned(ubl, hash, d.signature, cert, signingTime);
      if (signed && d.qr && signed.qr !== d.qr) problems.push('رمز QR المطبوع لا يطابق المستند الموقّع');

      try {
        await this.prisma.$transaction(async (tx) => {
          await tx.zatcaDocument.create({
            data: {
              id: ubl.uuid,
              companyId: order.companyId,
              branchId: order.branchId,
              deviceId: order.deviceId,
              orderId,
              type: d.type as ZatcaDocType,
              number: ubl.number,
              icv: ubl.icv,
              hash: d.hash,
              previousHash: ubl.previousHash,
              // ح5: الملف الموقّع يُعاد بناؤه عند الحاجة؛ يُخزَّن (غير موقّع) للمستند الفاشل فقط ليُراجع
              xml: problems.length ? finalXml(canonical) : null,
              signature: d.signature,
              signingTime: Number.isNaN(signingTime.getTime()) ? null : signingTime,
              certificateId,
              qrCode: d.qr ?? signed?.qr ?? null,
              total: ubl.total,
              vatAmount: ubl.vatAmount,
              issuedAt: ubl.issuedAt,
              signedOnDevice: true,
              deviceUbl: d.ubl as Prisma.InputJsonValue,
              ...(problems.length ? { status: 'FAILED' as const, lastError: problems.join(' | ') } : {}),
            },
          });
          // عدّاد الجهاز وسلسلته على الخادم تتبع آخر ما وقّعه الجهاز (للعرض والمراجعة)
          await tx.$executeRaw`
            UPDATE "Device" SET
              "lastInvoiceHash" = CASE WHEN ${ubl.icv} >= "invoiceCounter" THEN ${d.hash} ELSE "lastInvoiceHash" END,
              "invoiceCounter" = GREATEST("invoiceCounter", ${ubl.icv})
            WHERE id = ${order.deviceId}::uuid`;
        });
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
          this.log.warn(`order ${orderId}: duplicate device document (uuid or ICV ${ubl.icv})`);
          continue;
        }
        throw e;
      }
      if (problems.length) this.log.warn(`order ${orderId}: device document rejected: ${problems.join(' | ')}`);
    }
  }

  /** مستندات صدرت عند الخادم قبل ربط الجهاز بمفتاحه ولم تُرسل: يوقّع الجهاز تجزئاتها (تصله مع المنيو) */
  async backlogFor(deviceId: string) {
    const docs = await this.prisma.zatcaDocument.findMany({
      where: { deviceId, signedOnDevice: false, status: 'PENDING' },
      orderBy: { icv: 'asc' },
      select: { id: true, hash: true },
      take: 200,
    });
    return docs;
  }

  /** تواقيع الجهاز على مستندات الخادم المعلّقة: يتحقق منها ويجمّع الملف الموقّع */
  async acceptBacklogSignatures(deviceId: string, sigs: { id: string; signature: string; signingTime: string }[]) {
    const device = await this.prisma.device.findUniqueOrThrow({ where: { id: deviceId } });
    if (!device.zatcaKeyOnDevice || !device.zatcaDeviceKey) return 0;
    const key = createPublicKey({ key: Buffer.from(device.zatcaDeviceKey, 'base64'), format: 'der', type: 'spki' });
    const cert = this.deviceCert(device);
    if (!cert) return 0;
    let n = 0;
    for (const s of sigs) {
      const doc = await this.prisma.zatcaDocument.findFirst({ where: { id: s.id, deviceId, signedOnDevice: false, status: 'PENDING' } });
      if (!doc) continue;
      let ok = false;
      try {
        ok = verify('sha256', Buffer.from(doc.hash, 'base64'), key, Buffer.from(s.signature, 'base64'));
      } catch {
        ok = false;
      }
      const time = new Date(s.signingTime);
      if (!ok || Number.isNaN(time.getTime())) continue;
      const ubl = await this.ublOf(doc);
      if (hashXml(buildCanonicalXml(ubl)) !== doc.hash) {
        await this.prisma.zatcaDocument.update({ where: { id: doc.id }, data: { lastError: 'تغيّرت بيانات الطلب بعد إصدار المستند' } });
        continue;
      }
      const signed = assembleSigned(ubl, doc.hash, s.signature, cert, time);
      await this.prisma.zatcaDocument.update({
        where: { id: doc.id },
        data: { xml: signed.xml, qrCode: signed.qr, signedOnDevice: true, lastError: null, nextAttemptAt: new Date() },
      });
      n++;
    }
    return n;
  }

  /** بيانات المستند كما صدر: من لقطة الجهاز إن وقّعه الجهاز، وإلا من الطلب */
  private async ublOf(doc: ZatcaDocument): Promise<UblDocument> {
    if (doc.deviceUbl) return ublFromDevice(doc.deviceUbl);
    const order = await this.atSaleOwner(await this.prisma.order.findUniqueOrThrow({
      where: { id: doc.orderId },
      include: { items: true, payments: true, branch: { include: { company: true, franchisee: true } } },
    }));
    const original = doc.type !== 'INVOICE'
      ? await this.prisma.zatcaDocument.findUnique({ where: { orderId_type: { orderId: order.refundOfId ?? doc.orderId, type: 'INVOICE' } } })
      : null;
    return {
      ...this.toUbl(order, doc.type, doc.icv, doc.previousHash, original?.number),
      uuid: doc.id,
      number: doc.number,
      issuedAt: doc.issuedAt,
    };
  }

  private async ensureDocuments(orderId: string) {
    // ح-02: الفحوص الخفيفة أولًا (الطلب بلا أسطره، وضع المنشأة، الدولة، ربط الجهاز) — أغلب الطلبات تنتهي هنا
    // (الربط مطفأ، أو الجهاز يوقّع بنفسه) دون قراءة الطلب كاملًا بفرعه ومنشأته وامتيازه
    const o = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true, status: true, deviceId: true, companyId: true, branchId: true, userId: true, total: true, orderNumber: true,
        branch: { select: { countryCode: true, company: { select: { zatcaMode: true } } } },
      },
    });
    if (!o || (o.status !== 'PAID' && o.status !== 'VOIDED' && o.status !== 'REFUNDED')) return;
    if (o.branch.company.zatcaMode === 'OFF') return;
    // فواتير الهيئة للفروع في السعودية فقط
    if (!countryOf(o.branch.countryCode).zatca) return;
    // الجهاز المربوط بمفتاحه يصدر مستنداته ويوقّعها بنفسه (سلسلة العدّاد ملكه): الخادم لا يصدر له
    const dev = await this.prisma.device.findUnique({ where: { id: o.deviceId }, select: { zatcaKeyOnDevice: true } });
    if (dev?.zatcaKeyOnDevice) {
      // الجهاز لم يوقّع مستند هذا الطلب (تعذّر التوقيع، أو ربط لم يكتمل عنده): لا يُصدر الخادم بدلًا منه
      // (العدّاد ملك الجهاز)، لكن لا يمر صامتًا — تنبيه في سلامة الطلبات وفي متابعة الأخطاء
      const need = o.status === 'PAID' ? 'INVOICE' : 'CREDIT_NOTE';
      const has = await this.prisma.zatcaDocument.count({ where: { orderId: o.id, type: need } });
      const flagged = has || (await this.prisma.orderFlag.count({ where: { orderId: o.id, kind: 'ZATCA_UNSIGNED' } }));
      if (!flagged) {
        await this.prisma.orderFlag.createMany({
          data: [{
            companyId: o.companyId, branchId: o.branchId, orderId: o.id, userId: o.userId, kind: 'ZATCA_UNSIGNED', amount: o.total,
            text: `${need === 'INVOICE' ? 'فاتورة' : 'إشعار دائن'} الطلب ${o.orderNumber} لم يوقّعه الجهاز ولم يُرسل للهيئة — راجع ربط الجهاز`,
          }],
        }).catch(() => undefined);
        await recordError(this.prisma, {
          source: 'SERVER', message: 'ZatcaUnsigned: طلب من جهاز مربوط بمفتاحه بلا مستند موقّع', path: 'zatca/ensureDocuments',
          companyId: o.companyId, detail: `order ${o.id} device ${o.deviceId} status ${o.status}`,
        }).catch(() => undefined);
      }
      return;
    }

    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { items: true, payments: true, branch: { include: { company: true, franchisee: true } } },
    }).then((x) => (x ? this.atSaleOwner(x) : x));
    if (!order) return;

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
        // سطر القياس (التجزئة) بالكيلو ووحدته، والعادي بعدد الحبات كما كان
        ...ublQuantity(i),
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
          importedFrom: null,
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

  /**
   * ع5 — الإرسال للهيئة بالتوازي:
   *  • حجز دفعة بـ FOR UPDATE SKIP LOCKED مع تأجيل موعدها دقيقتين (عقد إيجار): لا ترسل نسختان من الخادم
   *    نفس المستند، ومستند حُجز ثم توقف الخادم يعود للطابور بعد دقيقتين.
   *  • أجهزة مختلفة بالتوازي (ZATCA_CONCURRENCY، افتراضيًا 8)، ومستندات الجهاز الواحد بالترتيب (ICV).
   *  • يكرر الدفعات حتى يفرغ الطابور أو تمضي 15 ثانية.
   */
  async submitPending(budgetMs = 15_000) {
    const until = Date.now() + budgetMs;
    const concurrency = Math.max(1, Math.min(64, Number(process.env.ZATCA_CONCURRENCY) || 8));
    let sent = 0;
    while (Date.now() < until) {
      const claimed = await this.prisma.$queryRaw<{ id: string }[]>`
        UPDATE "ZatcaDocument" SET "nextAttemptAt" = (now() AT TIME ZONE 'UTC') + interval '2 minutes'
        WHERE id IN (
          SELECT id FROM "ZatcaDocument"
          WHERE status = 'PENDING' AND "nextAttemptAt" <= (now() AT TIME ZONE 'UTC')
            -- شركة وضعها OFF: لا شيء يُرسَل، فلا نسحب مستنداتها كل دقيقتين لنحمّل الطلب ثم نخرج (تبقى PENDING وتُستأنف حين يتغيّر الوضع)
            AND "companyId" NOT IN (SELECT id FROM "Company" WHERE "zatcaMode" = 'OFF')
          ORDER BY "deviceId", icv
          LIMIT ${SUBMIT_BATCH}
          FOR UPDATE SKIP LOCKED)
        RETURNING id::text`;
      if (!claimed.length) break;
      const docs = await this.prisma.zatcaDocument.findMany({
        where: { id: { in: claimed.map((c) => c.id) } },
        orderBy: [{ deviceId: 'asc' }, { icv: 'asc' }],
      });
      const byDevice = new Map<string, ZatcaDocument[]>();
      for (const d of docs) byDevice.set(d.deviceId, [...(byDevice.get(d.deviceId) ?? []), d]);
      const queues = [...byDevice.values()];
      const worker = async () => {
        for (let q = queues.shift(); q; q = queues.shift()) {
          for (const doc of q) {
            await this.submit(doc).catch((e) => this.log.warn(`zatca ${doc.id}: ${(e as Error).message}`));
            sent++;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, queues.length) }, worker));
      if (claimed.length < SUBMIT_BATCH) break;
    }
    return sent;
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
    const ubl = await this.ublOf(doc);
    try {
      // ح5: ملف ما وقّعه الجهاز يُعاد بناؤه (ويُتحقق من تجزئته)؛ مستند لم يُوقّع بعد لا ملف له
      const xml = doc.xml ?? (doc.signedOnDevice ? await documentXml(this.prisma, doc) : null);
      const res = await provider.submit({ doc, ubl, device, company, xml });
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
