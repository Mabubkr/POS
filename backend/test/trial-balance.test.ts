/**
 * ميزان المراجعة (SCRUM-6 وخطة specs/trial-balance.md): التوازن على مستوى المنشأة رغم قيود
 * التحويل بين الفروع والقيود بلا فرع، وفرق التحويل عند تصفية فرع، وكسور الهللة، والعزل والصلاحيات والفترة.
 * القيود تُكتب مباشرة في الدفتر: كسور الهللة وقيود الفترات الماضية لا تصنعها الواجهة بسهولة.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { bearer, cleanup, client, Ctx, Fixture, paidOrder, seed, shift, startApp } from './helpers';
import { signJwt } from '../src/auth/crypto';
import { StockService } from '../src/inventory/stock.service';
import { businessDay as ledgerDay } from '../src/inventory/ledger';
import { forgetCutoffs } from '../src/org/cutoff';

type Line = { account: string; debit?: string; credit?: string; branchId?: string | null };

describe('ميزان المراجعة', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;

  async function entry(companyId: string, date: string, lines: Line[], branchId: string | null = null) {
    await c.prisma.journalEntry.create({
      data: {
        companyId, branchId, date: new Date(date), refType: 'TEST', refId: randomUUID(), memo: 'اختبار ميزان المراجعة',
        lines: { create: lines.map((l) => ({ account: l.account, debit: l.debit ?? '0', credit: l.credit ?? '0', branchId: l.branchId ?? null })) },
      },
    });
  }
  const tb = (q: string, h = O) => call('GET', `/admin/inventory/reports/trial-balance?${q}`, undefined, h);

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);

    // أكتوبر 2025: تحويل بضاعة 2497.12 ر.س من الفرع الثاني للأول (طرف في كل فرع)
    await entry(f.companyId, '2025-10-10T12:00:00Z', [
      { account: '1100', debit: '249712', branchId: f.branchId },
      { account: '1100', credit: '249712', branchId: f.branch2Id },
    ]);
    // سداد مورد بلا فرع
    await entry(f.companyId, '2025-10-11T12:00:00Z', [{ account: '2100', debit: '50000' }, { account: '1300', credit: '50000' }]);
    // منشأة أخرى في نفس الفترة: قيد غير متوازن عمدًا، لو تسرّب لظهر في الإجماليات
    await entry(other.companyId, '2025-10-10T12:00:00Z', [{ account: '1100', debit: '999900', branchId: other.branchId }]);

    // نوفمبر 2025: قيد واحد متوازن بكسور هللة (مثل تكلفة بمتوسط مرجح)
    await entry(f.companyId, '2025-11-05T12:00:00Z', [
      { account: '1100', debit: '100.40', branchId: f.branchId },
      { account: '5100', debit: '100.40', branchId: f.branchId },
      { account: '2100', credit: '200.80', branchId: f.branchId },
    ], f.branchId);

    // ديسمبر 2025: ثلاثة أيام متتالية لاختبار حدود الفترة
    for (const [d, amt] of [['2025-12-01', '1000'], ['2025-12-02', '2000'], ['2025-12-03', '4000']] as const) {
      await entry(f.companyId, `${d}T12:00:00Z`, [{ account: '1100', debit: amt }, { account: '2100', credit: amt }]);
    }
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('B1: كل الفروع متوازن رغم التحويل بين الفروع والسداد بلا فرع', async () => {
    const r = await tb('from=2025-10-01&to=2025-10-31');
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.equal(r.j.totalDebit, 249712 + 50000);
    assert.equal(r.j.totalCredit, 249712 + 50000);
  });

  // SCRUM-6: ميزان الفرع الواحد يتوازن بصف «مخزون بالطريق» (1310) يحمل فرق التحويل، فلا يظهر «غير متوازن»
  it('B2: تصفية فرع تتوازن، وفرق التحويل في صف 1310 بالمبلغ نفسه ومعكوسًا', async () => {
    const b1 = (await tb(`from=2025-10-01&to=2025-10-31&branchId=${f.branchId}`)).j;
    const b2 = (await tb(`from=2025-10-01&to=2025-10-31&branchId=${f.branch2Id}`)).j;
    assert.equal(b1.totalDebit, b1.totalCredit);
    assert.equal(b2.totalDebit, b2.totalCredit);
    const transit = (j: { rows: { account: string; balance: number }[] }) => j.rows.find((x) => x.account === '1310')?.balance;
    assert.equal(transit(b1), -249712);
    assert.equal(transit(b2), 249712);
    // السداد بلا فرع لا يظهر في أي فرع
    assert.equal(b1.rows.some((x: { account: string }) => x.account === '2100'), false);
  });

  // B3: الإجماليات من المجاميع الدقيقة، لا من الحسابات بعد تقريب كل منها (docs/bugs/2026-12-09-trial-balance-rounding.md)
  it('B3: قيد متوازن بكسور الهللة يبقى متوازنًا في الإجمالي', async () => {
    const r = (await tb('from=2025-11-01&to=2025-11-30')).j;
    assert.equal(r.totalDebit, r.totalCredit, `مدين ${r.totalDebit} ≠ دائن ${r.totalCredit}: ${JSON.stringify(r.rows)}`);
  });

  it('B4: قيود منشأة أخرى في الفترة نفسها لا تظهر', async () => {
    const r = (await tb('from=2025-10-01&to=2025-10-31')).j;
    assert.equal(r.totalDebit, 299712);
    const o = (await tb('from=2025-10-01&to=2025-10-31', bearer(other.ownerToken))).j;
    assert.equal(o.totalDebit, 999900);
    assert.equal(o.totalCredit, 0);
  });

  it('B5: مستخدم محصور في الفرع الأول لا يقرأ ميزان الفرع الثاني', async () => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `تقارير فرع ${f.tag}`, permissions: ['inventory.reports'] } });
    const u = await c.prisma.user.create({
      data: { companyId: f.companyId, roleId: role.id, name: 'محاسب فرع', email: `tb.${f.tag}@test.local`, passwordHash: 'x', dataScope: 'BRANCHES' },
    });
    await c.prisma.userBranch.create({ data: { userId: u.id, branchId: f.branchId } });
    const B = bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: ['inventory.reports'], tv: u.tokenVersion }));

    assert.equal((await tb(`from=2025-10-01&to=2025-10-31&branchId=${f.branch2Id}`, B)).s, 403);
    const own = await tb(`from=2025-10-01&to=2025-10-31&branchId=${f.branchId}`, B);
    assert.equal(own.s, 200);
    assert.equal(own.j.totalDebit, 249712);
    assert.equal(own.j.totalCredit, 249712);
    // بلا فرع: فرعه الوحيد، لا كل المنشأة
    const none = await tb('from=2025-10-01&to=2025-10-31', B);
    assert.equal(none.s, 200);
    assert.equal(none.j.totalDebit, 249712);
    assert.equal(none.j.totalCredit, 249712);
  });

  it('B6: مستخدم بلا صلاحية التقارير يُرفض', async () => {
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `مخزون فقط ${f.tag}`, permissions: ['inventory.stock'] } });
    const u = await c.prisma.user.create({ data: { companyId: f.companyId, roleId: role.id, name: 'أمين مخزن', email: `st.${f.tag}@test.local`, passwordHash: 'x' } });
    const S = bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: ['inventory.stock'], tv: u.tokenVersion }));
    assert.equal((await tb('from=2025-10-01&to=2025-10-31', S)).s, 403);
  });

  it('B7: الفترة تشمل يوم النهاية وتستبعد ما قبل البداية', async () => {
    const r = (await tb('from=2025-12-02&to=2025-12-03')).j;
    assert.equal(r.totalDebit, 2000 + 4000);
    assert.equal(r.totalCredit, 2000 + 4000);
    const one = (await tb('from=2025-12-01&to=2025-12-01')).j;
    assert.equal(one.totalDebit, 1000);
  });
});

/**
 * B8: تكلفة طلب بعد منتصف الليل وقبل بداية يوم العمل (الإعدادات: 4:00 ص افتراضيًا) تتبع يوم عمل الطلب،
 * كما تحسبه تقارير المبيعات. طلب حقيقي عبر المزامنة بوصفة، لا قيد مكتوب يدويًا.
 */
