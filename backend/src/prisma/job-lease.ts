/**
 * ث5 — مهمة خلفية واحدة على مستوى كل الخوادم: قبل التشغيل تُحجز «إجارة» باسم المهمة في قاعدة البيانات،
 * فإن شُغّلت أكثر من نسخة من الخادم لا تتكرر الإقفالات والترحيل وإرسال الهيئة. الإجارة تنتهي تلقائيًا
 * بعد مدتها (لو توقفت النسخة الحاجزة فجأة تأخذها غيرها).
 */
import { randomUUID } from 'crypto';
import { hostname } from 'os';
import type { PrismaClient } from '@prisma/client';

/** هوية هذه النسخة من الخادم */
export const INSTANCE = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;

export async function acquireLease(prisma: Pick<PrismaClient, '$queryRaw'>, name: string, ttlMs: number, holder = INSTANCE): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ holder: string }[]>`
    INSERT INTO "JobLease" ("name", "holder", "until") VALUES (${name}, ${holder}, now() + (${ttlMs}::float8) * interval '1 millisecond')
    ON CONFLICT ("name") DO UPDATE SET "holder" = EXCLUDED."holder", "until" = EXCLUDED."until"
    WHERE "JobLease"."until" < now() OR "JobLease"."holder" = EXCLUDED."holder"
    RETURNING "holder"`;
  return rows.length === 1;
}

export async function releaseLease(prisma: Pick<PrismaClient, '$executeRaw'>, name: string, holder = INSTANCE) {
  await prisma.$executeRaw`UPDATE "JobLease" SET "until" = now() WHERE "name" = ${name} AND "holder" = ${holder}`;
}

/** يشغّل المهمة إن حجزت هذه النسخة إجارتها، وإلا يتجاوزها بصمت (نسخة أخرى تعمل عليها) */
export async function exclusive<T>(prisma: Pick<PrismaClient, '$queryRaw' | '$executeRaw'>, name: string, ttlMs: number, fn: () => Promise<T>): Promise<T | undefined> {
  if (!(await acquireLease(prisma, name, ttlMs))) return undefined;
  try {
    return await fn();
  } finally {
    await releaseLease(prisma, name).catch(() => undefined);
  }
}
