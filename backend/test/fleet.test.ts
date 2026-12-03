/**
 * الأسطول: كل شركة امتياز ترى أسطولها، والوثائق المنتهية تمنع الخروج، ورحلة الاستلام بسيارة الامتياز،
 * وما بعد الخروج (رابط جديد، إنهاء، إرجاع المتعذّر للمستودع)، والتكاليف والعدّاد، وتقارير الأسطول.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { hashPassword, signJwt } from '../src/auth/crypto';

const today = () => new Date().toISOString().slice(0, 10);
const shift = (days: number) => new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);

describe('الأسطول', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let FR: Record<string, string>;
  let warehouse: string, owned: string, frBranch: string, franchisee: string, cups: string;
  let van: string, frVan: string, frDriver: string;

  const level = async (branchId: string) => Number((await c.prisma.stockLevel.findUnique({ where: { itemId_branchId: { itemId: cups, branchId } } }))?.quantity ?? 0);
  const request = async (branchId: string) => {
    const r = await call('POST', '/admin/supply/requests', { branchId, lines: [{ itemId: cups, quantity: '100' }], submit: true }, O);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    return r.j.id as string;
  };

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    warehouse = f.branch2Id;
    owned = f.branchId;
    await c.prisma.branch.update({ where: { id: warehouse }, data: { locationType: 'WAREHOUSE', name: 'المستودع' } });
    await c.prisma.branch.update({ where: { id: owned }, data: { supplySourceId: warehouse, deliveryMode: 'DELIVERY' } });
    const fr = await c.prisma.franchisee.create({ data: { companyId: f.companyId, code: `FR${f.tag}`.slice(0, 20), name: 'امتياز الشمال' } });
    franchisee = fr.id;
    frBranch = (await c.prisma.branch.create({
      data: { companyId: f.companyId, name: 'فرع امتياز', ownership: 'FRANCHISE', franchiseeId: fr.id, supplySourceId: warehouse, deliveryMode: 'PICKUP' },
    })).id;

    const it = await call('POST', '/admin/inventory/items', { name: `أكواب ${f.tag}`, type: 'RAW', baseUnit: 'حبة', unitWeightKg: '0.02' }, O);
    assert.equal(it.s, 201, JSON.stringify(it.j));
    cups = it.j.id;
    const doc = await call('POST', '/admin/inventory/documents', { type: 'OPENING', branchId: warehouse, date: new Date().toISOString(), lines: [{ itemId: cups, quantity: '5000', unitCost: '20' }] }, O);
    await call('POST', `/admin/inventory/documents/${doc.j.id}/post`, {}, O);
    assert.equal((await call('POST', '/admin/supply/price-lists', { name: 'عامة', validFrom: today(), prices: [{ itemId: cups, unitPrice: '30' }] }, O)).s, 201);
    const cur = await call('GET', '/admin/supply/flow', undefined, O);
    await call('PUT', '/admin/supply/flow', { ...cur.j, franchise: { review: false, approve: false } }, O);

    // مستخدم شركة الامتياز: نطاقه فروعها وصلاحيته الأسطول
    const role = await c.prisma.role.create({ data: { companyId: f.companyId, name: 'أسطول الامتياز', permissions: ['fleet.manage', 'supply.request', 'reports.view'] } });
    const u = await c.prisma.user.create({
      data: {
        companyId: f.companyId, roleId: role.id, name: 'مدير الامتياز', email: `fr.${f.tag}@test.local`, passwordHash: hashPassword('Fr#12345'),
        dataScope: 'FRANCHISEE', scopeFranchiseeId: fr.id,
      },
    });
    FR = bearer(signJwt({ sub: u.id, companyId: f.companyId, permissions: ['fleet.manage', 'supply.request', 'reports.view'], tv: u.tokenVersion }));
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('الملكية: الامتياز يسجّل في أسطوله ولا يرى أسطول المنشأة، والمركزي يرى الكل', async () => {
    const v = await call('POST', '/admin/supply/vehicles', { name: 'فان المستودع', kind: 'VAN', capacityKg: 1500, registrationExpiry: shift(200) }, O);
    assert.equal(v.s, 201, JSON.stringify(v.j));
    assert.equal(v.j.franchiseeId, null);
    van = v.j.id;
    const mine = await call('POST', '/admin/supply/vehicles', { name: 'فان المستودع', kind: 'PICKUP', franchiseeId: warehouse }, FR);
    assert.equal(mine.s, 201, 'الاسم نفسه مسموح في أسطول آخر، والمالك يُفرض على مستخدم الامتياز');
    assert.equal(mine.j.franchiseeId, franchisee);
    frVan = mine.j.id;
    const d = await call('POST', '/admin/supply/drivers', { name: 'خالد', phone: '0555 000 111', licenseExpiry: shift(-1) }, FR);
    assert.equal(d.s, 201, JSON.stringify(d.j));
    assert.equal(d.j.phone, '0555000111');
    frDriver = d.j.id;

    const seen = await call('GET', '/admin/supply/vehicles', undefined, FR);
    assert.deepEqual(seen.j.map((x: { id: string }) => x.id), [frVan]);
    const all = await call('GET', '/admin/supply/vehicles', undefined, O);
    assert.equal(all.j.length, 2);
    assert.equal(all.j.find((x: { id: string }) => x.id === frVan).ownerName, 'امتياز الشمال');
    const touch = await call('PUT', `/admin/supply/vehicles/${van}`, { name: 'اختراق' }, FR);
    assert.equal(touch.s, 403);
  });

  it('التنبيهات: الرخصة المنتهية تظهر وتمنع الرحلة، والقريبة تنبيه فقط', async () => {
    await call('PUT', `/admin/supply/vehicles/${van}`, { name: 'فان المستودع', kind: 'VAN', capacityKg: 1500, registrationExpiry: shift(200), insuranceExpiry: shift(10), odometerKm: 9800, nextServiceKm: 10000 }, O);
    const al = await call('GET', '/admin/supply/fleet/alerts', undefined, O);
    assert.equal(al.s, 200, JSON.stringify(al.j));
    const what = al.j.map((x: { what: string; level: string }) => `${x.level}:${x.what}`);
    assert.ok(what.includes('expired:رخصة القيادة'), what.join());
    assert.ok(what.includes('soon:التأمين'), what.join());
    assert.ok(what.some((w: string) => w.startsWith('soon:الصيانة عند 10,000')), what.join());
    const frAl = await call('GET', '/admin/supply/fleet/alerts', undefined, FR);
    assert.deepEqual(frAl.j.map((x: { name: string }) => x.name), ['خالد'], 'الامتياز يرى تنبيهات أسطوله فقط');
  });

  let pickupReq: string, pickupTrip: string;
  it('رحلة استلام بسيارة الامتياز: تُخطَّط من طلباته، ولا تخرج قبل صرف المستودع، والرخصة المنتهية تمنعها', async () => {
    pickupReq = (await call('POST', '/admin/supply/requests', { branchId: frBranch, lines: [{ itemId: cups, quantity: '100' }], submit: true }, O)).j.id;
    const cand = await call('GET', '/admin/supply/trips/candidates?kind=PICKUP', undefined, FR);
    assert.equal(cand.s, 200, JSON.stringify(cand.j));
    assert.deepEqual(cand.j.map((r: { id: string; sourceName: string }) => [r.id, r.sourceName]), [[pickupReq, 'المستودع']]);
    const body = { kind: 'PICKUP', date: today(), sourceId: warehouse, vehicleId: frVan, driverId: frDriver, requestIds: [pickupReq] };
    const bad = await call('POST', '/admin/supply/trips', body, FR);
    assert.equal(bad.s, 400);
    assert.match(bad.j.message, /رخصة السائق/);
    const wrong = await call('POST', '/admin/supply/trips', { ...body, vehicleId: van }, FR);
    assert.equal(wrong.s, 400, 'سيارة المنشأة ليست لرحلة الامتياز');
    await call('PUT', `/admin/supply/drivers/${frDriver}`, { name: 'خالد', phone: '0555000111', licenseExpiry: shift(300) }, FR);
    const t = await call('POST', '/admin/supply/trips', { ...body, plannedAt: new Date(Date.now() + 3600_000).toISOString() }, FR);
    assert.equal(t.s, 201, JSON.stringify(t.j));
    pickupTrip = t.j.id;
    assert.deepEqual([t.j.kind, t.j.ownerName, t.j.driverName, t.j.driverPhone, t.j.loadKg], ['PICKUP', 'امتياز الشمال', 'خالد', '0555000111', 2]);
    assert.equal(t.j.canManage, true);

    const early = await call('POST', `/admin/supply/trips/${pickupTrip}/depart`, {}, FR);
    assert.equal(early.s, 409);
    assert.match(early.j.message, /لم يصرفه المستودع/);
    const iss = await call('POST', `/admin/supply/requests/${pickupReq}/issue`, { handedTo: 'خالد' }, O);
    assert.equal(iss.s, 201, JSON.stringify(iss.j));
    const go = await call('POST', `/admin/supply/trips/${pickupTrip}/depart`, { startOdometer: 1000 }, FR);
    assert.equal(go.s, 201, JSON.stringify(go.j));
    assert.deepEqual([go.j.status, go.j.startOdometer], ['DEPARTED', 1000]);

    // المستودع يرى رحلة الاستلام منه ولا يديرها؛ والامتياز لا يرى رحلات المنشأة
    const wh = await call('GET', `/admin/supply/trips/${pickupTrip}`, undefined, O);
    assert.equal(wh.s, 200);
    const list = await call('GET', `/admin/supply/trips?from=${today()}&to=${today()}`, undefined, FR);
    assert.deepEqual(list.j.map((r: { id: string }) => r.id), [pickupTrip]);
  });

  let deliveryTrip: string, ownedReq: string;
  it('بعد الخروج: رابط جديد يوقف القديم، والإنهاء يسجّل المتبقي متعذّرًا', async () => {
    ownedReq = await request(owned);
    const t = await call('POST', '/admin/supply/trips', { date: today(), sourceId: warehouse, vehicleId: van, driverName: 'سالم', requestIds: [ownedReq] }, O);
    assert.equal(t.s, 201, JSON.stringify(t.j));
    deliveryTrip = t.j.id;
    const d = await call('POST', `/admin/supply/trips/${deliveryTrip}/depart`, {}, O);
    assert.equal(d.s, 201, JSON.stringify(d.j));
    const old = d.j.driverToken;
    const r = await call('POST', `/admin/supply/trips/${deliveryTrip}/rotate-link`, {}, O);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.notEqual(r.j.driverToken, old);
    assert.equal((await call('GET', `/public/trips/${old}`)).s, 404, 'الرابط القديم توقف');
    assert.equal((await call('GET', `/public/trips/${r.j.driverToken}`)).s, 200);

    const fr = await call('POST', `/admin/supply/trips/${deliveryTrip}/close`, { reason: 'عطل' }, FR);
    assert.equal(fr.s, 404, 'الامتياز لا يرى رحلة المنشأة');
    const cl = await call('POST', `/admin/supply/trips/${deliveryTrip}/close`, { reason: 'عطل في السيارة' }, O);
    assert.equal(cl.s, 201, JSON.stringify(cl.j));
    assert.deepEqual([cl.j.status, cl.j.closeReason, cl.j.stops[0].status, cl.j.stops[0].failReason], ['COMPLETED', 'عطل في السيارة', 'FAILED', 'أُنهيت الرحلة: عطل في السيارة']);
  });

  it('إرجاع المتعذّر للمستودع: فرع مملوك يعود رصيده ويُلغى الطلب', async () => {
    const before = await level(warehouse);
    const trip = await call('GET', `/admin/supply/trips/${deliveryTrip}`, undefined, O);
    const r = await call('POST', `/admin/supply/trips/${deliveryTrip}/stops/${trip.j.stops[0].id}/return`, {}, O);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.ok(r.j.stops[0].returnedAt);
    assert.equal(await level(warehouse), before + 100);
    const req = await c.prisma.supplyRequest.findUniqueOrThrow({ where: { id: ownedReq } });
    assert.equal(req.status, 'CANCELLED');
    // القيد متوازن ويُقفل المخزون بالطريق
    const lines = await c.prisma.journalLine.findMany({ where: { entry: { refId: ownedReq, refType: 'SUPPLY_RETURN' } } });
    assert.equal(lines.reduce((s, l) => s + Number(l.debit) - Number(l.credit), 0), 0);
    assert.equal(lines.filter((l) => l.account === '1310').reduce((s, l) => s + Number(l.credit), 0), 2000);
    assert.equal((await call('POST', `/admin/supply/trips/${deliveryTrip}/stops/${trip.j.stops[0].id}/return`, {}, O)).s, 409);
  });

  it('إرجاع محطة امتياز: إشعار دائن بكامل الفاتورة، والمستودع وحده يقرره', async () => {
    const view = await call('GET', `/admin/supply/trips/${pickupTrip}`, undefined, FR);
    const link = view.j.driverToken;
    const stop = view.j.stops[0].id;
    const fail = await call('POST', `/public/trips/${link}/stops/${stop}/fail`, { reason: 'الفرع مغلق' });
    assert.equal(fail.s, 200, JSON.stringify(fail.j));
    assert.equal((await call('POST', `/admin/supply/trips/${pickupTrip}/stops/${stop}/return`, {}, FR)).s, 403, 'قرار المستودع');
    const r = await call('POST', `/admin/supply/trips/${pickupTrip}/stops/${stop}/return`, {}, O);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    const note = await c.prisma.supplyCreditNote.findFirstOrThrow({ where: { requestId: pickupReq } });
    assert.deepEqual([note.source, note.status, note.netAmount, note.vatAmount], ['SHORTAGE', 'APPROVED', 3000, 450]);
    assert.match(note.reason, /الفرع مغلق/);
  });

  it('التكاليف والعدّاد: عدّاد العودة يحدّث السيارة، ولا يقل عن الخروج، وتظهر في تقرير الأداء', async () => {
    const no = await call('PUT', `/admin/supply/trips/${pickupTrip}/costs`, { endOdometer: 900 }, FR);
    assert.equal(no.s, 400);
    const ok = await call('PUT', `/admin/supply/trips/${pickupTrip}/costs`, { endOdometer: 1120, fuelCost: 9000, otherCost: 1500, costNote: 'مواقف' }, FR);
    assert.equal(ok.s, 200, JSON.stringify(ok.j));
    assert.deepEqual([ok.j.endOdometer, ok.j.fuelCost, ok.j.otherCost], [1120, 9000, 1500]);
    const v = await c.prisma.vehicle.findUniqueOrThrow({ where: { id: frVan } });
    assert.equal(v.odometerKm, 1120);

    const q = `from=${today()}&to=${today()}&groupBy=vehicle`;
    const rep = await call('GET', `/admin/report-center/63?${q}`, undefined, FR);
    assert.equal(rep.s, 200, JSON.stringify(rep.j));
    assert.equal(rep.j.rows.length, 1, 'الامتياز يرى رحلته فقط');
    const row = rep.j.rows[0];
    assert.deepEqual([row.dim, row.trips, row.km, row.cost, row.failed], ['فان المستودع', 1, 120, 10500, 1]);
    const all = await call('GET', `/admin/report-center/63?${q}`, undefined, O);
    assert.equal(all.j.rows.length, 2);
    const fails = await call('GET', `/admin/report-center/64?from=${today()}&to=${today()}`, undefined, O);
    assert.equal(fails.s, 200, JSON.stringify(fails.j));
    assert.equal(fails.j.totals.returned, 2);
  });
});
