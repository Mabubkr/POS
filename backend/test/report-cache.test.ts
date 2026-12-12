/**
 * كاش تقرير المبيعات (30 ثانية على الإنتاج): لا يغيّر الأرقام، يشارك الحساب بين الطلبات المتطابقة،
 * ولا يخلط منشأة بأخرى ولا فلترًا بآخر. بدونه (REPORT_CACHE_MS=0، وهو الافتراضي خارج الإنتاج) كل طلب طازج.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, paidOrder, sameBusinessDayAgo, seed, settle, shift, startApp } from './helpers';
import { reportCacheMs, ttlCache } from '../src/common/ttl-cache';

describe('ttlCache', () => {
  it('نتيجة حديثة تُعاد بلا إعادة حساب، وttl صفر يعني بلا كاش', async () => {
    const c = ttlCache<number>();
    let n = 0;
    const f = async () => ++n;
    assert.equal(await c('k', 1000, f), 1);
    assert.equal(await c('k', 1000, f), 1);
    assert.equal(await c('other', 1000, f), 2);
    assert.equal(await c('k', 0, f), 3, 'ttl صفر يتجاوز الكاش');
    assert.equal(await c('k', 1000, f), 1, 'وما خُزّن لم يتأثر');
  });

  it('طلبان متزامنان متطابقان يشتركان في حساب واحد، والخطأ لا يُخزَّن', async () => {
    const c = ttlCache<number>();
    let n = 0;
    const slow = async () => { n++; await new Promise((r) => setTimeout(r, 30)); return 7; };
    assert.deepEqual(await Promise.all([c('k', 1000, slow), c('k', 1000, slow), c('k', 1000, slow)]), [7, 7, 7]);
    assert.equal(n, 1);
    let tries = 0;
    const flaky = async () => { if (++tries === 1) throw new Error('boom'); return 9; };
    await assert.rejects(() => c('e', 1000, flaky), /boom/);
    assert.equal(await c('e', 1000, flaky), 9, 'المحاولة التالية تحسب من جديد');
  });

  it('تنتهي الصلاحية، والمدة الافتراضية: صفر خارج الإنتاج و30 ثانية عليه', async () => {
    const c = ttlCache<number>();
    let n = 0;
    await c('k', 20, async () => ++n);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(await c('k', 20, async () => ++n), 2);
    const keep = { ms: process.env.REPORT_CACHE_MS, env: process.env.NODE_ENV };
    delete process.env.REPORT_CACHE_MS;
    process.env.NODE_ENV = 'test';
    assert.equal(reportCacheMs(), 0);
    process.env.NODE_ENV = 'production';
    assert.equal(reportCacheMs(), 30_000);
    process.env.REPORT_CACHE_MS = '0';
    assert.equal(reportCacheMs(), 0);
    process.env.NODE_ENV = keep.env;
    if (keep.ms === undefined) delete process.env.REPORT_CACHE_MS; else process.env.REPORT_CACHE_MS = keep.ms;
  });
});

describe('كاش تقرير المبيعات عبر الخادم', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let P: Record<string, string>;
  let today = '';
  let shiftId = '';
  const url = () => `/admin/reports/sales?from=${today}&to=${today}`;

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    P = bearer(other.ownerToken);
    const s = shift(f, sameBusinessDayAgo(3600_000));
    shiftId = s.id;
    assert.equal((await call('POST', '/sync/push', { shifts: [s], orders: [paidOrder(f, s.id)] }, f.deviceHeaders)).s, 200);
    await settle(c, f.companyId);
    today = (await call('GET', '/admin/business-days', undefined, O)).j.today;
  });
  after(async () => {
    delete process.env.REPORT_CACHE_MS;
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('مع الكاش: نفس الرقم بايتًا ببايت وإن تغيّرت المبيعات خلال المدة؛ وبدونه تظهر المبيعات الجديدة', async () => {
    delete process.env.REPORT_CACHE_MS; // افتراضي الاختبار: بلا كاش
    const fresh0 = await call('GET', url(), undefined, O);
    assert.equal(fresh0.s, 200);

    process.env.REPORT_CACHE_MS = '60000';
    const first = await call('GET', url(), undefined, O);
    assert.deepEqual(first.j, fresh0.j, 'الكاش لا يغيّر الناتج');
    // بيع جديد داخل مدة الكاش: لا يظهر بعد
    const more = paidOrder(f, shiftId, { gross: 2300 });
    assert.equal((await call('POST', '/sync/push', { shifts: [], orders: [more] }, f.deviceHeaders)).s, 200);
    await settle(c, f.companyId);
    const cached = await call('GET', url(), undefined, O);
    assert.deepEqual(cached.j, first.j, 'ضمن المدة يُعاد المخزَّن');
    // الفلتر مفتاح مختلف: لا يأخذ من الكاش
    const filtered = await call('GET', `${url()}&branchId=${f.branch2Id}`, undefined, O);
    assert.equal(filtered.j.totals.total, 0);
    // المنشأة الأخرى لا ترى أرقام هذه
    const foreign = await call('GET', url(), undefined, P);
    assert.equal(foreign.j.totals.total, 0);

    // بلا كاش: المبيعات الجديدة ظاهرة، والفرق هو الطلب الجديد بالضبط
    process.env.REPORT_CACHE_MS = '0';
    const now = await call('GET', url(), undefined, O);
    assert.equal(now.j.totals.total, first.j.totals.total + 2300);
    assert.equal(now.j.totals.orders, first.j.totals.orders + 1);
  });
});
