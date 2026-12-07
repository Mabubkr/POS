/** إعدادات الكاشير من «بيانات المنشأة»: بقاء قناة البيع، ورقم السيارة إلزامي — تصل للجهاز مع المنيو */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';

describe('إعدادات قناة البيع في الكاشير', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('مغلقان افتراضيًا، ويُحفظان ويصلان للجهاز', async () => {
    let m = await call('GET', '/sync/menu', undefined, f.deviceHeaders);
    assert.equal(m.s, 200);
    assert.equal(m.j.store.keepOrderType, false);
    assert.equal(m.j.store.driveThruPlateRequired, false);

    const co = await call('GET', '/admin/company', undefined, bearer(f.ownerToken));
    const r = await call('PUT', '/admin/company', { name: co.j.name, keepOrderType: true, driveThruPlateRequired: true }, bearer(f.ownerToken));
    assert.equal(r.s, 200, JSON.stringify(r.j));

    m = await call('GET', '/sync/menu', undefined, f.deviceHeaders);
    assert.equal(m.j.store.keepOrderType, true);
    assert.equal(m.j.store.driveThruPlateRequired, true);
  });

  it('قيمة غير منطقية تُرفض', async () => {
    const r = await call('PUT', '/admin/company', { name: 'x', keepOrderType: 'yes' }, bearer(f.ownerToken));
    assert.equal(r.s, 400);
  });
});
