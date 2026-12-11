/** برنامج الولاء: حساب النقاط، تسجيل العميل برقمه، العكس عند الإلغاء والاسترجاع، العزل بين المنشآت */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pointsFor, refundShare, LoyaltyService } from '../src/loyalty/loyalty.service';
import { normalizePhone } from '../src/loyalty/phone';
import { client, cleanup, Ctx, Fixture, paidOrder, seed, settle, shift, startApp } from './helpers';
import { OrderPostService } from '../src/sync/order-post.service';

describe('حساب النقاط (دوال خالصة)', () => {
  it('ريال كامل فقط: 28.00 = 28 نقطة، 28.99 = 28، 0.99 = 0', () => {
    assert.equal(pointsFor(2800, 1), 28);
    assert.equal(pointsFor(2899, 1), 28);
    assert.equal(pointsFor(99, 1), 0);
    assert.equal(pointsFor(2800, 2), 56);
    assert.equal(pointsFor(-500, 1), 0);
  });
  it('حصة الاسترجاع تقريب للأسفل ولا تتجاوز المُنح', () => {
    assert.equal(refundShare(28, 1400, 2800), 14);
    assert.equal(refundShare(28, 1000, 2800), 10);
    assert.equal(refundShare(28, 9999, 2800), 28);
    assert.equal(refundShare(0, 100, 2800), 0);
  });
  it('الجوال: صيغ مختلفة تتوحّد، وغير الصالح null', () => {
    for (const v of ['0501234567', '501234567', '+966 50 123 4567', '00966501234567', '٠٥٠١٢٣٤٥٦٧']) assert.equal(normalizePhone(v), '0501234567', v);
    for (const v of ['', null, '12345', '0401234567', '05012345678']) assert.equal(normalizePhone(v as string), null, String(v));
  });
});

