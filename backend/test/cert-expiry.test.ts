/**
 * م8: تنبيه انتهاء شهادة جهاز الفوترة قبل 30 يومًا — في صفحة الفوترة، وإنذار المزامنة، وحالة الجهاز في الكاشير.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { certExpiry } from '../src/zatca/cert-expiry';

const DAY = 86400_000;

describe('تنبيه انتهاء شهادة جهاز الفوترة', () => {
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

  it('المستويات: بعيدة لا تنبيه، 30 يومًا «قريبًا»، 7 أيام «عاجل»، ثم «منتهية»', () => {
    const now = Date.now();
    const at = (days: number) => ({ zatcaStatus: 'ACTIVE', zatcaCsidExpires: new Date(now + days * DAY) });
    assert.equal(certExpiry(at(45), now), null);
    assert.equal(certExpiry(at(30), now)?.level, 'soon');
    assert.equal(certExpiry(at(7), now)?.level, 'urgent');
    assert.equal(certExpiry(at(-1), now)?.level, 'expired');
    assert.equal(certExpiry({ zatcaStatus: 'NONE', zatcaCsidExpires: new Date(now) }, now), null, 'جهاز غير مربوط لا تنبيه له');
    assert.match(certExpiry({ ...at(3), zatcaKeyOnDevice: true }, now)!.text, /من جهاز الكاشير نفسه/);
    assert.match(certExpiry(at(3), now)!.text, /صفحة الفوترة الإلكترونية/);
  });

  it('صفحة الفوترة، وإنذار المزامنة، وحالة الكاشير تُظهر التنبيه', async () => {
    await c.prisma.company.update({ where: { id: f.companyId }, data: { zatcaMode: 'DIRECT' } });
    await c.prisma.device.update({
      where: { id: f.deviceId },
      data: { zatcaStatus: 'ACTIVE', zatcaKeyOnDevice: true, zatcaCsidExpires: new Date(Date.now() + 5 * DAY) },
    });
    const A = bearer(f.ownerToken);
    const devices = await call('GET', '/admin/zatca/devices', undefined, A);
    assert.equal(devices.s, 200, JSON.stringify(devices.j));
    const d = devices.j.find((x: { id: string }) => x.id === f.deviceId);
    assert.equal(d.certExpiry.level, 'urgent');
    assert.equal(d.certExpiry.days, 5);

    const sync = await call('GET', '/admin/insights/sync', undefined, A);
    assert.equal(sync.s, 200, JSON.stringify(sync.j));
    const alert = sync.j.alerts.find((a: { kind: string }) => a.kind === 'cert');
    assert.ok(alert, 'إنذار الشهادة ضمن إنذار المزامنة');
    assert.equal(alert.severity, 'high');

    const st = await call('GET', '/sync/zatca/status', undefined, f.deviceHeaders);
    assert.equal(st.s, 200);
    assert.equal(st.j.certExpiry.level, 'urgent');
  });
});