describe('ميزان المراجعة ويوم العمل', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;

  const day = (d: Date) => d.toISOString().slice(0, 10);
  // قبل يومين 00:30 UTC = 03:30 ص بالرياض: يتبع يوم العمل السابق
  const base = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() - 2));
  const at = new Date(base.getTime() + 30 * 60_000).toISOString();
  const calendarDay = day(base);
  const businessDay = day(new Date(base.getTime() - 86400_000));
  let orderId = '';

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    const stock = c.app.get(StockService);
    const cup = await c.prisma.inventoryItem.create({ data: { companyId: f.companyId, name: `كوب ${f.tag}`, baseUnit: 'حبة' } });
    await c.prisma.stockLevel.create({ data: { itemId: cup.id, branchId: f.branchId, quantity: 10, value: 1000, lastCost: 100 } });
    await stock.setRecipe(f.companyId, f.productId, [{ itemId: cup.id, quantity: '1' }]);
    const s = shift(f, new Date(base.getTime() - 4 * 3600_000).toISOString());
    await call('POST', '/sync/push', { shifts: [s], orders: [] }, f.deviceHeaders);
    const o = paidOrder(f, s.id, { createdAt: at });
    orderId = o.id;
    const r = (await call('POST', '/sync/push', { shifts: [], orders: [o] }, f.deviceHeaders)).j.orders[0];
    assert.equal(r.result, 'accepted', JSON.stringify(r));
    await stock.processOrder(o.id);
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('B8: تكلفة طلب 3:30 ص تظهر في يوم عمله لا في اليوم التقويمي', async () => {
    // الافتراض: الخادم يضع الطلب في يوم العمل السابق (كما تراه تقارير المبيعات)
    const o = await c.prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { businessDate: true } });
    assert.equal(day(o.businessDate!), businessDay);
    const cogs = async (d: string) => {
      const r = await call('GET', `/admin/inventory/reports/trial-balance?from=${d}&to=${d}`, undefined, bearer(f.ownerToken));
      return r.j.rows.find((x: { account: string }) => x.account === '5100')?.debit ?? 0;
    };
    assert.equal(await cogs(businessDay), 100, `تكلفة الطلب ليست في يوم عمله ${businessDay}`);
    assert.equal(await cogs(calendarDay), 0, `تكلفة الطلب ظهرت في اليوم التقويمي ${calendarDay}`);
  });

  it('B9: قيود التوريد والاستلام تُؤرَّخ بيوم عمل الفرع، وإعداد الفرع يغلب إعداد المنشأة', async () => {
    // 03:30 ص بالرياض: بإعداد المنشأة (4:00 ص) يتبع اليوم السابق
    assert.equal(day(await ledgerDay(c.prisma, f.companyId, f.branchId, new Date(at))), businessDay);
    // فرع يبدأ يومه منتصف الليل: الوقت نفسه يتبع اليوم التقويمي
    await c.prisma.branch.update({ where: { id: f.branch2Id }, data: { dayCutoffMinutes: 0 } });
    forgetCutoffs(f.companyId);
    assert.equal(day(await ledgerDay(c.prisma, f.companyId, f.branch2Id, new Date(at))), calendarDay);
    // تاريخ عمود DATE (منتصف ليل UTC) كبقية المستندات
    assert.equal((await ledgerDay(c.prisma, f.companyId, f.branchId, new Date(at))).toISOString().slice(10), 'T00:00:00.000Z');
  });
});
