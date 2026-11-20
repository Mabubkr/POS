/**
 * رحلات التوزيع: طلبات معتمدة لفرعين على رحلة واحدة، الخروج يصرفها، السائق يسلّم الأولى
 * من رابطه ويتعذّر عليه الثانية، واستلام الفرع بالعدّ يُثبت التسليم، والطلب المتعذّر يعود للتحميل.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';

const today = () => new Date().toISOString().slice(0, 10);

describe('رحلات التوزيع', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let warehouse: string, branchB: string, milk: string, vehicle: string;
  let reqA: string, reqB: string, trip: string, token: string;

  const request = async (branchId: string) => {
    const r = await call('POST', '/admin/supply/requests', { branchId, lines: [{ itemId: milk, quantity: '1000' }], submit: true }, O);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal(r.j.status, 'APPROVED', 'فرع مملوك: معتمد مباشرة');
    return r.j.id as string;
  };

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    warehouse = f.branch2Id;
    await c.prisma.branch.update({ where: { id: warehouse }, data: { locationType: 'WAREHOUSE', name: 'المستودع' } });
    const b = await c.prisma.branch.create({ data: { companyId: f.companyId, name: `فرع ب ${f.tag}`, city: 'الرياض' } });
    branchB = b.id;
    await c.prisma.branch.updateMany({ where: { id: { in: [f.branchId, branchB] } }, data: { supplySourceId: warehouse, deliveryMode: 'DELIVERY' } });

    const m = await call('POST', '/admin/inventory/items', { name: `حليب ${f.tag}`, type: 'RAW', baseUnit: 'مل' }, O);
    milk = m.j.id;
    const doc = await call('POST', '/admin/inventory/documents', { type: 'OPENING', branchId: warehouse, date: new Date().toISOString(), lines: [{ itemId: milk, quantity: '10000', unitCost: '0.5' }] }, O);
    await call('POST', `/admin/inventory/documents/${doc.j.id}/post`, {}, O);

    const v = await call('POST', '/admin/supply/vehicles', { name: 'سيارة التوزيع', plate: 'أ ب ج 123' }, O);
    assert.equal(v.s, 201, JSON.stringify(v.j));
    vehicle = v.j.id;
    reqA = await request(f.branchId);
    reqB = await request(branchB);
  });
  after(async () => {
    await c.prisma.tripStop.deleteMany({ where: { trip: { companyId: f.companyId } } });
    await c.prisma.trip.deleteMany({ where: { companyId: f.companyId } });
    await c.prisma.vehicle.deleteMany({ where: { companyId: f.companyId } });
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('التخطيط: الطلبات الجاهزة، والرحلة بمحطاتها وقائمة التحميل، ولا يتكرر الطلب على رحلتين', async () => {
    const cand = await call('GET', `/admin/supply/trips/candidates/${warehouse}`, undefined, O);
    assert.equal(cand.s, 200, JSON.stringify(cand.j));
    assert.deepEqual(cand.j.map((r: { id: string }) => r.id).sort(), [reqA, reqB].sort());

    const t = await call('POST', '/admin/supply/trips', { date: today(), sourceId: warehouse, vehicleId: vehicle, driverName: 'سالم', requestIds: [reqB, reqA] }, O);
    assert.equal(t.s, 201, JSON.stringify(t.j));
    trip = t.j.id;
    token = t.j.driverToken;
    assert.match(t.j.number, /^TR-/);
    assert.deepEqual(t.j.stops.map((s: { requestId: string; seq: number }) => [s.seq, s.requestId]), [[1, reqB], [2, reqA]]);
    assert.deepEqual(t.j.load.map((l: { qty: string }) => Number(l.qty)), [2000], 'مجموع الحمولة');

    const after = await call('GET', `/admin/supply/trips/candidates/${warehouse}`, undefined, O);
    assert.equal(after.j.length, 0, 'المحمّل لا يُعرض مرة أخرى');
    const dup = await call('POST', '/admin/supply/trips', { date: today(), sourceId: warehouse, requestIds: [reqA] }, O);
    assert.equal(dup.s, 409, JSON.stringify(dup.j));

    // الترتيب يُعدّل قبل الخروج
    const re = await call('PUT', `/admin/supply/trips/${trip}`, { date: today(), sourceId: warehouse, vehicleId: vehicle, driverName: 'سالم', requestIds: [reqA, reqB] }, O);
    assert.equal(re.s, 200, JSON.stringify(re.j));
    assert.equal(re.j.stops[0].requestId, reqA);
  });

  it('رابط السائق لا يسجّل قبل الخروج، والخروج يصرف الطلبات', async () => {
    const early = await call('GET', `/public/trips/${token}`);
    assert.equal(early.s, 200);
    const stop = early.j.stops[0].id;
    const no = await call('POST', `/public/trips/${token}/stops/${stop}/deliver`, { receivedBy: 'أحمد' });
    assert.equal(no.s, 409, 'الرحلة لم تخرج');

    const d = await call('POST', `/admin/supply/trips/${trip}/depart`, {}, O);
    assert.equal(d.s, 201, JSON.stringify(d.j));
    assert.equal(d.j.status, 'DEPARTED');
    const st = await c.prisma.supplyRequest.findMany({ where: { id: { in: [reqA, reqB] } }, select: { status: true } });
    assert.deepEqual(st.map((s) => s.status), ['ISSUED', 'ISSUED']);
    const lv = await c.prisma.stockLevel.findUnique({ where: { itemId_branchId: { itemId: milk, branchId: warehouse } } });
    assert.equal(Number(lv?.quantity), 8000, 'خرج من المستودع');

    const bad = await call('GET', '/public/trips/not-a-real-token-at-all-xx');
    assert.equal(bad.s, 404);
  });

  it('السائق يسلّم الأولى ويتعذّر عليه الثانية؛ الرحلة تنتهي، والمتعذّر يعود للتحميل', async () => {
    const view = await call('GET', `/public/trips/${token}`);
    assert.equal(view.j.stops[0].lines[0].qty, '1000.0000');
    assert.equal(JSON.stringify(view.j).includes('unitPrice'), false, 'لا أسعار للسائق');
    const [s1, s2] = view.j.stops.map((s: { id: string }) => s.id);

    const miss = await call('POST', `/public/trips/${token}/stops/${s1}/deliver`, { receivedBy: ' ' });
    assert.equal(miss.s, 400, 'اسم المستلم إلزامي');
    const ok = await call('POST', `/public/trips/${token}/stops/${s1}/deliver`, { receivedBy: 'أحمد', lat: 24.7, lng: 46.6 });
    assert.equal(ok.s, 200, JSON.stringify(ok.j));
    const again = await call('POST', `/public/trips/${token}/stops/${s1}/deliver`, { receivedBy: 'أحمد' });
    assert.equal(again.s, 409);

    const fail = await call('POST', `/public/trips/${token}/stops/${s2}/fail`, { reason: 'الفرع مغلق' });
    assert.equal(fail.s, 200, JSON.stringify(fail.j));
    assert.equal(fail.j.status, 'COMPLETED');

    const cand = await call('GET', `/admin/supply/trips/candidates/${warehouse}`, undefined, O);
    assert.deepEqual(cand.j.map((r: { id: string; status: string }) => [r.id, r.status]), [[reqB, 'ISSUED']], 'المتعذّر بالطريق ويُحمّل في رحلة تالية');
  });

  it('رحلة ثانية: استلام الفرع بالعدّ يُثبت التسليم دون السائق', async () => {
    const t = await call('POST', '/admin/supply/trips', { date: today(), sourceId: warehouse, vehicleId: vehicle, requestIds: [reqB] }, O);
    assert.equal(t.s, 201, JSON.stringify(t.j));
    const d = await call('POST', `/admin/supply/trips/${t.j.id}/depart`, {}, O);
    assert.equal(d.s, 201, 'طلب مصروف مسبقًا لا يُصرف مرة أخرى');
    const got = await call('POST', `/admin/supply/requests/${reqB}/receive`, { lines: [] }, O);
    assert.equal(got.s, 201, JSON.stringify(got.j));
    const after = await call('GET', `/admin/supply/trips/${t.j.id}`, undefined, O);
    assert.equal(after.j.status, 'COMPLETED');
    assert.equal(after.j.stops[0].status, 'DELIVERED');
    assert.equal(after.j.stops[0].note, 'أُثبت باستلام الفرع');
    const list = await call('GET', `/admin/supply/trips?from=${today()}&to=${today()}`, undefined, O);
    assert.equal(list.j.length, 2);
    assert.equal(list.j.some((r: Record<string, unknown>) => 'driverToken' in r), false, 'الرابط لا يظهر في القائمة');
  });
});