describe('الولاء على قاعدة حقيقية', () => {
  let c: Ctx;
  let f: Fixture;
  let other: Fixture;
  let sh: ReturnType<typeof shift>;
  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    other = await seed(c.prisma);
    await c.prisma.company.update({ where: { id: f.companyId }, data: { loyaltyEnabled: true, loyaltyEarnPerSar: 1 } });
    sh = shift(f, new Date(Date.now() - 3600_000).toISOString());
  });
  after(async () => {
    await c.prisma.loyaltyEntry.deleteMany({ where: { companyId: { in: [f.companyId, other.companyId] } } });
    await cleanup(c.prisma, f);
    await cleanup(c.prisma, other);
    await c.close();
  });

  const push = async (orders: unknown[], withShift = true) => {
    const r = await client(c.base)('POST', '/sync/push', { shifts: withShift ? [sh] : [], orders }, f.deviceHeaders);
    assert.ok(r.s < 300, JSON.stringify(r.j));
    await settle(c, f.companyId);
    return r.j;
  };
  const cust = (phone: string) => c.prisma.customer.findUnique({ where: { companyId_phone: { companyId: f.companyId, phone } } });
  const entries = (customerId: string) => c.prisma.loyaltyEntry.findMany({ where: { customerId }, orderBy: { createdAt: 'asc' } });

  it('طلب مدفوع برقم جوال: يُسجَّل العميل وتُمنح النقاط مرة واحدة حتى مع إعادة الإرسال', async () => {
    const o = { ...paidOrder(f, sh.id), customerPhone: '+966 50 000 1111' };
    await push([o]);
    await push([o], false); // إعادة إرسال
    await c.app.get(OrderPostService).drain(true, f.companyId);
    const cu = await cust('0500001111');
    assert.ok(cu, 'العميل مسجَّل بالصيغة الموحّدة');
    const es = await entries(cu!.id);
    assert.equal(es.length, 1);
    assert.equal(es[0].kind, 'EARN');
    assert.equal(es[0].points, Math.floor(o.total / 100));
    assert.equal(cu!.loyaltyPoints, es[0].points);
    const row = await c.prisma.order.findUnique({ where: { id: o.id } });
    assert.equal(row!.customerId, cu!.id, 'الطلب مربوط بالعميل');
  });

  it('بلا جوال: لا عميل ولا نقاط', async () => {
    const before = await c.prisma.customer.count({ where: { companyId: f.companyId } });
    await push([paidOrder(f, sh.id)], false);
    assert.equal(await c.prisma.customer.count({ where: { companyId: f.companyId } }), before);
  });

  it('الولاء مغلق: لا نقاط', async () => {
    await c.prisma.company.update({ where: { id: f.companyId }, data: { loyaltyEnabled: false } });
    await push([{ ...paidOrder(f, sh.id), customerPhone: '0500002222' }], false);
    assert.equal(await cust('0500002222'), null);
    await c.prisma.company.update({ where: { id: f.companyId }, data: { loyaltyEnabled: true } });
  });

  it('العزل: نفس الجوال في منشأة أخرى عميل مختلف ورصيد مستقل', async () => {
    await push([{ ...paidOrder(f, sh.id), customerPhone: '0500003333' }], false);
    const a = await cust('0500003333');
    const b = await c.prisma.customer.findUnique({ where: { companyId_phone: { companyId: other.companyId, phone: '0500003333' } } });
    assert.ok(a);
    assert.equal(b, null);
  });

  it('الإدارة: التسوية اليدوية بسبب، ولا يهبط الرصيد تحت الصفر', async () => {
    const svc = c.app.get(LoyaltyService);
    const cu = (await cust('0500001111'))!;
    const bal = cu.loyaltyPoints;
    const up = await svc.adjust(f.companyId, cu.id, 10, 'مكافأة');
    assert.equal(up!.loyaltyPoints, bal + 10);
    const down = await svc.adjust(f.companyId, cu.id, -100000, 'تصفير');
    assert.equal(down!.loyaltyPoints, 0);
    assert.equal(await svc.adjust(other.companyId, cu.id, 5, 'عميل منشأة أخرى'), null);
  });

  it('الاسترجاع الجزئي ثم الإلغاء: يُعكس بقدر الحصة ولا يتجاوز ما مُنح', async () => {
    const phone = '0500004444';
    const o = { ...paidOrder(f, sh.id, { gross: 2000 }), customerPhone: phone };
    await push([o], false);
    const cu = (await cust(phone))!;
    assert.equal((await entries(cu.id)).filter((e) => e.kind === 'EARN')[0].points, 20);

    // استرجاع نصف الطلب: يُعكس 10 نقاط
    const half = paidOrder(f, sh.id, { gross: 1000, extra: { status: 'REFUNDED', refundOfId: o.id, customerPhone: phone } });
    const r = await push([half], false);
    assert.equal(r.orders[0].result, 'accepted', JSON.stringify(r));
    await c.app.get(OrderPostService).drain(true, f.companyId);
    let now = await c.prisma.customer.findUniqueOrThrow({ where: { id: cu.id } });
    assert.equal(now.loyaltyPoints, 10);

    // إعادة معالجة الاسترجاع لا تكرر العكس
    await c.prisma.order.update({ where: { id: half.id }, data: { postedAt: null, postClaimAt: null } });
    await c.app.get(OrderPostService).drain(true, f.companyId);
    now = await c.prisma.customer.findUniqueOrThrow({ where: { id: cu.id } });
    assert.equal(now.loyaltyPoints, 10);
    assert.equal((await entries(cu.id)).filter((e) => e.kind === 'REVERSE_REFUND').length, 1);

    // إلغاء الأصل بعد استرجاع نصفه: يُعكس الباقي فقط (10) فيصير الرصيد 0 لا -10
    await push([{ ...o, status: 'VOIDED' }], false);
    await c.app.get(OrderPostService).drain(true, f.companyId);
    now = await c.prisma.customer.findUniqueOrThrow({ where: { id: cu.id } });
    assert.equal(now.loyaltyPoints, 0);
    const sum = (await entries(cu.id)).reduce((t, e) => t + e.points, 0);
    assert.equal(sum, now.loyaltyPoints, 'الرصيد = مجموع الدفتر');
  });
});

import { tooMany } from '../src/loyalty/loyalty-public.controller';

