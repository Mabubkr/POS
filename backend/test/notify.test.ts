/**
 * الإشعارات: نسيت كلمة المرور (رابط لمرة واحدة 30 دقيقة، والرد لا يكشف البريد)، البريد عبر المزوّد،
 * الملخص اليومي بما ينتظر كل مستخدم، ورسالة رابط الرحلة لجوال السائق.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, Server } from 'http';
import { bearer, cleanup, client, Ctx, Fixture, seed, startApp } from './helpers';
import { NotifyService } from '../src/notify/notify.service';

describe('الإشعارات', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let mock: Server;
  const got: { path: string; body: Record<string, unknown> }[] = [];

  before(async () => {
    mock = createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => (raw += d));
      req.on('end', () => {
        got.push({ path: req.url ?? '', body: raw.startsWith('{') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw)) });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"id":"x"}');
      });
    });
    await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()));
    const port = (mock.address() as { port: number }).port;
    Object.assign(process.env, {
      NOTIFY_DISABLED: '1', APP_URL: 'https://pos.example.com',
      EMAIL_PROVIDER: 'resend', EMAIL_API_KEY: 'k', EMAIL_API_URL: `http://127.0.0.1:${port}/email`, EMAIL_FROM: 'زمام <no-reply@example.com>',
      SMS_PROVIDER: 'taqnyat', SMS_API_KEY: 'k', SMS_API_URL: `http://127.0.0.1:${port}/sms`, SMS_SENDER: 'ZIMAM',
    });
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
    mock.close();
    for (const k of ['NOTIFY_DISABLED', 'APP_URL', 'EMAIL_PROVIDER', 'EMAIL_API_KEY', 'EMAIL_API_URL', 'EMAIL_FROM', 'SMS_PROVIDER', 'SMS_API_KEY', 'SMS_API_URL', 'SMS_SENDER']) delete process.env[k];
  });

  it('نسيت كلمة المرور: رسالة بالرابط، والرد نفسه لبريد غير مسجّل، والرابط لمرة واحدة', async () => {
    const unknown = await call('POST', '/auth/forgot', { email: `nobody.${f.tag}@test.local` });
    const known = await call('POST', '/auth/forgot', { email: f.ownerEmail.toUpperCase() });
    assert.equal(unknown.s, 200);
    assert.deepEqual(unknown.j, known.j, 'لا يكشف هل البريد مسجّل');
    // الإرسال في الخلفية: ننتظر حتى يصل للمزوّد
    for (let i = 0; i < 150 && !got.some((g) => g.path === '/email'); i++) await new Promise((r) => setTimeout(r, 100));
    const mail = got.find((g) => g.path === '/email')!;
    assert.deepEqual(mail.body.to, [f.ownerEmail]);
    assert.equal(mail.body.subject, 'إعادة تعيين كلمة المرور');
    const token = /\?t=([\w-]+)/.exec(String(mail.body.text))![1];
    assert.match(String(mail.body.html), /https:\/\/pos\.example\.com\/reset-password\?t=/);
    const n = await c.prisma.notification.findFirstOrThrow({ where: { userId: f.ownerId, kind: 'PASSWORD_RESET' } });
    assert.ok(!n.body.includes(token) && n.html === null, 'الرمز لا يبقى في قاعدة البيانات بعد الإرسال');

    // ترويسة Origin من مهاجم لا تغيّر رابط الرسالة
    got.length = 0;
    const evil = await fetch(`${c.base}/auth/forgot`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: JSON.stringify({ email: f.ownerEmail }) });
    assert.equal(evil.status, 200);
    for (let i = 0; i < 150 && !got.some((g) => g.path === '/email'); i++) await new Promise((r) => setTimeout(r, 100));
    assert.doesNotMatch(String(got.find((g) => g.path === '/email')!.body.text), /evil/);

    const weak = await call('POST', '/auth/reset', { token, password: '123' });
    assert.equal(weak.s, 400);
    const ok = await call('POST', '/auth/reset', { token, password: 'NewPass#2026' });
    assert.equal(ok.s, 200, JSON.stringify(ok.j));
    assert.equal((await call('POST', '/auth/reset', { token, password: 'Other#2026x' })).s, 400, 'لمرة واحدة');
    const login = await call('POST', '/auth/login', { email: f.ownerEmail, password: 'NewPass#2026' });
    assert.equal(login.s, 200, JSON.stringify(login.j));
    assert.equal((await call('GET', '/admin/users', undefined, O)).s, 401, 'الجلسات السابقة أُبطلت');
    O = bearer(login.j.token);
  });

  it('الملخص اليومي: ما ينتظر المستخدم فقط، ولا رسالة لمن لا شيء عنده', async () => {
    const wh = f.branch2Id;
    await c.prisma.branch.update({ where: { id: wh }, data: { locationType: 'WAREHOUSE' } });
    await c.prisma.branch.update({ where: { id: f.branchId }, data: { supplySourceId: wh } });
    const it = await call('POST', '/admin/inventory/items', { name: `بن ${f.tag}`, type: 'RAW', baseUnit: 'جم' }, O);
    await call('POST', '/admin/supply/requests', { branchId: f.branchId, lines: [{ itemId: it.j.id, quantity: '10' }], submit: true }, O);
    const svc = c.app.get(NotifyService);
    const lines = await svc.digestLines(f.companyId, f.ownerId, [], true);
    assert.ok(lines.some((l) => /بانتظار الصرف من المستودع/.test(l)), lines.join(' | '));
    // قاعدة الاختبار فيها منشآت أخرى: نتحقق من منشأتنا فقط
    await svc.digests(new Date(), true);
    await svc.digests(new Date(), true);
    assert.equal(await c.prisma.notification.count({ where: { companyId: f.companyId, kind: 'DIGEST' } }), 1, 'مرة في اليوم');
    const d = await c.prisma.notification.findFirstOrThrow({ where: { companyId: f.companyId, kind: 'DIGEST' } });
    assert.match(d.body, /طلب توريد بانتظار الصرف/);
  });

  it('رابط الرحلة برسالة للسائق عند الخروج، إن فعّلتها المنشأة', async () => {
    const off = await call('GET', '/admin/notifications', undefined, O);
    assert.deepEqual(off.j.settings, { notifyDigest: true, notifySms: false });
    assert.deepEqual(off.j.providers, { email: 'resend', sms: 'taqnyat', appUrl: true });
    await call('PUT', '/admin/notifications/settings', { notifySms: true }, O);
    const req = await c.prisma.supplyRequest.findFirstOrThrow({ where: { companyId: f.companyId } });
    await c.prisma.branch.update({ where: { id: f.branchId }, data: { deliveryMode: 'DELIVERY' } });
    await c.prisma.supplyRequest.update({ where: { id: req.id }, data: { deliveryMode: 'DELIVERY' } });
    const t = await call('POST', '/admin/supply/trips', { date: new Date().toISOString().slice(0, 10), sourceId: f.branch2Id, driverName: 'سالم', driverPhone: '0551234567', requestIds: [req.id] }, O);
    assert.equal(t.s, 201, JSON.stringify(t.j));
    // الصرف قد يفشل لعدم وجود رصيد: يكفي التحقق من الرسالة عند الخروج الناجح، فنضع الطلب مصروفًا
    await c.prisma.supplyRequest.update({ where: { id: req.id }, data: { status: 'ISSUED' } });
    const d = await call('POST', `/admin/supply/trips/${t.j.id}/depart`, {}, O);
    assert.equal(d.s, 201, JSON.stringify(d.j));
    for (let i = 0; i < 150 && !got.some((g) => g.path === '/sms'); i++) await new Promise((r) => setTimeout(r, 100));
    const sms = got.find((g) => g.path === '/sms')!;
    assert.deepEqual(sms.body.recipients, ['966551234567']);
    assert.match(String(sms.body.body), new RegExp(`/driver\\?t=${d.j.driverToken}`));

    const test = await call('POST', '/admin/notifications/test', { channel: 'EMAIL', to: 'ops@example.com' }, O);
    assert.equal(test.j.status, 'SENT');
    for (let i = 0; i < 9; i++) await call('POST', '/admin/notifications/test', { channel: 'EMAIL', to: 'ops@example.com' }, O);
    assert.equal((await call('POST', '/admin/notifications/test', { channel: 'EMAIL', to: 'ops@example.com' }, O)).s, 429, 'حد رسائل التجربة');
    const log = await call('GET', '/admin/notifications', undefined, O);
    assert.ok(log.j.rows.every((r: { to: string }) => !r.to.includes('ops@')), 'العناوين مقنّعة في السجل');
  });
});
