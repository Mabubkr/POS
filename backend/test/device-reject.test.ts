/** سبب رفض الجهاز: الكاشير يعرض «الجهاز غير مربوط» ويسمح بإعادة الربط حسب السبب */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';

describe('رفض الجهاز بسبب واضح', () => {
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

  const menu = (h: Record<string, string>) => call('GET', '/sync/menu', undefined, h);

  it('بلا معرّف أو رمز: DEVICE_MISSING', async () => {
    const r = await menu({});
    assert.equal(r.s, 401);
    assert.equal(r.j.code, 'DEVICE_MISSING');
  });

  it('معرّف لا يعرفه الخادم (قاعدة جديدة): DEVICE_UNKNOWN، وصيغة خاطئة لا تُسقط الخادم', async () => {
    for (const id of [randomUUID(), 'not-a-uuid']) {
      const r = await menu({ 'x-device-id': id, authorization: 'Bearer x' });
      assert.equal(r.s, 401, id);
      assert.equal(r.j.code, 'DEVICE_UNKNOWN', id);
    }
  });

  it('رمز قديم بعد «رمز جديد» من اللوحة: DEVICE_TOKEN_INVALID، والرمز الجديد يعمل', async () => {
    const r = await call('POST', `/admin/devices/${f.deviceId}/token`, undefined, bearer(f.ownerToken));
    assert.equal(r.s, 201, JSON.stringify(r.j));
    const old = await menu(f.deviceHeaders);
    assert.equal(old.s, 401);
    assert.equal(old.j.code, 'DEVICE_TOKEN_INVALID');
    const fresh = { 'x-device-id': f.deviceId, authorization: `Bearer ${r.j.token}` };
    assert.equal((await menu(fresh)).s, 200);
    f.deviceHeaders = fresh;
  });

  it('جهاز مُوقَف من اللوحة: DEVICE_DISABLED', async () => {
    const r = await call('DELETE', `/admin/devices/${f.deviceId}`, undefined, bearer(f.ownerToken));
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const m = await menu(f.deviceHeaders);
    assert.equal(m.s, 401);
    assert.equal(m.j.code, 'DEVICE_DISABLED');
  });
});
