/** تعدد الدول: دولة الفرع وعملته ومنطقته وضريبته، وما يصل الكاشير، ويوم العمل بمنطقته، وهيئة الزكاة للسعودية فقط */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { bearer, cleanup, client, Ctx, Fixture, paidOrder, seed, shift, startApp } from './helpers';
import { hashToken } from '../src/auth/device-auth.guard';
import { ZatcaService } from '../src/zatca/zatca.service';

const ymd = (d: Date) => d.toISOString().slice(0, 10);

describe('تعدد الدول', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let dubai: Record<string, string>;

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    const token = randomUUID();
    const d = await c.prisma.device.create({ data: { branchId: f.branch2Id, type: 'CASHIER', name: 'كاشير دبي', apiTokenHash: hashToken(token) } });
    dubai = { 'x-device-id': d.id, authorization: `Bearer ${token}` };
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('قائمة الدول للنموذج', async () => {
    const r = await call('GET', '/admin/countries', undefined, O);
    assert.equal(r.s, 200);
    const sa = r.j.find((x: { code: string }) => x.code === 'SA');
    assert.deepEqual([sa.currency, sa.timezone, sa.zatca], ['SAR', 'Asia/Riyadh', true]);
    assert.ok(r.j.some((x: { code: string; zatca: boolean }) => x.code === 'AE' && !x.zatca));
  });

  it('فرع في الإمارات: الضريبة إلزامية، والعملة والمنطقة من الدولة', async () => {
    const no = await call('PUT', `/admin/branches/${f.branch2Id}`, { name: 'دبي', countryCode: 'AE' }, O);
    assert.equal(no.s, 400);
    assert.match(no.j.message, /الضريبة/);
    assert.equal((await call('PUT', `/admin/branches/${f.branch2Id}`, { name: 'دبي', countryCode: 'AE', taxRateBp: 500, timezone: 'Mars/Base' }, O)).s, 400);

    const ok = await call('PUT', `/admin/branches/${f.branch2Id}`, { name: 'دبي', countryCode: 'AE', taxRateBp: 500 }, O);
    assert.equal(ok.s, 200, JSON.stringify(ok.j));
    assert.deepEqual([ok.j.countryCode, ok.j.currency, ok.j.timezone, ok.j.taxRateBp], ['AE', 'AED', 'Asia/Dubai', 500]);
  });

  it('السعودية بنسبة 15% تُحفظ افتراضية (null)', async () => {
    const r = await call('PUT', `/admin/branches/${f.branchId}`, { name: 'الفرع الأول', countryCode: 'SA', taxRateBp: 1500 }, O);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.deepEqual([r.j.countryCode, r.j.currency, r.j.taxRateBp], ['SA', 'SAR', null]);
  });

  it('منيو كاشير دبي: الدولة والعملة، وضريبة الفرع على الأصناف، بلا هيئة الزكاة', async () => {
    const m = await call('GET', '/sync/menu', undefined, dubai);
    assert.equal(m.s, 200);
    const country = m.j.store.country;
    assert.deepEqual([country.code, country.currency, country.decimals, country.taxRateBp, country.zatca], ['AE', 'AED', 2, 500, false]);
    assert.equal(m.j.store.zatca, null);
    assert.ok(m.j.products.every((p: { taxRateBp: number }) => p.taxRateBp === 500 || p.taxRateBp === 0));

    const sa = await call('GET', '/sync/menu', undefined, f.deviceHeaders);
    assert.deepEqual([sa.j.store.country.code, sa.j.store.country.taxRateBp, sa.j.store.country.zatca], ['SA', 1500, true]);
  });

  it('يوم العمل بتوقيت دبي، والدولة لا تتغير بعد أول بيع', async () => {
    // 04:30 ص بدبي (00:30 UTC) = 03:30 ص بالرياض: يوم جديد في دبي، ولو حُسب بالرياض لكان لليوم السابق
    const today = ymd(new Date(Date.now() - 2 * 86400_000));
    const at = new Date(`${today}T00:30:00.000Z`).toISOString();
    const s = { ...shift(f, at), userId: f.ownerId };
    const gross = 1050, net = 1000;
    const o = paidOrder(f, s.id, {
      createdAt: at,
      extra: {
        subtotal: net, vatAmount: gross - net, total: gross,
        items: [{ id: randomUUID(), productId: f.productId, nameSnapshot: 'إسبريسو', quantity: 1, unitPrice: gross, taxRateBp: 500, lineTotal: net }],
        payments: [{ id: randomUUID(), method: 'CASH', amount: gross, createdAt: at }],
      },
    });
    await c.prisma.userBranch.create({ data: { userId: f.ownerId, branchId: f.branch2Id } }).catch(() => undefined);
    const r = await call('POST', '/sync/push', { shifts: [s], orders: [o] }, dubai);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.equal(r.j.orders[0].result, 'accepted', JSON.stringify(r.j));
    const saved = await c.prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    assert.equal(ymd(saved.businessDate), today);
    // الهيئة مفعّلة للمنشأة، لكن فرع دبي لا تصدر له مستندات
    await c.prisma.company.update({ where: { id: f.companyId }, data: { zatcaMode: 'SIMULATION' } });
    await c.app.get(ZatcaService).processOrder(o.id);
    assert.equal(await c.prisma.zatcaDocument.count({ where: { orderId: o.id } }), 0, 'لا فواتير للهيئة خارج السعودية');
    await c.prisma.company.update({ where: { id: f.companyId }, data: { zatcaMode: 'OFF' } });

    const move = await call('PUT', `/admin/branches/${f.branch2Id}`, { name: 'دبي', countryCode: 'SA' }, O);
    assert.equal(move.s, 400);
    assert.match(move.j.message, /بعد أول بيع/);
    const list = await call('GET', '/admin/branches', undefined, O);
    const b2 = list.j.find((b: { id: string }) => b.id === f.branch2Id);
    assert.deepEqual([b2.hasOrders, b2.currency], [true, 'AED']);
    // الضريبة تتغير (للطلبات الجديدة)
    assert.equal((await call('PUT', `/admin/branches/${f.branch2Id}`, { name: 'دبي', countryCode: 'AE', taxRateBp: 600 }, O)).s, 200);
  });
});
