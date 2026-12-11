import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { exclusive } from '../prisma/job-lease';
import { LoyaltyService } from '../loyalty/loyalty.service';
import { StockService } from '../inventory/stock.service';
import { ZatcaService } from '../zatca/zatca.service';
import { DeviceDocInput } from '../zatca/device-documents';
import { recordOrderFlags } from './order-checks';

/**
 * م6 — ما بعد مزامنة الطلب بطابور مضمون (outbox):
 *  • حفظ الطلب (أو تغيير حالته) يُصفّر postedAt في نفس المعاملة، ومعه مستندات الهيئة التي وقّعها الجهاز.
 *  • المعالجة: مستندات الهيئة ← خصم/إعادة المخزون ← تنبيهات السلامة، ثم يُختم postedAt.
 *  • تعثّر أي خطوة (أو توقف الخادم بين الخطوات) يترك postedAt فارغًا، فيعيدها الطابور كل دقيقة
 *    مهما قدم الطلب — لا حدّ «آخر 3 أيام». كل خطوة لا تتكرر (فحص ما تمّ قبلها).
 *  • الحجز (postClaimAt) يمنع معالجة الطلب مرتين في وقت واحد (الطلب نفسه والطابور، أو نسختان من الخادم).
 */
const CLAIM_MS = 5 * 60_000;
/** «لم يُعالج بعد» بصيغة لا يستعملها المخطِّط مع الفهرس الجزئي (انظر claim) */
const NOT_POSTED = Prisma.sql`COALESCE("postedAt", 'epoch'::timestamp) = 'epoch'::timestamp`;
const BATCH = 200;

