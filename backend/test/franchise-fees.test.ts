/**
 * مستحقات الامتياز (specs/coverage-map.md، البند P0 رقم 4): الحساب من صافي مبيعات الفرع (قبل الضريبة)،
 * حد الدعاية، ضريبة 15%، الإصدار والتثبيت والتكرار والفرق المتأخر، رقم SAP والإلغاء، الفترة الربعية،
 * الصلاحيات ونطاق شركة الامتياز وعزل المنشآت. الطلبات حقيقية عبر المزامنة في الشهر الماضي.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, paidOrder, seed, settle, shift, startApp } from './helpers';
import { hashPassword, signJwt } from '../src/auth/crypto';

/** الشهر السابق لليوم (مكتمل دائمًا) بصيغة YYYY-MM، ويوم 10 منه */
const now = new Date();
const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
const MONTH = prev.toISOString().slice(0, 7);
const DAY10 = `${MONTH}-10T09:00:00.000Z`; // 12:00 ظهرًا بالرياض: يوم العمل نفسه
const CURRENT = now.toISOString().slice(0, 7);

describe('مستحقات الامتياز', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let fr: string, frQ: string, frEmpty: string;
  let lateOrderShift: string;

  const list = async (month = MONTH, h = O) => call('GET', `/admin/franchise-fees?month=${month}`, undefined, h);
  const rowOf = async (id = fr, month = MONTH, h = O) => (await list(month, h)).j.rows.find((r: { franchisee: { id: string } }) => r.franchisee.id === id);
  const issue = (franchiseeId = fr, month = MONTH, h = O) => call('POST', '/admin/franchise-fees/issue', { month, franchiseeId }, h);
  const push = async (orders: unknown[], shifts: unknown[] = []) => {
    const r = await call('POST', '/sync/push', { shifts, orders }, f.deviceHeaders);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    for (const o of r.j.orders) assert.equal(o.result, 'accepted', JSON.stringify(o));
    await settle(c, f.companyId);
  };

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);

    // 5% رسوم، 2% دعاية بحد 100.00 ر.س (10000 هللة)
    fr = (await c.prisma.franchisee.create({ data: { companyId: f.companyId, code: `FA${f.tag}`.slice(0, 20), name: 'امتياز أ', royaltyBp: 500, marketingBp: 200, marketingThreshold: 10000 } })).id;
    frQ = (await c.prisma.franchisee.create({ data: { companyId: f.companyId, code: `FQ${f.tag}`.slice(0, 20), name: 'امتياز ربعي', feePeriod: 'QUARTERLY', royaltyBp: 300 } })).id;
    frEmpty = (await c.prisma.franchisee.create({ data: { companyId: f.companyId, code: `FE${f.tag}`.slice(0, 20), name: 'بلا فروع' } })).id;
    // فرع الكاشير يتبع الامتياز أ منذ زمن بعيد
    await c.prisma.branch.update({ where: { id: f.branchId }, data: { ownership: 'FRANCHISE', franchiseeId: fr } });
    await c.prisma.branchOwnership.create({ data: { companyId: f.companyId, branchId: f.branchId, ownership: 'FRANCHISE', franchiseeId: fr, fromDate: new Date('2020-01-01T00:00:00Z') } });

    const s = shift(f, `${MONTH}-10T06:00:00.000Z`);
    lateOrderShift = s.id;
    const a = paidOrder(f, s.id, { gross: 11500, createdAt: DAY10 }); // صافي 10000
    const b = paidOrder(f, s.id, { gross: 5750, createdAt: DAY10 }); // صافي 5000
    const r = paidOrder(f, s.id, { gross: 2300, createdAt: DAY10 }); // صافي 2000 يتحول لمسترجع
    await push([a, b, r], [s]);
    await c.prisma.order.update({ where: { id: r.id }, data: { status: 'REFUNDED' } });
  });
  after(async () => {
    await c.prisma.branchOwnership.deleteMany({ where: { branchId: f.branchId } });
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  it('F1: الحساب: صافي المبيعات − المسترجع، 5% رسوم، 2% دعاية (الحد محقق)، ضريبة 15% على المجموع', async () => {
    const row = await rowOf();
    assert.ok(row, 'كشف شركة الامتياز ظاهر');
    // صافي 10000 + 5000 − 2000 = 13000
    assert.equal(row.netSales, 13000);
    assert.equal(row.royalty, 650);
    assert.equal(row.marketing, 260);
    assert.equal(row.subtotal, 910);
    assert.equal(row.vat, 137); // 136.5 تقريب
    assert.equal(row.total, 1047);
    assert.equal(row.total, row.subtotal + row.vat);
    assert.equal(row.complete, true);
    assert.equal(row.issued, null);
    const b = row.branches.find((x: { branchId: string }) => x.branchId === f.branchId);
    assert.deepEqual([b.invoices, b.sales, b.refunds, b.net, b.reached], [2, 15000, 2000, 13000, true]);
  });

  it('F2: دون حد الدعاية لا دعاية، والرسوم تبقى', async () => {
    await c.prisma.franchisee.update({ where: { id: fr }, data: { marketingThreshold: 20000 } });
    const row = await rowOf();
    assert.equal(row.marketing, 0);
    assert.equal(row.royalty, 650);
    assert.equal(row.total, 650 + Math.round(650 * 0.15));
    assert.equal(row.branches[0].reached, false);
    await c.prisma.franchisee.update({ where: { id: fr }, data: { marketingThreshold: 10000 } });
  });

  it('F3: الفترة الربعية تغطي ربع الشهر المختار', async () => {
    const [y, m] = MONTH.split('-').map(Number);
    const q = Math.floor((m - 1) / 3);
    const row = await rowOf(frQ);
    assert.equal(row.period, `${y}-Q${q + 1}`);
    assert.equal(row.start, `${y}-${String(q * 3 + 1).padStart(2, '0')}-01`);
    assert.equal(row.branches.length, 0);
  });

  it('F4: لا إصدار لفترة لم تنتهِ، ولا بصيغة خاطئة، ولا لشركة مجهولة أو بلا فروع', async () => {
    assert.equal((await issue(fr, CURRENT)).s, 400, 'الشهر الجاري لم ينتهِ');
    assert.equal((await issue(fr, '2026-13')).s, 400);
    assert.equal((await issue(fr, 'abc')).s, 400);
    assert.equal((await issue('00000000-0000-4000-8000-000000000000')).s, 404);
    assert.equal((await issue(frEmpty)).s, 400, 'لا فروع');
    const foreign = await c.prisma.franchisee.create({ data: { companyId: other.companyId, code: `FX${other.tag}`.slice(0, 20), name: 'غريب' } });
    assert.equal((await issue(foreign.id)).s, 404, 'امتياز منشأة أخرى');
  });

  it('F5: الإصدار يثبّت الأرقام، والتكرار مرفوض، والطلب المتأخر يظهر فرقًا ولا يغيّر الكشف الصادر', async () => {
    const r = await issue();
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.match(r.j.number, /^FS-/);
    assert.deepEqual([r.j.netSales, r.j.royalty, r.j.marketing, r.j.vat, r.j.total], [13000, 650, 260, 137, 1047]);
    assert.equal((await issue()).s, 400, 'الفترة صدرت');

    // مبيعات تصل بعد الإصدار: صافي 4000 → رسوم 200 + دعاية 80 + ضريبة 42 = 322
    const late = paidOrder(f, lateOrderShift, { gross: 4600, createdAt: DAY10 });
    await push([late]);
    const row = await rowOf();
    assert.equal(row.issued.number, r.j.number);
    assert.equal(row.issued.snapshot.total, 1047, 'الكشف الصادر ثابت');
    assert.equal(row.total, 1047 + 322);
    assert.equal(row.issued.lateDiff, 322);
  });

  it('F6: رقم SAP يُحفظ ويُمسح، والإلغاء مرفوض مع وجوده ويحتاج سببًا، ثم يعاد الإصدار برقم جديد', async () => {
    const cur = (await rowOf()).issued;
    const sap = await call('PUT', `/admin/franchise-fees/${cur.id}/sap`, { sapInvoiceNo: ' INV-900 ' }, O);
    assert.equal(sap.s, 200, JSON.stringify(sap.j));
    assert.equal(sap.j.sapInvoiceNo, 'INV-900');
    assert.equal((await call('DELETE', `/admin/franchise-fees/${cur.id}`, { reason: 'خطأ في الأرقام' }, O)).s, 400, 'له فاتورة SAP');
    await call('PUT', `/admin/franchise-fees/${cur.id}/sap`, { sapInvoiceNo: '' }, O);
    assert.equal((await call('DELETE', `/admin/franchise-fees/${cur.id}`, { reason: 'ab' }, O)).s, 400, 'سبب قصير');
    assert.equal((await call('DELETE', `/admin/franchise-fees/${cur.id}`, { reason: 'إعادة إصدار بالفرق المتأخر' }, O)).s, 200);
    assert.equal((await call('DELETE', `/admin/franchise-fees/${cur.id}`, { reason: 'إلغاء مكرر' }, O)).s, 404, 'ملغى أصلًا');

    const again = await issue();
    assert.equal(again.s, 201, JSON.stringify(again.j));
    assert.notEqual(again.j.number, cur.number);
    assert.equal(again.j.total, 1047 + 322, 'الكشف الجديد يشمل الطلب المتأخر');

    const hist = await call('GET', `/admin/franchise-fees/history/${fr}`, undefined, O);
    assert.equal(hist.s, 200);
    const old = hist.j.find((h: { id: string }) => h.id === cur.id);
    assert.equal(old.voidReason, 'إعادة إصدار بالفرق المتأخر');
    assert.ok(old.voidedAt);
    assert.equal(hist.j.filter((h: { voidedAt: string | null }) => !h.voidedAt).length, 1);
  });

  it('F7: إصدار متزامن لنفس الفترة يصدر كشفًا واحدًا فقط', async () => {
    // فترة جديدة نظيفة: ربعي بفرع (الفرع الثاني) وشهر فيه طلب
    // آخر شهر من ربع مكتمل (الربع الذي سبق الربع الحالي)
    const month2 = new Date(Date.UTC(now.getUTCFullYear(), Math.floor(now.getUTCMonth() / 3) * 3 - 1, 1)).toISOString().slice(0, 7);
    await c.prisma.branchOwnership.create({ data: { companyId: f.companyId, branchId: f.branch2Id, ownership: 'FRANCHISE', franchiseeId: frQ, fromDate: new Date('2020-01-01T00:00:00Z') } });
    await c.prisma.branch.update({ where: { id: f.branch2Id }, data: { ownership: 'FRANCHISE', franchiseeId: frQ } });
    const both = await Promise.all([1, 2, 3, 4, 5].map(() => issue(frQ, month2)));
    const ok = both.filter((r) => r.s === 201).length;
    const issued = await c.prisma.franchiseStatement.count({ where: { franchiseeId: frQ, voidedAt: null } });
    assert.equal(ok, 1, `نجح ${ok} من 5 طلبات: ${JSON.stringify(both.map((r) => r.j?.message ?? r.s))}`);
    assert.equal(issued, 1, `صدر ${issued} كشوف نشطة لنفس الفترة`);
  });

  it('F8: الصلاحية franchise.fees مطلوبة، ومستخدم شركة امتياز آخر لا يرى كشف أ', async () => {
    const mk = async (perms: string[], extra: Record<string, unknown>, tag: string) => {
      const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: `${tag} ${f.tag}`, permissions: perms } });
      const u = await c.prisma.user.create({
        data: { companyId: f.companyId, roleId: role.id, name: tag, email: `${tag}.${f.tag}@test.local`, passwordHash: hashPassword('Fr#12345'), ...extra },
      });
      return bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: perms, tv: u.tokenVersion }));
    };
    const none = await mk(['inventory.reports'], {}, 'nofees');
    assert.equal((await list(MONTH, none)).s, 403);
    assert.equal((await issue(fr, MONTH, none)).s, 403);

    const mine = await mk(['franchise.fees'], { dataScope: 'FRANCHISEE', scopeFranchiseeId: fr }, 'fra');
    const mineRows = (await list(MONTH, mine)).j.rows;
    assert.deepEqual(mineRows.map((r: { franchisee: { id: string } }) => r.franchisee.id), [fr]);

    const otherFr = await c.prisma.franchisee.create({ data: { companyId: f.companyId, code: `FO${f.tag}`.slice(0, 20), name: 'امتياز آخر' } });
    const theirs = await mk(['franchise.fees'], { dataScope: 'FRANCHISEE', scopeFranchiseeId: otherFr.id }, 'frb');
    const theirRows = (await list(MONTH, theirs)).j.rows;
    assert.deepEqual(theirRows.map((r: { franchisee: { id: string } }) => r.franchisee.id), [otherFr.id], 'لا يرى كشف أ');
    assert.deepEqual((await call('GET', `/admin/franchise-fees/history/${fr}`, undefined, theirs)).j, [], 'سجل أ فارغ له');
  });

  it('F9: المنشأة الأخرى لا ترى كشوفنا ولا تعدّل رقم SAP أو تلغي', async () => {
    const O2 = bearer(other.ownerToken);
    const theirRows = (await list(MONTH, O2)).j.rows as { franchisee: { id: string } }[];
    assert.ok(!theirRows.some((r) => [fr, frQ, frEmpty].includes(r.franchisee.id)), 'لا يرى شركات امتياز منشأتنا');
    assert.equal((await call('GET', `/admin/franchise-fees/history/${fr}`, undefined, O2)).j.length, 0, 'ولا سجلها');
    const mine = (await rowOf()).issued;
    assert.equal((await call('PUT', `/admin/franchise-fees/${mine.id}/sap`, { sapInvoiceNo: 'X' }, O2)).s, 404);
    assert.equal((await call('DELETE', `/admin/franchise-fees/${mine.id}`, { reason: 'محاولة إلغاء' }, O2)).s, 404);
    assert.equal((await rowOf()).issued.sapInvoiceNo, null);
  });
});
