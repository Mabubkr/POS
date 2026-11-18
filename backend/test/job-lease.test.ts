/**
 * ث5 — المهام الخلفية تعمل على نسخة خادم واحدة: الإجارة لا تُحجز مرتين، وتنتقل بعد انتهائها أو تحريرها.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { acquireLease, exclusive, releaseLease } from '../src/prisma/job-lease';

describe('حجز المهام الخلفية', () => {
  const prisma = new PrismaClient();
  const name = `test.${randomUUID()}`;
  after(async () => {
    await prisma.jobLease.deleteMany({ where: { name: { startsWith: name } } });
    await prisma.$disconnect();
  });

  it('نسختان: الأولى تحجز، والثانية تُرفض حتى تُحرَّر', async () => {
    assert.equal(await acquireLease(prisma, name, 60_000, 'A'), true);
    assert.equal(await acquireLease(prisma, name, 60_000, 'B'), false);
    assert.equal(await acquireLease(prisma, name, 60_000, 'A'), true, 'الحاجزة تجدد إجارتها');
    await releaseLease(prisma, name, 'A');
    assert.equal(await acquireLease(prisma, name, 60_000, 'B'), true);
  });

  it('إجارة منتهية (توقفت النسخة الحاجزة) تأخذها نسخة أخرى', async () => {
    const n = `${name}.exp`;
    assert.equal(await acquireLease(prisma, n, 1, 'A'), true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(await acquireLease(prisma, n, 60_000, 'B'), true);
  });

  it('تشغيلان متزامنان لنفس المهمة: واحد فقط يعمل', async () => {
    const n = `${name}.run`;
    let runs = 0;
    const job = () => exclusive(prisma, n, 60_000, async () => { runs++; await new Promise((r) => setTimeout(r, 50)); });
    // نفس النسخة تجدد إجارتها، فنحاكي نسختين بتشغيل الثانية بحاجز آخر أثناء عمل الأولى
    const first = job();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(await acquireLease(prisma, n, 60_000, 'other-instance'), false);
    await first;
    assert.equal(runs, 1);
  });
});
