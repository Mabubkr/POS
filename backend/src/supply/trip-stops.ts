import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

type Db = PrismaService | Prisma.TransactionClient;

/** كل المحطات سُلّمت أو تعذّرت: الرحلة انتهت */
export async function completeIfDone(db: Db, tripId: string) {
  const left = await db.tripStop.count({ where: { tripId, status: 'PENDING' } });
  if (!left) await db.trip.updateMany({ where: { id: tripId, status: 'DEPARTED' }, data: { status: 'COMPLETED', completedAt: new Date() } });
}

/**
 * استلام الفرع بالعدّ إثبات تسليم: محطة الطلب المعلّقة على رحلة خارجة تُسجَّل مسلّمة باسم المستلم.
 * يُستدعى بعد نجاح الاستلام، وفشله لا يُفشل الاستلام.
 */
export async function stopDeliveredByReceipt(db: Db, requestId: string, receivedBy: string) {
  const s = await db.tripStop.findFirst({ where: { requestId, status: 'PENDING', trip: { status: 'DEPARTED' } } });
  if (!s) return;
  await db.tripStop.update({ where: { id: s.id }, data: { status: 'DELIVERED', deliveredAt: new Date(), receivedBy, note: 'أُثبت باستلام الفرع' } });
  await completeIfDone(db, s.tripId);
}