@Injectable()
export class OrderPostService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('OrderPost');
  private timer?: NodeJS.Timeout;
  private running = false;
  private lastError: string | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly zatca: ZatcaService,
    private readonly stock: StockService,
    private readonly loyalty: LoyaltyService,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => exclusive(this.prisma, 'order.post', 55_000, () => this.drain()).catch((e) => this.log.error(e)), 60_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** يحجز الطلب للمعالجة: ينجح لواحد فقط حتى تنتهي المعالجة أو تنقضي مهلة الحجز */
  private async claim(id: string, force = false) {
    // ح-02/ح-06: «لم يُعالج» مكتوب بصيغة لا يطابقها فهرس الطابور الجزئي (WHERE "postedAt" IS NULL)، فيُقرأ الطلب
    // بمفتاحه مباشرة. بالصيغة المعتادة كان المخطِّط يختار الفهرس الجزئي ويمر على كل الطابور لكل طلب
    // (30 ألف طلب منتظر بعد انقطاع = 0.3 ثانية للحجز الواحد، فتصريف الطابور ساعات).
    const n = force
      ? await this.prisma.$executeRaw`UPDATE "Order" SET "postClaimAt" = now() WHERE id = ${id}::uuid AND ${NOT_POSTED}`
      : await this.prisma.$executeRaw`
      UPDATE "Order" SET "postClaimAt" = now()
      WHERE id = ${id}::uuid AND ${NOT_POSTED}
        AND ("postClaimAt" IS NULL OR "postClaimAt" < now() - ${`${CLAIM_MS / 1000} seconds`}::interval)`;
    return n === 1;
  }

  /**
   * ح-02: دفعة كبيرة (جهاز عاد بعد انقطاع) تُحفظ أولًا ويُرد عليها، ثم تُعالج هنا في الخلفية حتى ينتهي الطابور
   * — بدل أن ينتظر الجهاز معالجة 100 طلب واحدًا واحدًا وتتأخر بقية الفروع خلفه.
   */
  private kicking = false;
  kick() {
    // الاختبارات تعمل متوازية على قاعدة واحدة: تستدعي drain لمنشأتها صراحةً
    if (this.kicking || process.env.NODE_ENV === 'test') return;
    this.kicking = true;
    setImmediate(async () => {
      try {
        for (let i = 0; i < 500; i++) {
          const n = await exclusive(this.prisma, 'order.post', 55_000, () => this.drain(false, undefined, 30));
          // دورة الطابور الدورية تعمل الآن (هنا أو في نسخة أخرى من الخادم): ننتظرها ثم نكمل
          if (n === undefined) {
            await new Promise((res) => setTimeout(res, 2000));
            continue;
          }
          if (!n) break;
        }
      } catch (e) {
        this.log.error(e);
      } finally {
        this.kicking = false;
      }
    });
  }

  /** معالجة طلب واحد. لا يرمي: الفشل يُسجَّل ويبقى الطلب في الطابور. يُرجع true إن اكتمل. */
  async process(id: string, force = false, queued = false): Promise<boolean> {
    if (!(await this.claim(id, force))) return false;
    const order = await this.prisma.order.findUnique({ where: { id }, include: { items: true } });
    if (!order) return false;
    try {
      const docs = Array.isArray(order.zatcaDeviceDocs) ? (order.zatcaDeviceDocs as unknown as DeviceDocInput[]) : undefined;
      await this.zatca.processOrder(id, docs);
      await this.stock.processOrder(id);
      await this.loyalty.processOrder(id);
      await recordOrderFlags(this.prisma, order, id, {
        ...order,
        createdAt: order.createdAt.toISOString(),
        items: order.items.map((i) => ({ ...i, modifiers: (i.modifiers as { id: string; name?: string; price?: number }[] | null) ?? null })),
      });
      // الختم لنفس الحالة ونفس المستندات فقط: إن تغيّر الطلب أثناء المعالجة (إلغاء مثلًا) يبقى في الطابور
      // ح5: مستندات الجهاز على الطلب نسخة مؤقتة — حُفظت في ZatcaDocument، فلا حاجة لها بعد الختم.
      // الختم وفك الحجز في تحديث واحد (كل تحديث لصف الطلب يكتب في كل فهارسه)
      const docsJson = order.zatcaDeviceDocs == null ? null : JSON.stringify(order.zatcaDeviceDocs);
      const count = await this.prisma.$executeRaw`
        UPDATE "Order" SET "postedAt" = now(), "zatcaDeviceDocs" = NULL, "postClaimAt" = NULL
        WHERE id = ${id}::uuid AND status = ${order.status}::"OrderStatus" AND ${NOT_POSTED}
          AND "zatcaDeviceDocs" IS NOT DISTINCT FROM ${docsJson}::jsonb`;
      const stamped = { count };
      if (count !== 1) await this.prisma.order.update({ where: { id }, data: { postClaimAt: null } });
      // من الطابور (بعد حفظ الطلب): تكلفة المخزون تغيّرت ليوم ربما أُقفل وجُمِّع — يُعاد تجميعه
      if (queued && stamped.count === 1) {
        await this.prisma.businessDay.updateMany({
          where: { branchId: order.branchId, date: order.businessDate, status: 'CLOSED', rolledAt: { not: null } },
          data: { rolledAt: null },
        });
      }
      return stamped.count === 1;
    } catch (e) {
      this.log.debug(`order ${id}: ${(e as Error).message} (سيُعاد)`);
      this.lastError = (e as Error).message;
      // يبقى محجوزًا: يُعاد بعد انقضاء مهلة الحجز (5 دقائق) لا فورًا، فلا يدور الطابور على عطل دائم
      return false;
    }
  }

  /**
   * دورة الطابور: أقدم الطلبات المنتظرة أولًا. [force] يتجاهل مهلة إعادة المحاولة (للاختبار والمنصة)،
   * و[companyId] يقصرها على منشأة واحدة (الاختبارات على قاعدة مشتركة فيها طوابير منشآت أخرى).
   */
  /** [pauseMs]: مهلة بين الطلبات (تصريف طابور كبير بعد انقطاع لا يستهلك الخادم كله على حساب مبيعات الفروع الآن) */
  async drain(force = false, companyId?: string, pauseMs = 0) {
    if (this.running) return 0;
    this.running = true;
    let done = 0;
    try {
      const rows = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
        SELECT id::text FROM "Order"
        WHERE "postedAt" IS NULL AND (${force} OR "postClaimAt" IS NULL OR "postClaimAt" < now() - ${`${CLAIM_MS / 1000} seconds`}::interval)
          AND (${companyId ?? null}::uuid IS NULL OR "companyId" = ${companyId ?? null}::uuid)
        ORDER BY "syncedAt", "createdAt" LIMIT ${BATCH}`);
      this.lastError = null;
      for (const r of rows) {
        if (await this.process(r.id, force, true)) done++;
        if (pauseMs) await new Promise((res) => setTimeout(res, pauseMs));
      }
      if (rows.length) {
        const msg = `طابور الطلبات: اكتمل ${done} من ${rows.length}${this.lastError ? ` — آخر خطأ: ${this.lastError}` : ''}`;
        if (done < rows.length) this.log.warn(msg);
        else this.log.log(msg);
      }
    } finally {
      this.running = false;
    }
    return done;
  }

  /** عدد الطلبات المنتظرة وأقدمها (لمتابعة المنصة) */
  async backlog() {
    const [r] = await this.prisma.$queryRaw<{ n: number; oldest: Date | null }[]>`
      SELECT COUNT(*)::int AS n, MIN("syncedAt") AS oldest FROM "Order" WHERE "postedAt" IS NULL`;
    return r;
  }
}
