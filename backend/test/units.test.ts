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

describe('يوم العمل بمنطقة الفرع الزمنية', () => {
  it('دبي (+4): 3:30 ص محليًا قبل بداية 4:00 تتبع اليوم السابق', () => {
    assert.equal(ymd(businessDateOf(new Date('2026-11-16T23:30:00Z'), 240, 'Asia/Dubai')), '2026-11-16');
    assert.equal(ymd(businessDateOf(new Date('2026-11-17T00:30:00Z'), 240, 'Asia/Dubai')), '2026-11-17');
    assert.equal(dayBounds(new Date('2026-11-17T00:00:00Z'), 240, 'Asia/Dubai').start.toISOString(), '2026-11-17T00:00:00.000Z');
  });
  it('نيويورك: البداية تتبع التوقيت الصيفي، ويوم التحويل 23 أو 25 ساعة', () => {
    // الشتاء -5، الصيف -4
    assert.equal(dayBounds(new Date('2026-01-15T00:00:00Z'), 240, 'America/New_York').start.toISOString(), '2026-01-15T09:00:00.000Z');
    assert.equal(dayBounds(new Date('2026-07-15T00:00:00Z'), 240, 'America/New_York').start.toISOString(), '2026-07-15T08:00:00.000Z');
    const spring = dayBounds(new Date('2026-03-08T00:00:00Z'), 0, 'America/New_York');
    assert.equal(spring.end.getTime() - spring.start.getTime(), 23 * 3600_000);
    const fall = dayBounds(new Date('2026-11-01T00:00:00Z'), 0, 'America/New_York');
    assert.equal(fall.end.getTime() - fall.start.getTime(), 25 * 3600_000);
    // 11:30 م مساءً محليًا = 04:30 UTC من اليوم التالي، وتبقى لليوم نفسه
    assert.equal(ymd(businessDateOf(new Date('2026-07-16T03:30:00Z'), 0, 'America/New_York')), '2026-07-15');
  });
  it('الرياض افتراضيًا كما كانت', () => {
    assert.equal(ymd(businessDateOf(new Date('2026-11-16T23:00:00Z'), 240, 'Asia/Riyadh')), '2026-11-16');
  });
});
