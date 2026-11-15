import { Logger } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;
const log = new Logger('Rollup');

/**
 * تجميعات المبيعات اليومية لكل فرع: تُبنى من الطلبات عند إقفال يوم العمل (وعند تغيّر يوم مقفل).
 * التقارير تقرأ الأيام التي لها rolledAt من التجميعات، وغيرها من الطلبات مباشرة — فالنتيجة دائمًا مطابقة.
 */
export const ZERO = '00000000-0000-0000-0000-000000000000';
export const HOUR_SQL = (col: string) => Prisma.raw(`EXTRACT(HOUR FROM (${col} AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Riyadh'))::int`);

export async function rollupDays(db: PrismaClient, days: { id: string; branchId: string; date: Date }[]) {
  if (!days.length) return 0;
  const vals = Prisma.join(days.map((d) => Prisma.sql`(${d.branchId}::uuid, ${d.date.toISOString().slice(0, 10)}::date)`));
  const P = Prisma.sql`WITH p(b, d) AS (VALUES ${vals})`;
  const S = Prisma.sql`CASE WHEN o.status = 'REFUNDED' THEN -1 ELSE 1 END`;
  const JOIN = Prisma.sql`FROM "Order" o JOIN p ON o."branchId" = p.b AND o."businessDate" = p.d WHERE o.status IN ('PAID', 'REFUNDED')`;
  await db.$transaction(async (tx) => {
    for (const t of ['SalesDayOrder', 'SalesDayHour', 'SalesDayLine', 'SalesDayPayment', 'SalesDayCost']) {
      await tx.$executeRaw`${P} DELETE FROM ${Prisma.raw(`"${t}"`)} a USING p WHERE a."branchId" = p.b AND a."businessDate" = p.d`;
    }
    // الملغى (s = 0) يُحفظ لعدّه فقط؛ كل المقاييس مضروبة في s أو مفلترة بها
    await tx.$executeRaw`${P}
      INSERT INTO "SalesDayOrder" ("branchId", "businessDate", type, "userId", "deviceId", "providerKey", s, "companyId", "deliveryProviderId", cnt, subtotal, discount, "vatAmount", total)
      SELECT o."branchId", o."businessDate", o.type, o."userId", o."deviceId", COALESCE(o."deliveryProviderId", ${ZERO}::uuid),
        CASE o.status WHEN 'REFUNDED' THEN -1 WHEN 'VOIDED' THEN 0 ELSE 1 END, o."companyId", o."deliveryProviderId",
        COUNT(*), SUM(o.subtotal), SUM(o.discount), SUM(o."vatAmount"), SUM(o.total)
      FROM "Order" o JOIN p ON o."branchId" = p.b AND o."businessDate" = p.d WHERE o.status IN ('PAID', 'REFUNDED', 'VOIDED')
      GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9`;
    await tx.$executeRaw`${P}
      INSERT INTO "SalesDayHour" ("branchId", "businessDate", hr, type, s, "companyId", cnt, subtotal, discount, "vatAmount", total)
      SELECT o."branchId", o."businessDate", ${HOUR_SQL('o."createdAt"')}, o.type, ${S}, o."companyId", COUNT(*), SUM(o.subtotal), SUM(o.discount), SUM(o."vatAmount"), SUM(o.total)
      ${JOIN} GROUP BY 1, 2, 3, 4, 5, 6`;
    // الخصم والضريبة يُوزَّعان على أسطر الفاتورة بنسبة صافي كل سطر (نفس قاعدة محرك التقارير)
    await tx.$executeRaw`${P}
      INSERT INTO "SalesDayLine" ("branchId", "businessDate", "productId", type, s, "companyId", quantity, gross, net, disc, vat)
      SELECT "branchId", "businessDate", "productId", type, s, "companyId", SUM(quantity), SUM(gross), SUM(net), SUM(disc), SUM(vat)
      FROM (
        SELECT o."branchId", o."businessDate", i."productId", o.type, ${S} AS s, o."companyId", i.quantity, i."lineTotal" AS gross,
          COALESCE(i."lineTotal"::numeric * o.subtotal / NULLIF(SUM(i."lineTotal") OVER (PARTITION BY o.id), 0), 0) AS net,
          COALESCE(i."lineTotal"::numeric * o.discount / NULLIF(SUM(i."lineTotal") OVER (PARTITION BY o.id), 0), 0) AS disc,
          COALESCE(i."lineTotal"::numeric * o."vatAmount" / NULLIF(SUM(i."lineTotal") OVER (PARTITION BY o.id), 0), 0) AS vat
        FROM "Order" o JOIN p ON o."branchId" = p.b AND o."businessDate" = p.d JOIN "OrderItem" i ON i."orderId" = o.id
        WHERE o.status IN ('PAID', 'REFUNDED')
      ) l GROUP BY 1, 2, 3, 4, 5, 6`;
    await tx.$executeRaw`${P}
      INSERT INTO "SalesDayPayment" ("branchId", "businessDate", method, "tenderKey", hr, s, "companyId", "tenderId", cnt, amount)
      SELECT o."branchId", o."businessDate", pay.method, COALESCE(pay."tenderId", ${ZERO}::uuid), ${HOUR_SQL('o."createdAt"')}, ${S}, o."companyId", pay."tenderId",
        COUNT(*), SUM(pay.amount)
      FROM "Order" o JOIN p ON o."branchId" = p.b AND o."businessDate" = p.d JOIN "Payment" pay ON pay."orderId" = o.id
      WHERE o.status IN ('PAID', 'REFUNDED') GROUP BY 1, 2, 3, 4, 5, 6, 7, 8`;
    await tx.$executeRaw`${P}
      INSERT INTO "SalesDayCost" ("branchId", "businessDate", "companyId", cogs)
      SELECT o."branchId", o."businessDate", o."companyId", -SUM(m.value)
      FROM "Order" o JOIN p ON o."branchId" = p.b AND o."businessDate" = p.d JOIN "StockMovement" m ON m."refType" = 'ORDER' AND m."refId" = o.id
      WHERE o.status IN ('PAID', 'REFUNDED') GROUP BY 1, 2, 3`;
    await tx.businessDay.updateMany({ where: { id: { in: days.map((d) => d.id) } }, data: { rolledAt: new Date() } });
  }, { timeout: 120_000 });
  return days.length;
}

/** الأيام المقفلة التي لم تُجمَّع بعد (بيانات قديمة، أو يوم تغيّر بعد إقفاله) — على دفعات */
export async function rollupPending(db: PrismaClient, max = 2000) {
  let done = 0;
  while (done < max) {
    const days = await db.businessDay.findMany({
      where: { status: 'CLOSED', rolledAt: null }, orderBy: { date: 'desc' }, take: 100, select: { id: true, branchId: true, date: true },
    });
    if (!days.length) break;
    try {
      done += await rollupDays(db, days);
    } catch (e) {
      log.warn(`rollup: ${(e as Error).message}`);
      break;
    }
  }
  return done;
}