describe('صفحة التسجيل العامة (QR)', () => {
  let c: Ctx;
  let f: Fixture;
  let code: string;
  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    const co = await c.prisma.company.update({ where: { id: f.companyId }, data: { loyaltyEnabled: true } });
    code = co.loyaltyJoinCode!;
  });
  after(async () => {
    await cleanup(c.prisma, f);
    await c.close();
  });
  const join = (body: Record<string, unknown>, who = code) => client(c.base)('POST', `/public/loyalty/${who}/join`, { openedAt: Date.now() - 5000, ...body });
  const cust = (phone: string) => c.prisma.customer.findUnique({ where: { companyId_phone: { companyId: f.companyId, phone } } });

  it('الشركة لها رمز تلقائي، والصفحة تعرض الاسم والشعار فقط', async () => {
    assert.ok(code && code.length >= 8);
    const r = await client(c.base)('GET', `/public/loyalty/${code}`);
    assert.equal(r.s, 200);
    assert.deepEqual(Object.keys(r.j).sort(), ['color', 'coverUrl', 'dark', 'logoUrl', 'name', 'nameEn', 'perks', 'subtitle', 'title']);
  });

  it('التصميم: يحفظ الألوان والعناوين والمزايا (حتى 4) ويظهر في الصفحة العامة', async () => {
    const co = await c.prisma.company.findUniqueOrThrow({ where: { id: f.companyId } });
    assert.equal(co.loyaltyColor, null);
    await c.prisma.company.update({ where: { id: f.companyId }, data: { loyaltyColor: '#AA3355', loyaltyTitle: 'أهلًا', loyaltyPerks: 'أ\nب' } });
    const r = await client(c.base)('GET', `/public/loyalty/${code}`);
    assert.equal(r.j.color, '#AA3355');
    assert.equal(r.j.title, 'أهلًا');
    assert.deepEqual(r.j.perks, ['أ', 'ب']);
  });

  it('تسجيل جديد: عميل بالجوال الموحّد والاسم والموافقة، ومصدره QR', async () => {
    const r = await join({ phone: '+966 55 100 2000', name: ' سارة ', marketingConsent: true });
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.deepEqual(r.j, { ok: true });
    const cu = await cust('0551002000');
    assert.equal(cu!.name, 'سارة');
    assert.equal(cu!.marketingConsent, true);
    assert.ok(cu!.marketingConsentAt);
    assert.equal(cu!.joinedVia, 'QR');
  });

  it('عميل موجود: الرد نفسه، لا يُغيَّر اسمه ولا تُسحب موافقته، ولا يُكشف شيء عنه', async () => {
    await c.prisma.customer.create({ data: { companyId: f.companyId, phone: '0551003000', name: 'محمد', loyaltyPoints: 77, marketingConsent: true, marketingConsentAt: new Date() } });
    const r = await join({ phone: '0551003000', name: 'منتحل', marketingConsent: false });
    assert.equal(r.s, 200);
    assert.deepEqual(r.j, { ok: true });
    const cu = await cust('0551003000');
    assert.equal(cu!.name, 'محمد');
    assert.equal(cu!.marketingConsent, true);
    assert.equal(cu!.loyaltyPoints, 77);
  });

  it('جوال بلا اسم يكمل اسمه من الصفحة، والموافقة تُضاف ولا تُفرض', async () => {
    await c.prisma.customer.create({ data: { companyId: f.companyId, phone: '0551004000' } });
    await join({ phone: '0551004000', name: 'ليلى', marketingConsent: true });
    const cu = await cust('0551004000');
    assert.equal(cu!.name, 'ليلى');
    assert.equal(cu!.marketingConsent, true);
    const r = await join({ phone: '0551005000' });
    assert.equal(r.s, 200);
    assert.equal((await cust('0551005000'))!.marketingConsent, false, 'بلا موافقة صريحة لا تُسجَّل');
  });

  it('الرفض: جوال خاطئ، رمز مجهول، فخ الروبوتات، وولاء مغلق', async () => {
    assert.equal((await join({ phone: '123' })).s, 400);
    assert.equal((await join({ phone: '0551006000' }, 'nope123456')).s, 404);
    assert.equal((await join({ phone: '0551006000', website: 'http://spam' })).s, 400);
    assert.equal((await client(c.base)('POST', `/public/loyalty/${code}/join`, { phone: '0551006000', openedAt: Date.now() })).s, 400, 'أسرع من إنسان');
    assert.equal(await cust('0551006000'), null);
    await c.prisma.company.update({ where: { id: f.companyId }, data: { loyaltyEnabled: false } });
    assert.equal((await client(c.base)('GET', `/public/loyalty/${code}`)).s, 404);
    await c.prisma.company.update({ where: { id: f.companyId }, data: { loyaltyEnabled: true } });
  });

  it('حدّ المحاولات: الجوال الواحد 3 في الساعة، ويُحرَّر بعد الساعة', () => {
    const t0 = 1_000_000_000_000;
    assert.equal(tooMany('k', 3, t0), false);
    assert.equal(tooMany('k', 3, t0 + 1), false);
    assert.equal(tooMany('k', 3, t0 + 2), false);
    assert.equal(tooMany('k', 3, t0 + 3), true);
    assert.equal(tooMany('k', 3, t0 + 3_700_000), false);
  });
});
