/**
 * تقارير المبيعات ومركز التقارير (specs/coverage-map.md، P2 بند 13):
 * كل تقرير في الكتالوج يعمل بكل تجميعاته وفلاتره (بما فيها القيم العدائية)، وأرقام تقرير المبيعات متسقة،
 * والتحقق من المدخلات، والنطاق (فرع واحد / منشأة أخرى / صلاحية التقرير).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { bearer, cleanup, client, Ctx, Fixture, paidOrder, sameBusinessDayAgo, seed, settle, shift, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';

interface CatalogRow { id: string; title: string; group: string; filters: string[]; groupBy?: { key: string }[]; perm?: string[] }

describe('مصفوفة التقارير', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let today = '';
  let catalog: CatalogRow[] = [];
  let refundId = '';

  const tokenFor = async (perms: string[], name: string, branchId?: string) => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `${name} ${f.tag}`, permissions: perms } });
    const u = await c.prisma.user.create({
      data: { companyId: f.companyId, roleId: role.id, name, email: `${name}.${f.tag}@test.local`, passwordHash: 'x', ...(branchId ? { dataScope: 'BRANCHES' as const } : {}) },
    });
    if (branchId) await c.prisma.userBranch.create({ data: { userId: u.id, branchId } });
    return bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: perms, tv: u.tokenVersion }));
  };
  const rep = (id: string, q = '', h = O) => call('GET', `/admin/report-center/${id}?from=${today}&to=${today}${q ? '&' + q : ''}`, undefined, h);

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    // يوم اليوم: بيع 11.50 + 23.00، ومرتجع كامل للأول، وطلب ملغى
    const s = shift(f, sameBusinessDayAgo(3600_000));
    const a = paidOrder(f, s.id);
    const b = paidOrder(f, s.id, { gross: 2300 });
    const r = await call('POST', '/sync/push', { shifts: [s], orders: [a, b] }, f.deviceHeaders);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const ref = paidOrder(f, s.id, { extra: { status: 'REFUNDED', refundOfId: a.id } });
    refundId = ref.id;
    const r2 = await call('POST', '/sync/push', { shifts: [], orders: [ref] }, f.deviceHeaders);
    assert.equal(r2.j.orders[0].result === 'rejected' ? r2.j.orders[0].reason : 'ok', 'ok');
    await settle(c, f.companyId);
    // طلب في فرع آخر ليتأكد عزل نطاق المشرف
    const o2 = await c.prisma.order.findFirstOrThrow({ where: { companyId: f.companyId } });
    const o3 = await c.prisma.order.findFirstOrThrow({ where: { companyId: f.companyId } });
    await c.prisma.businessDay.create({ data: { companyId: f.companyId, branchId: f.branch2Id, date: o3.businessDate, status: 'OPEN' } });
    const o2id = randomUUID();
    await c.prisma.order.create({
      data: {
        id: o2id, companyId: f.companyId, branchId: f.branch2Id, deviceId: f.deviceId, userId: f.ownerId, orderNumber: 77, type: 'TAKEAWAY', status: 'PAID',
        subtotal: 1000, vatAmount: 150, total: 1150, createdAt: new Date(), paidAt: new Date(), businessDate: o2.businessDate,
      },
    });
    await c.prisma.payment.create({ data: { id: randomUUID(), orderId: o2id, method: 'CASH', amount: 1150, createdAt: new Date() } });
    today = (await call('GET', '/admin/business-days', undefined, O)).j.today;
    catalog = (await call('GET', '/admin/report-center', undefined, O)).j;
    assert.ok(catalog.length >= 60, `الكتالوج ${catalog.length}`);
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('M1: كل تقرير يعمل بتجميعاته وفلاتره المشروعة والعدائية بلا 500', async () => {
    const hostile = [`product=${encodeURIComponent("'; DROP TABLE \"Order\"; --")}`, 'product=%25', 'invoice=_', `customer=${encodeURIComponent('\\')}`, `invoice=${encodeURIComponent('x'.repeat(500))}`];
    const legit = `userId=${f.ownerId}&deviceId=${f.deviceId}&categoryId=${f.categoryId}&type=TAKEAWAY&hourFrom=0&hourTo=23&includeRefunds=0&discountOnly=1&refundsOnly=1`;
    const bad: string[] = [];
    for (const d of catalog) {
      const variants = ['', legit, ...hostile, ...(d.groupBy ?? []).map((g) => `groupBy=${g.key}`)];
      for (const q of variants) {
        const r = await rep(d.id, q);
        if (r.s !== 200 || !Array.isArray(r.j?.rows) || !Array.isArray(r.j?.columns)) bad.push(`${d.id} [${q.slice(0, 40)}] → ${r.s} ${JSON.stringify(r.j).slice(0, 120)}`);
      }
    }
    assert.deepEqual(bad, [], `تقارير فشلت:\n${bad.join('\n')}`);
  });

  it('M2: تقرير المبيعات: الأرقام متسقة بين الإجمالي والتجميعات والمرتجع صافٍ', async () => {
    const r = await call('GET', `/admin/reports/sales?from=${today}&to=${today}`, undefined, O);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const t = r.j.totals;
    // 1150 + 2300 + 1150 (فرع 2) − مرتجع 1150
    assert.equal(t.total, 3450, JSON.stringify(t));
    assert.equal(t.refundTotal, 1150);
    assert.equal(t.refundOrders, 1);
    assert.equal(t.subtotal + t.vat, t.total, 'قبل الضريبة + الضريبة = الإجمالي');
    const sum = (rows: { total: number }[]) => rows.reduce((s, x) => s + x.total, 0);
    assert.equal(sum(r.j.byBranch), t.total);
    assert.equal(sum(r.j.daily), t.total);
    assert.equal(sum(r.j.byUser), t.total);
    assert.equal(sum(r.j.byChannel), t.total);
    assert.equal(r.j.byTender.reduce((s: number, x: { total: number }) => s + x.total, 0), t.total, 'طرق الدفع صافية');
    // الفلتر بفرع
    const one = await call('GET', `/admin/reports/sales?from=${today}&to=${today}&branchId=${f.branch2Id}`, undefined, O);
    assert.equal(one.j.totals.total, 1150);
    // طلب المرتجع نفسه يظهر في تقرير المرتجعات ولا يضاعف الفواتير
    assert.equal(t.orders, 3, 'فواتير مدفوعة: اثنتان في الفرع الأول وواحدة في الثاني');
    assert.ok(refundId);
  });

  it('M3: المدخلات: تواريخ غير صحيحة وبداية بعد النهاية ومعرّفات فاسدة وتقرير مجهول', async () => {
    const bad = ['2026-02-31', '2026-13-01', '2026-00-10', 'abc', '2026-1-1'];
    for (const d of bad) {
      for (const p of [`/admin/report-center/01?from=${d}&to=${today}`, `/admin/reports/sales?from=${d}&to=${today}`, `/admin/business-days?from=${d}&to=${today}`]) {
        const r = await call('GET', p, undefined, O);
        assert.equal(r.s, 400, `${p} → ${r.s} ${JSON.stringify(r.j).slice(0, 100)}`);
      }
    }
    assert.equal((await rep('01', 'branchId=not-a-uuid')).s, 400);
    assert.equal((await call('GET', `/admin/report-center/01?from=${today}&to=2000-01-01`, undefined, O)).s, 400);
    assert.equal((await call('GET', `/admin/reports/sales?from=${today}&to=2000-01-01`, undefined, O)).s, 400);
    assert.equal((await call('GET', '/admin/report-center/999', undefined, O)).s, 404);
    assert.equal((await call('GET', '/admin/report-center/..%2F..%2Fx', undefined, O)).s, 404);
    assert.equal((await rep('01', 'hourFrom=99&hourTo=abc')).s, 200, 'ساعة غير صالحة تُتجاهل');
  });

  it('M4: النطاق: صلاحية التقرير، ومشرف الفرع الواحد، ومعرّفات منشأة أخرى', async () => {
    // بلا reports.view
    const none = await tokenFor(['orders.create'], 'بلا-تقارير');
    assert.equal((await call('GET', '/admin/report-center', undefined, none)).s, 403);
    assert.equal((await rep('01', '', none)).s, 403);
    assert.equal((await call('GET', `/admin/reports/sales?from=${today}&to=${today}`, undefined, none)).s, 403);
    // reports.view فقط: التقارير ذات الصلاحية الإضافية لا تظهر ولا تُشغَّل
    const viewer = await tokenFor(['reports.view'], 'مشاهد-تقارير');
    const list = (await call('GET', '/admin/report-center', undefined, viewer)).j as CatalogRow[];
    const restricted = catalog.filter((d) => d.perm?.length);
    for (const d of restricted) {
      assert.ok(!list.some((x) => x.id === d.id), `التقرير ${d.id} ظاهر بلا صلاحيته`);
      assert.equal((await rep(d.id, '', viewer)).s, 403, `التقرير ${d.id}`);
    }
    // مشرف فرع واحد: أرقام فرعه فقط، وطلب فرع آخر لا يعيد شيئًا
    const mgr = await tokenFor(['reports.view'], 'مدير-فرع-تقارير', f.branchId);
    const mine = await call('GET', `/admin/reports/sales?from=${today}&to=${today}`, undefined, mgr);
    assert.equal(mine.j.totals.total, 2300, `فرعه فقط: ${JSON.stringify(mine.j.totals)}`);
    const foreign = await call('GET', `/admin/reports/sales?from=${today}&to=${today}&branchId=${f.branch2Id}`, undefined, mgr);
    assert.ok(foreign.s !== 200 || foreign.j.totals.total === 0, `فرع آخر: ${JSON.stringify(foreign.j).slice(0, 150)}`);
    const inv = await rep('01', `branchId=${f.branch2Id}`, mgr);
    assert.ok(inv.s !== 200 || inv.j.rows.length === 0, `تقرير 01 لفرع آخر: ${inv.s} ${JSON.stringify(inv.j).slice(0, 150)}`);
    // معرّفات من منشأة أخرى لا تكشف شيئًا ولا تُفشل
    const foreignIds = `branchId=${other.branchId}&userId=${other.ownerId}&deviceId=${other.deviceId}&categoryId=${other.categoryId}`;
    for (const d of catalog.filter((x) => !x.perm?.length)) {
      const r = await rep(d.id, foreignIds);
      assert.ok(r.s === 200 || r.s === 404 || r.s === 403, `${d.id}: ${r.s}`);
      if (r.s === 200) assert.equal(r.j.rows.filter((x: Record<string, unknown>) => JSON.stringify(x).includes(f.tag)).length, 0, `${d.id} سرّب بيانات منشأتنا لفلتر خارجي`);
    }
    const sales = await call('GET', `/admin/reports/sales?from=${today}&to=${today}&branchId=${other.branchId}`, undefined, O);
    assert.ok(sales.s !== 200 || sales.j.totals.total === 0);
  });

  it('M5: فترة طويلة جدًا: تنجح أو تُرفض برسالة، لا 500', async () => {
    const bad: string[] = [];
    for (const d of catalog.filter((x) => !x.perm?.length)) {
      const r = await call('GET', `/admin/report-center/${d.id}?from=2000-01-01&to=${today}`, undefined, O);
      if (![200, 400].includes(r.s)) bad.push(`${d.id}: ${r.s} ${JSON.stringify(r.j).slice(0, 100)}`);
    }
    assert.deepEqual(bad, []);
  });
});
