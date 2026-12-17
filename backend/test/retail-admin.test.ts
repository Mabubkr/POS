/**
 * التجزئة (خاصية retail بالطلب): حقول الصنف والباركودات وصيغ الملصقات في اللوحة، وما يصل للكاشير،
 * وقبول أسطر الوزن ورفض المخالف منها. والمنشأة بلا الخاصية (المطاعم) لا يتغيّر عندها شيء.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
import { bearer, cleanup, client, Ctx, Fixture, seed, shift, startApp } from './helpers';
import { forgetCompany } from '../src/auth/access';

describe('التجزئة: اللوحة والكاشير', () => {
  let c: Ctx;
  let f: Fixture;
  let plain: Fixture;
  let call: ReturnType<typeof client>;
  let A: Record<string, string>;
  let s: ReturnType<typeof shift>;
  let potatoId: string;

  const product = (extra: Record<string, unknown>) => ({ categoryId: f.categoryId, name: `صنف ${randomUUID().slice(0, 6)}`, price: 495, ...extra });

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    plain = await seed(c.prisma);
    call = client(c.base);
    A = bearer(f.ownerToken);
    s = shift(f);
    await call('POST', '/sync/push', { shifts: [s], orders: [] }, f.deviceHeaders);
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, plain);
    await c.close();
  });

  it('بلا الخاصية: حقول التجزئة مرفوضة، وصيغ الملصقات مغلقة، والمنيو بلا تجزئة', async () => {
    const r = await call('POST', '/admin/menu/products', product({ measureUnit: 'KG' }), A);
    assert.equal(r.s, 400, JSON.stringify(r.j));
    assert.match(String(r.j.message), /التجزئة/);
    assert.equal((await call('GET', '/admin/retail/label-formats', undefined, A)).s, 403);
    const menu = await call('GET', '/sync/menu', undefined, f.deviceHeaders);
    assert.equal(menu.s, 200);
    assert.equal(menu.j.retail, null);
    // تعديل صنف عادي كما كان (لوحة المطاعم لا ترسل حقول التجزئة)
    const ok = await call('PUT', `/admin/menu/products/${f.productId}`, { categoryId: f.categoryId, name: 'إسبريسو', price: 1200 }, A);
    assert.equal(ok.s, 200, JSON.stringify(ok.j));
  });

  it('بعد التفعيل: صنف بالوزن بكود ميزان وباركودات منظّفة', async () => {
    await c.prisma.companyFeature.create({ data: { companyId: f.companyId, feature: 'retail', mode: 'ADD', createdByName: 'اختبار' } });
    forgetCompany(f.companyId);
    const r = await call('POST', '/admin/menu/products', product({
      name: 'بطاطس حلوة', measureUnit: 'KG', scaleCode: '2260028',
      barcodes: [{ code: '036000291452' }, { code: ' 96385074 ', packQty: 12 }],
    }), A);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    potatoId = r.j.id;
    const list = (await call('GET', '/admin/menu/products', undefined, A)).j as any[];
    const p = list.find((x) => x.id === potatoId);
    assert.equal(p.measureUnit, 'KG');
    assert.equal(p.scaleCode, '2260028');
    assert.deepEqual(p.barcodes, [{ code: '0036000291452', packQty: 1 }, { code: '96385074', packQty: 12 }]);
  });

  it('الأخطاء الشائعة تُرفض برسالة واضحة', async () => {
    const bad = async (body: Record<string, unknown>, re: RegExp) => {
      const r = await call('POST', '/admin/menu/products', product(body), A);
      assert.equal(r.s, 400, JSON.stringify(r.j));
      assert.match(String(r.j.message), re);
    };
    await bad({ barcodes: [{ code: '2230154002172' }] }, /غير صالح/);
    await bad({ barcodes: [{ code: '0036000291452' }] }, /مستخدم للصنف «بطاطس حلوة»/);
    await bad({ barcodes: [{ code: '96385074' }, { code: '96385074' }] }, /مكرر/);
    await bad({ scaleCode: '2260028' }, /كود الميزان 2260028 مستخدم/);
    const g = await c.prisma.modifierGroup.create({ data: { companyId: f.companyId, name: 'تقطيع', minSelect: 0, maxSelect: 1 } });
    await bad({ measureUnit: 'KG', modifierGroupIds: [g.id] }, /بلا إضافات/);
    // تعديل نفس الصنف بنفس باركوداته مقبول (ليس «مستخدمًا» لنفسه)
    const same = await call('PUT', `/admin/menu/products/${potatoId}`, product({ name: 'بطاطس حلوة', measureUnit: 'KG', scaleCode: '2260028', barcodes: [{ code: '0036000291452' }] }), A);
    assert.equal(same.s, 200, JSON.stringify(same.j));
    assert.equal(await c.prisma.productBarcode.count({ where: { productId: potatoId } }), 1);
  });

  it('صيغ الملصقات: إنشاء وتحقق وتكرار البادئة', async () => {
    const fmt = { name: 'ميزان الخضار (وزن)', prefix: '226', identityLength: 7, valueKind: 'WEIGHT', valueLength: 5, valueDecimals: 3 };
    const r = await call('POST', '/admin/retail/label-formats', fmt, A);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    const wrong = await call('POST', '/admin/retail/label-formats', { ...fmt, prefix: '22', valueLength: 4 }, A);
    assert.equal(wrong.s, 400);
    assert.match(String(wrong.j.message), /13 خانة/);
    const dup = await call('POST', '/admin/retail/label-formats', fmt, A);
    assert.equal(dup.s, 400);
    assert.match(String(dup.j.message), /البادئة 226/);
  });

  it('الكاشير يستلم الباركودات والصيغ، والمطعم لا', async () => {
    const m = (await call('GET', '/sync/menu', undefined, f.deviceHeaders)).j;
    assert.deepEqual(m.retail.barcodes, [{ productId: potatoId, code: '0036000291452', packQty: 1 }]);
    assert.equal(m.retail.labelFormats.length, 1);
    assert.equal(m.retail.labelFormats[0].prefix, '226');
    assert.equal(m.products.find((p: any) => p.id === potatoId).measureUnit, 'KG');
    const other = (await call('GET', '/sync/menu', undefined, plain.deviceHeaders)).j;
    assert.equal(other.retail, null);
  });

  it('سطر الوزن: يُقبل بسعره الصحيح ويُحفظ وزنه، ويُرفض بسعر خاطئ', async () => {
    const line = (unitPrice: number) => {
      const net = Math.round(unitPrice / 1.15);
      const at = new Date().toISOString();
      return {
        id: randomUUID(), shiftId: s.id, userId: f.ownerId, orderNumber: 7, type: 'TAKEAWAY', status: 'PAID',
        subtotal: net, discount: 0, vatAmount: unitPrice - net, total: unitPrice, createdAt: at, paidAt: at,
        items: [{
          id: randomUUID(), productId: potatoId, nameSnapshot: 'بطاطس حلوة', quantity: 1, unitPrice, taxRateBp: 1500, lineTotal: net,
          measureMilli: 1034, measureUnit: 'KG', measureUnitPrice: 495, scanCode: '2260028010346',
        }],
        payments: [{ id: randomUUID(), method: 'CASH', amount: unitPrice, createdAt: at }],
      };
    };
    const good = line(512);
    const r = await call('POST', '/sync/push', { shifts: [], orders: [good] }, f.deviceHeaders);
    assert.equal(r.j.orders[0].result, 'accepted', JSON.stringify(r.j));
    const item = await c.prisma.orderItem.findFirstOrThrow({ where: { orderId: good.id } });
    assert.equal(item.measureMilli, 1034);
    assert.equal(item.measureUnitPrice, 495);
    assert.equal(item.scanCode, '2260028010346');
    // لا تنبيه «سعر أقل من المنيو»: سعر الكيلو في السطر = سعر المنيو
    assert.equal(await c.prisma.orderFlag.count({ where: { orderId: good.id, kind: 'PRICE_BELOW_MENU' } }), 0);

    const wrong = line(500);
    const w = await call('POST', '/sync/push', { shifts: [], orders: [wrong] }, f.deviceHeaders);
    assert.notEqual(w.j.orders[0].result, 'accepted', JSON.stringify(w.j));
    assert.equal(await c.prisma.order.count({ where: { id: wrong.id } }), 0);
  });
});
