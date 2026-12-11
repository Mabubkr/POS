/** أبطأ الشاشات وتفصيل اتصالات القاعدة: دوال خالصة (بلا قاعدة بيانات) */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mergeRoutes, normalizePath, RouteStats, SLOW_MS, sortRoutes } from '../src/platform/resources/route-stats';
import { dbAdvice, poolSize } from '../src/platform/resources/resources.service';

describe('إحصاء المسارات', () => {
  it('يجمع العدد والمتوسط والأبطأ والبطيء وأخطاء 5xx لكل مسار', () => {
    const s = new RouteStats();
    s.record('GET', '/api/a', 100, 200);
    s.record('GET', '/api/a', 900, 200);
    s.record('GET', '/api/a', 50, 500);
    const [r] = s.take();
    assert.equal(r.count, 3);
    assert.equal(r.sumMs, 1050);
    assert.equal(r.maxMs, 900);
    assert.equal(r.slow, 1);
    assert.equal(r.err5xx, 1);
  });

  it('الحد الفاصل للبطيء هو SLOW_MS (700): 699 سريع و700 بطيء', () => {
    assert.equal(SLOW_MS, 700);
    const s = new RouteStats();
    s.record('GET', '/x', 699, 200);
    s.record('GET', '/x', 700, 200);
    assert.equal(s.take()[0].slow, 1);
  });

  it('الطريقتان مختلفتان لنفس المسار، والقراءة تصفّر العدّاد', () => {
    const s = new RouteStats();
    s.record('GET', '/api/o', 10, 200);
    s.record('POST', '/api/o', 20, 201);
    assert.equal(s.take().length, 2);
    assert.equal(s.take().length, 0);
  });

  it('الترتيب: الأكثر بطئًا ثم الأثقل زمنًا، والسقف limit', () => {
    const s = new RouteStats();
    s.record('GET', '/fast', 10, 200);
    s.record('GET', '/slowest', 3000, 200);
    s.record('GET', '/slowest', 3000, 200);
    s.record('GET', '/slow-once', 800, 200);
    const rows = s.take(2);
    assert.deepEqual(rows.map((r) => r.route), ['/slowest', '/slow-once']);
  });

  it('سقف المفاتيح يحمي الذاكرة: لا تنمو بلا حدّ مع روابط عشوائية', () => {
    const s = new RouteStats();
    for (let i = 0; i < 1000; i++) s.record('GET', `/r${i}`, 5, 200);
    assert.ok(s.take(10_000).length <= 300);
  });

  it('p95 بين القيم الصحيحة', () => {
    const s = new RouteStats();
    for (let i = 1; i <= 100; i++) s.record('GET', '/p', i, 200);
    const r = s.take()[0];
    assert.ok(r.p95Ms >= 95 && r.p95Ms <= 97, `p95 ${r.p95Ms}`);
  });

  it('دمج فترات: المتوسط موزون بالعدد والأبطأ الأعلى، والترتيب بالبطيء', () => {
    const rows = mergeRoutes([
      { method: 'GET', route: '/a', count: 10, sumMs: 1000, p95Ms: 200, maxMs: 300, slow: 0, err5xx: 0 },
      { method: 'GET', route: '/a', count: 30, sumMs: 9000, p95Ms: 900, maxMs: 1500, slow: 5, err5xx: 1 },
      { method: 'GET', route: '/b', count: 5, sumMs: 100, p95Ms: 30, maxMs: 40, slow: 0, err5xx: 0 },
    ]);
    assert.equal(rows[0].route, '/a');
    assert.equal(rows[0].count, 40);
    assert.equal(rows[0].avgMs, 250);
    assert.equal(rows[0].maxMs, 1500);
    assert.equal(rows[0].p95Ms, 900);
    assert.equal(rows[0].slow, 5);
    assert.equal(rows[0].err5xx, 1);
    assert.equal(rows[1].avgMs, 20);
  });

  it('sortRoutes لا يغيّر المصفوفة الأصلية', () => {
    const a = [{ slow: 0, sumMs: 1 }, { slow: 2, sumMs: 0 }];
    sortRoutes(a);
    assert.equal(a[0].slow, 0);
  });
});

