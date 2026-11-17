/** إدارة العروض والتحقق من مدخلاتها، وربط الجهاز بالهيئة من الكاشير */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hashPin } from '../src/auth/crypto';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';

describe('العروض', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  const base = { name: 'عرض', kind: 'PERCENT', value: 20 };

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('يرفض المدخلات غير المنطقية', async () => {
    assert.equal((await call('POST', '/admin/promotions', { ...base, value: 150 }, O)).s, 400);
    assert.equal((await call('POST', '/admin/promotions', { ...base, kind: 'FIXED_PRICE', value: 1000 }, O)).s, 400, 'سعر ثابت بلا استهداف');
    assert.equal((await call('POST', '/admin/promotions', { ...base, productIds: ['00000000-0000-4000-8000-000000000000'] }, O)).s, 400);
    assert.equal((await call('POST', '/admin/promotions', { ...base, fromMinute: 600 }, O)).s, 400, 'فترة بلا نهاية');
    assert.equal((await call('POST', '/admin/promotions', { ...base, kind: 'BUY_GET', value: 100 }, O)).s, 400, 'اشترِ واحصل بلا كميات');
  });

  it('الحالات: ساري، مجدول، موقوف، والنسخة موقوفة', async () => {
    const p = await call('POST', '/admin/promotions', base, O);
    assert.equal(p.j.status, 'ACTIVE');
    const later = await call('PUT', `/admin/promotions/${p.j.id}`, { ...base, startsAt: new Date(Date.now() + 86400_000).toISOString() }, O);
    assert.equal(later.j.status, 'SCHEDULED');
    const off = await call('PUT', `/admin/promotions/${p.j.id}/active`, { isActive: false }, O);
    assert.equal(off.j.status, 'PAUSED');
    const dup = await call('POST', `/admin/promotions/${p.j.id}/duplicate`, {}, O);
    assert.equal(dup.j.isActive, false);
    assert.equal((await call('DELETE', `/admin/promotions/${dup.j.id}`, undefined, O)).s, 200);
  });
});

describe('ربط الجهاز بالهيئة من الكاشير', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    await c.prisma.user.update({ where: { id: f.ownerId }, data: { pinHash: hashPin('4321') } });
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('غير متاح ما لم يكن الربط المباشر مفعّلًا', async () => {
    await c.prisma.company.update({ where: { id: f.companyId }, data: { zatcaMode: 'SIMULATION' } });
    const st = await call('GET', '/sync/zatca/status', undefined, f.deviceHeaders);
    assert.equal(st.j.enabled, false);
    const r = await call('POST', '/sync/zatca/onboard', { userId: f.ownerId, pin: '4321', otp: '123456' }, f.deviceHeaders);
    assert.equal(r.s, 400);
  });

  it('صيغة OTP والرمز السري الخاطئ والإيقاف بعد 5 محاولات', async () => {
    await c.prisma.company.update({ where: { id: f.companyId }, data: { zatcaMode: 'DIRECT' } });
    assert.equal((await call('POST', '/sync/zatca/onboard', { userId: f.ownerId, pin: '4321', otp: '12' }, f.deviceHeaders)).s, 400);
    for (let i = 0; i < 5; i++) {
      assert.equal((await call('POST', '/sync/zatca/onboard', { userId: f.ownerId, pin: '0000', otp: '123456' }, f.deviceHeaders)).s, 401);
    }
    // بعد الإيقاف يُرفض حتى الرمز الصحيح (ولا يُتصل ببوابة الهيئة)
    assert.equal((await call('POST', '/sync/zatca/onboard', { userId: f.ownerId, pin: '4321', otp: '123456' }, f.deviceHeaders)).s, 403);
  });
});
