/**
 * م7: رفع الملفات بعد تحديث مكتبة multer — صورة صالحة تُقبل وتُخدم، والأكبر من الحد يُرفض.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, Ctx, Fixture, seed, startApp } from './helpers';

// صورة PNG صغيرة صالحة (1×1)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

describe('رفع صورة المنتج', () => {
  let c: Ctx;
  let f: Fixture;
  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  const upload = (body: Buffer, type = 'image/png') => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(body)], { type }), 'p.png');
    return fetch(`${c.base}/admin/menu/products/${f.productId}/image`, { method: 'POST', headers: { authorization: `Bearer ${f.ownerToken}` }, body: form });
  };

  it('صورة صالحة تُحفظ وتُخدم من رابطها', async () => {
    const r = await upload(PNG);
    assert.equal(r.status, 201, await r.clone().text());
    const p = (await r.json()) as { imageUrl: string };
    assert.match(p.imageUrl, /^\/uploads\/products\/.+\.png$/);
    const img = await fetch(c.base.replace(/\/api\/v1$/, '') + p.imageUrl);
    assert.equal(img.status, 200);
    assert.deepEqual(Buffer.from(await img.arrayBuffer()), PNG);
  });

  it('ملف أكبر من 2 ميجابايت أو بصيغة غير مسموحة يُرفض', async () => {
    const big = await upload(Buffer.alloc(2 * 1024 * 1024 + 10));
    assert.equal(big.status, 413);
    const pdf = await upload(Buffer.from('%PDF-1.4'), 'application/pdf');
    assert.equal(pdf.status, 400);
  });
});

describe('ث9 — حجم الطلبات', () => {
  let c: Ctx;
  let f: Fixture;
  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });

  const send = (path: string, bytes: number) =>
    fetch(`${c.base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${f.ownerToken}` },
      body: JSON.stringify({ pad: 'x'.repeat(bytes) }),
    });

  it('طلب عادي أكبر من 1 ميجابايت يُرفض 413 ولا يُسجَّل خطأ خادم', async () => {
    const r = await send('/admin/categories', 1.5 * 1024 * 1024);
    assert.equal(r.status, 413);
    assert.equal(await c.prisma.errorLog.count({ where: { path: { contains: '/admin/categories' }, lastAt: { gte: new Date(Date.now() - 60_000) } } }), 0);
  });

  it('الاستيراد يقبل حتى 10 ميجابايت (يرفضه التحقق لا الحجم)', async () => {
    const r = await send('/admin/import/products', 3 * 1024 * 1024);
    assert.notEqual(r.status, 413);
  });
});
