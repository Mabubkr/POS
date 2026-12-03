/**
 * نسخة تطبيق الكاشير: الجهاز يبلّغ نسخته مع كل طلب، والإدارة ترى النسخ وتحدد أقل نسخة مسموحة،
 * والخادم يخبر الأجهزة بالحد في رأس الرد.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, Ctx, Fixture, seed, startApp } from './helpers';

describe('نسخة تطبيق الكاشير', () => {
  let c: Ctx;
  let f: Fixture;
  let O: Record<string, string>;
  const menu = (version?: string) => fetch(`${c.base}/sync/menu`, { headers: { ...f.deviceHeaders, ...(version ? { 'x-app-version': version } : {}) } });
  const admin = (method: string, path: string, body?: unknown) =>
    fetch(`${c.base}${path}`, { method, headers: { ...O, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
      .then(async (r) => ({ s: r.status, j: await r.json() }));

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    O = bearer(f.ownerToken);
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('الجهاز يبلّغ نسخته، وصيغة غير معروفة تُتجاهل', async () => {
    assert.equal((await menu('1.2.0+15')).status, 200);
    let d = await c.prisma.device.findUniqueOrThrow({ where: { id: f.deviceId } });
    assert.deepEqual([d.appVersion, d.appBuild], ['1.2.0+15', 15]);
    await menu('<script>');
    d = await c.prisma.device.findUniqueOrThrow({ where: { id: f.deviceId } });
    assert.equal(d.appBuild, 15);
  });

  it('أقل نسخة: لا تتجاوز أحدث جهاز، وتصل للأجهزة في رأس الرد، وتُلغى', async () => {
    const v = await admin('GET', '/admin/devices/versions');
    assert.equal(v.s, 200, JSON.stringify(v.j));
    assert.deepEqual(v.j.versions.map((x: { build: number; devices: number }) => [x.build, x.devices]), [[15, 1]]);
    assert.equal((await admin('PUT', '/admin/devices/min-version', { minBuild: 99 })).s, 400, 'لا يوقف كل الأجهزة بالخطأ');
    const ok = await admin('PUT', '/admin/devices/min-version', { minBuild: 15 });
    assert.equal(ok.s, 200, JSON.stringify(ok.j));
    assert.equal(ok.j.minBuild, 15);
    assert.equal((await menu('1.2.0+15')).headers.get('x-min-app-build'), '15');
    const off = await admin('PUT', '/admin/devices/min-version', { minBuild: null });
    assert.equal(off.j.minBuild, null);
    assert.equal((await menu('1.2.0+15')).headers.get('x-min-app-build'), null);
  });
});
