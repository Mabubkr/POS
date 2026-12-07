/** فك ارتباط الجهاز من اللوحة: طلب ← رمز على الكاشير بعد إغلاق الوردية ورفع كل شيء ← تأكيد بالرمز */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, seed, shift, startApp } from './helpers';

describe('فك ارتباط الجهاز بالرمز', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  const push = (body: object = {}) => call('POST', '/sync/push', { shifts: [], orders: [], ...body }, f.deviceHeaders);
  const codeFor = (pending = 0, openShifts = 0) => call('POST', '/sync/unlink-code', { pending, openShifts }, f.deviceHeaders);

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

  it('بلا طلب: لا رمز، والدفع يقول لا طلب', async () => {
    assert.equal((await push()).j.unlinkRequested, false);
    assert.equal((await codeFor()).s, 400);
  });

  it('الطلب يصل للجهاز مع الدفع، والإلغاء يعيده للعمل', async () => {
    const r = await call('POST', `/admin/devices/${f.deviceId}/unlink`, {}, O);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal(r.j.requested, true);
    assert.equal((await push()).j.unlinkRequested, true);
    assert.equal((await call('DELETE', `/admin/devices/${f.deviceId}/unlink`, undefined, O)).s, 200);
    assert.equal((await push()).j.unlinkRequested, false);
  });

  it('الرمز لا يصدر مع وردية مفتوحة أو عمليات غير مرفوعة', async () => {
    await call('POST', `/admin/devices/${f.deviceId}/unlink`, {}, O);
    assert.equal((await codeFor(3, 0)).s, 409);
    assert.equal((await codeFor(0, 1)).s, 409);
    // وردية مفتوحة وصلت للخادم ولم يصل إغلاقها
    const s = shift(f);
    await push({ shifts: [s] });
    assert.equal((await codeFor()).s, 409);
    const st = await call('GET', `/admin/devices/${f.deviceId}/unlink`, undefined, O);
    assert.equal(st.j.openShifts, 1);
    assert.equal(st.j.codeShown, false);
    await push({ shifts: [{ ...s, closedAt: new Date().toISOString(), closingCash: 0, expectedCash: 0 }] });
  });

  it('رمز خاطئ يُرفض، والصحيح يفك الارتباط فيُرفض الجهاز بسبب DEVICE_UNLINKED', async () => {
    const k = await codeFor();
    assert.equal(k.s, 200, JSON.stringify(k.j));
    assert.match(k.j.code, /^\d{6}$/);
    assert.equal((await call('GET', `/admin/devices/${f.deviceId}/unlink`, undefined, O)).j.codeShown, true);

    const wrong = k.j.code === '000000' ? '111111' : '000000';
    assert.equal((await call('POST', `/admin/devices/${f.deviceId}/unlink/confirm`, { code: wrong }, O)).s, 400);
    const ok = await call('POST', `/admin/devices/${f.deviceId}/unlink/confirm`, { code: k.j.code }, O);
    assert.equal(ok.s, 201, JSON.stringify(ok.j));

    const m = await call('GET', '/sync/menu', undefined, f.deviceHeaders);
    assert.equal(m.s, 401);
    assert.equal(m.j.code, 'DEVICE_UNLINKED');
    const list = await call('GET', '/admin/branches', undefined, O);
    const d = list.j.flatMap((b: any) => b.devices).find((x: any) => x.id === f.deviceId);
    assert.equal(d.active, false);
  });

  it('«تفعيل» برمز جديد يعيد الجهاز للعمل', async () => {
    const r = await call('POST', `/admin/devices/${f.deviceId}/token`, undefined, O);
    f.deviceHeaders = { 'x-device-id': f.deviceId, authorization: `Bearer ${r.j.token}` };
    assert.equal((await call('GET', '/sync/menu', undefined, f.deviceHeaders)).s, 200);
  });

  it('خمس محاولات خاطئة تُبطل الرمز', async () => {
    await call('POST', `/admin/devices/${f.deviceId}/unlink`, {}, O);
    await push();
    const k = await codeFor();
    const wrong = k.j.code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) await call('POST', `/admin/devices/${f.deviceId}/unlink/confirm`, { code: wrong }, O);
    const late = await call('POST', `/admin/devices/${f.deviceId}/unlink/confirm`, { code: k.j.code }, O);
    assert.equal(late.s, 400, 'الرمز أُبطل بعد المحاولات');
  });
});
