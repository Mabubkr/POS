/**
 * الملخص الذكي ينبّه إلى وردية مفتوحة من يوم سابق (مبيعاتها تُنسب لليوم القديم فتغيب عن لوحة اليوم).
 * (الملخص مخزَّن 30 دقيقة لكل نطاق، فكل حالة تحتاج شركة جديدة.)
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';

describe('تنبيه الوردية المفتوحة من يوم سابق', () => {
  let c: Ctx;
  let call: ReturnType<typeof client>;
  const fixtures: Fixture[] = [];

  before(async () => {
    c = await startApp();
    call = client(c.base);
  });
  after(async () => {
    for (const f of fixtures) await cleanup(c.prisma, f);
    await c.close();
  });

  const digest = async (f: Fixture) => {
    const r = await call('GET', '/admin/insights/digest', undefined, bearer(f.ownerToken));
    assert.equal(r.s, 200, JSON.stringify(r.j));
    return (r.j.lines as { text: string; tone: string; link?: string }[]);
  };
  const mkShift = async (f: Fixture, ageMs: number, closed: boolean) => {
    const openedAt = new Date(Date.now() - ageMs);
    await c.prisma.shift.create({
      data: {
        id: randomUUID(), branchId: f.branchId, deviceId: f.deviceId, userId: f.ownerId, openedAt, openingCash: 0,
        closedAt: closed ? new Date() : null, businessDate: new Date(openedAt.toISOString().slice(0, 10) + 'T00:00:00Z'),
      },
    });
  };

  it('وردية مفتوحة من قبل يومين تظهر في الملخص', async () => {
    const f = await seed(c.prisma);
    fixtures.push(f);
    await mkShift(f, 2 * 86400_000, false);
    const hit = (await digest(f)).find((l) => l.text.includes('مفتوحة من يوم سابق'));
    assert.ok(hit, 'يجب أن يظهر سطر الوردية القديمة');
    assert.equal(hit!.tone, 'bad');
    assert.equal(hit!.link, '/days');
  });

  it('لا تنبيه إذا أُغلقت الوردية أو كانت حديثة (أقل من 12 ساعة)', async () => {
    const f = await seed(c.prisma);
    fixtures.push(f);
    await mkShift(f, 2 * 86400_000, true);
    await mkShift(f, 3 * 3600_000, false);
    assert.ok(!(await digest(f)).some((l) => l.text.includes('مفتوحة من يوم سابق')));
  });
});
