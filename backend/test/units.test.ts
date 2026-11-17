/** وحدات بلا قاعدة بيانات: حدود يوم العمل */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { businessDateOf, dayBounds } from '../src/org/business-day';

const ymd = (d: Date) => d.toISOString().slice(0, 10);

describe('يوم العمل', () => {
  it('ما قبل البداية يتبع اليوم السابق', () => {
    // 2:00 ص بتوقيت الرياض = 23:00 UTC من اليوم السابق
    assert.equal(ymd(businessDateOf(new Date('2026-11-16T23:00:00Z'), 240)), '2026-11-16');
    assert.equal(ymd(businessDateOf(new Date('2026-11-17T02:00:00Z'), 240)), '2026-11-17'); // 5:00 ص
  });
  it('منتصف الليل = اليوم التقويمي', () => {
    assert.equal(ymd(businessDateOf(new Date('2026-11-16T21:30:00Z'), 0)), '2026-11-17'); // 0:30 ص
  });
  it('حدود اليوم 24 ساعة تبدأ من البداية بتوقيت الرياض', () => {
    const { start, end } = dayBounds(new Date('2026-11-17T00:00:00Z'), 240);
    assert.equal(start.toISOString(), '2026-11-17T01:00:00.000Z');
    assert.equal(end.getTime() - start.getTime(), 86400_000);
  });
});