describe('توحيد الروابط غير المسجّلة', () => {
  it('المعرّفات والأرقام تصير :id و :n، والاستعلام يُحذف', () => {
    assert.equal(normalizePath('/api/v1/orders/6f1c2d3e-1111-4222-8333-444455556666/items?x=1'), '/api/v1/orders/:id/items');
    assert.equal(normalizePath('/api/v1/x/123/y'), '/api/v1/x/:n/y');
  });
  it('ملفات الواجهة تُجمَّع في مفتاح واحد', () => {
    assert.equal(normalizePath('/_next/static/chunks/abc.js'), '(ملفات الواجهة)');
    assert.equal(normalizePath('/logo.png'), '(ملفات الواجهة)');
  });
});

describe('اتصالات قاعدة البيانات', () => {
  const ok = { max: 100, pool: 5, peak: 10, idleTxBuckets: 0, buckets: 50, cacheHit: 99.5, deadlocks: 0, longestMs: 100 };
  const keys = (x: ReturnType<typeof dbAdvice>) => x.map((a) => `${a.key}:${a.level}`);

  it('قاعدة صحية: لا توصيات', () => assert.deepEqual(dbAdvice(ok), []));
  it('اتصالات 60% تنبيه و85% إجراء', () => {
    assert.deepEqual(keys(dbAdvice({ ...ok, peak: 60 })), ['db-conns:watch']);
    assert.deepEqual(keys(dbAdvice({ ...ok, peak: 85 })), ['db-conns:act']);
    assert.deepEqual(keys(dbAdvice({ ...ok, peak: 59 })), []);
  });
  it('معاملات معلّقة في 30% فأكثر من الفترات', () => {
    assert.deepEqual(keys(dbAdvice({ ...ok, idleTxBuckets: 15 })), ['db-idle-tx:watch']);
    assert.deepEqual(dbAdvice({ ...ok, idleTxBuckets: 14 }), []);
  });
  it('الكاش المنخفض لا يُنذر ببيانات قليلة (أقل من 6 ملخصات)', () => {
    assert.deepEqual(dbAdvice({ ...ok, cacheHit: 80, buckets: 3 }), []);
    assert.deepEqual(keys(dbAdvice({ ...ok, cacheHit: 80 })), ['db-cache:info']);
  });
  it('deadlock واستعلام طويل', () => {
    assert.deepEqual(keys(dbAdvice({ ...ok, deadlocks: 2, longestMs: 45_000 })), ['db-deadlocks:watch', 'db-long-query:watch']);
  });
  it('حجم التجمّع: connection_limit من الرابط وإلا الافتراضي', () => {
    assert.deepEqual(poolSize('postgresql://u:p@h/db?schema=public&connection_limit=12'), { size: 12, source: 'url' });
    assert.equal(poolSize('postgresql://u:p@h/db').source, 'default');
    assert.ok(poolSize('').size >= 3);
  });
});

import { limiter } from '../src/common/limiter';
import { withPool } from '../src/prisma/prisma.service';

describe('حدّ التزامن وحجم التجمّع', () => {
  it('limiter لا يشغّل أكثر من الحد معًا ويُنهي الكل', async () => {
    const gate = limiter(3);
    let now = 0, peak = 0;
    const out = await Promise.all(Array.from({ length: 10 }, (_, i) => gate(async () => {
      now++; peak = Math.max(peak, now);
      await new Promise((r) => setTimeout(r, 5));
      now--;
      return i;
    })));
    assert.equal(peak, 3);
    assert.deepEqual(out, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
  it('limiter: الفشل لا يحجز الدور', async () => {
    const gate = limiter(1);
    await assert.rejects(gate(async () => { throw new Error('x'); }));
    assert.equal(await gate(async () => 7), 7);
  });
  it('withPool: يضيف 10 افتراضيًا ويحترم الرابط وDB_POOL_SIZE', () => {
    assert.equal(withPool('postgresql://h/db', 0), 'postgresql://h/db?connection_limit=10');
    assert.equal(withPool('postgresql://h/db?schema=p', 0), 'postgresql://h/db?schema=p&connection_limit=10');
    assert.equal(withPool('postgresql://h/db?connection_limit=4', 0), 'postgresql://h/db?connection_limit=4');
    assert.equal(withPool('postgresql://h/db?connection_limit=4', 20), 'postgresql://h/db?connection_limit=20');
    assert.equal(withPool(undefined, 0), undefined);
  });
});
