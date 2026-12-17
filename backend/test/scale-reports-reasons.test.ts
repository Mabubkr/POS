/**
 * قوائم الأسباب من الإعدادات، والإقفال الجماعي للفروع، والتقارير الجديدة (الكاشير، الموردون، الفوترة، الامتياز، المرفوض عند الاستلام).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bearer, cleanup, client, Ctx, Fixture, paidOrder, seed, settle, shift, startApp } from './helpers';
import { businessDateOf, ymd } from '../src/org/business-day';

describe('قوائم الأسباب والإقفال الجماعي والتقارير الجديدة', () => {
  let c: Ctx;
  let f: Fixture;
  let call: ReturnType<typeof client>;
  let O: Record<string, string>;
  let eggs: string, supplier: string, po: string;
  // يوم العمل لا اليوم التقويمي: قبل الرابعة فجرًا (حد اليوم الافتراضي 240 دقيقة) تُحسب الطلبات على اليوم السابق
  const bizDay = businessDateOf(new Date(), 240);
  const lastMonth = new Date(Date.UTC(bizDay.getUTCFullYear(), bizDay.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  const today = ymd(bizDay);
  // تقارير التوريد والمشتريات (53، 55، 57) بتاريخ المستند بتوقيت الرياض لا بيوم العمل: بين منتصف الليل والرابعة يختلفان
  const docDay = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);

  before(async () => {
    c = await startApp();
    f = await seed(c.prisma);
    call = client(c.base);
    O = bearer(f.ownerToken);
    const it = await call('POST', '/admin/inventory/items', { name: `بيض ${f.tag}`, type: 'RAW', baseUnit: 'حبة', supplyMode: 'SUPPLIER' }, O);
    assert.equal(it.s, 201, JSON.stringify(it.j));
    eggs = it.j.id;
    const s = await call('POST', '/admin/inventory/suppliers', { name: `مزرعة ${f.tag}` }, O);
    supplier = s.j.id;
  });
  after(async () => {
    await c.prisma.reasonCode.deleteMany({ where: { companyId: f.companyId } });
    await c.prisma.periodClose.deleteMany({ where: { companyId: f.companyId } });
    await cleanup(c.prisma, f);
    await c.close();
  });

  it('قائمة الأسباب الافتراضية تُنشأ أول مرة، وتُضاف وتُعدّل وتوقف، ولا تتكرر', async () => {
    const r = await call('GET', '/admin/reasons?kind=RECEIPT_SHORT', undefined, O);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    assert.deepEqual(r.j.map((x: { code: string }) => x.code), ['DAMAGED', 'EXPIRED', 'SPEC', 'SHORT_SUPPLY', 'TEMPERATURE', 'OTHER']);
    assert.equal(r.j.find((x: { code: string }) => x.code === 'OTHER').requiresNote, true);

    const add = await call('POST', '/admin/reasons', { kind: 'RECEIPT_SHORT', code: 'OPEN_PACK', label: 'عبوة مفتوحة' }, O);
    assert.equal(add.s, 201, JSON.stringify(add.j));
    const dup = await call('POST', '/admin/reasons', { kind: 'RECEIPT_SHORT', code: 'OPEN_PACK2', label: 'عبوة مفتوحة' }, O);
    assert.equal(dup.s, 409);
    const bad = await call('POST', '/admin/reasons', { kind: 'RECEIPT_SHORT', code: 'bad code', label: 'x y' }, O);
    assert.equal(bad.s, 400);

    const off = await call('PUT', `/admin/reasons/${add.j.id}`, { isActive: false }, O);
    assert.equal(off.s, 200);
    const active = (await call('GET', '/admin/reasons?kind=RECEIPT_SHORT', undefined, O)).j;
    assert.ok(!active.some((x: { code: string }) => x.code === 'OPEN_PACK'), 'الموقوف لا يظهر للاختيار');
    const all = (await call('GET', '/admin/reasons?kind=RECEIPT_SHORT&all=1', undefined, O)).j;
    assert.ok(all.some((x: { code: string }) => x.code === 'OPEN_PACK'), 'ويبقى في الإعدادات');

    // تصل للكاشير مع نظرة التوريد
    const s = await call('GET', '/sync/supply', undefined, f.deviceHeaders);
    assert.equal(s.s, 200);
    assert.equal(s.j.shortReasons.length, 6);
    const dev = await call('GET', '/sync/reasons?kind=RECEIPT_SHORT', undefined, f.deviceHeaders);
    assert.equal(dev.s, 200);
  });

  it('استلام أمر شراء بسبب من القائمة: «أخرى» تحتاج توضيحًا، والموقوف يُرفض، والكود يُحفظ', async () => {
    const r = await call('POST', '/admin/supply/purchase-orders', {
      supplierId: supplier, deliveryDate: today, send: true,
      lines: [{ branchId: f.branchId, itemId: eggs, quantity: '100', unitPrice: '50' }],
    }, O);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    po = r.j.id;
    const d = (await call('GET', '/sync/supply', undefined, f.deviceHeaders)).j.deliveries.find((x: { id: string }) => x.id === po);
    const lineId = d.lines[0].id;
    const recv = (lines: unknown) => call('POST', `/sync/supply/deliveries/${po}/receive`, { userId: f.ownerId, lines }, f.deviceHeaders);

    const noNote = await recv([{ lineId, receivedQty: '80', shortReasonCode: 'OTHER' }]);
    assert.equal(noNote.s, 400, 'أخرى بلا توضيح');
    const stopped = await recv([{ lineId, receivedQty: '80', shortReasonCode: 'OPEN_PACK' }]);
    assert.equal(stopped.s, 400, 'سبب موقوف');
    const ok = await recv([{ lineId, receivedQty: '80', shortReasonCode: 'DAMAGED', shortReason: 'كسر في 20 حبة' }]);
    assert.equal(ok.s, 200, JSON.stringify(ok.j));
    const line = await c.prisma.purchaseOrderLine.findUniqueOrThrow({ where: { id: lineId } });
    assert.equal(line.shortReasonCode, 'DAMAGED');
    assert.equal(line.shortReason, 'تالف أو مكسور — كسر في 20 حبة');
  });

  it('تقرير المرفوض والناقص يجمع بالسبب والمورد، ويفلتر بالسبب', async () => {
    const r = await call('GET', `/admin/report-center/57?from=${docDay}&to=${docDay}`, undefined, O);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const row = r.j.rows.find((x: { reason: string }) => x.reason === 'تالف أو مكسور');
    assert.ok(row, JSON.stringify(r.j.rows));
    assert.equal(row.lines, 1);
    assert.equal(row.value, 1000, '20 حبة × 50 هللة');
    const byParty = await call('GET', `/admin/report-center/57?from=${docDay}&to=${docDay}&groupBy=party`, undefined, O);
    assert.equal(byParty.j.rows[0].party, `مزرعة ${f.tag}`);
    const other = await call('GET', `/admin/report-center/57?from=${docDay}&to=${docDay}&reasonCode=EXPIRED`, undefined, O);
    assert.equal(other.j.rows.length, 0);
    const detail = await call('GET', `/admin/report-center/57?from=${docDay}&to=${docDay}&groupBy=detail`, undefined, O);
    assert.equal(detail.j.rows[0].short, 20);
  });

  it('الإقفال الجماعي: فحص كل الفروع ثم إقفال الجاهز فقط', async () => {
    await c.prisma.device.update({
      where: { id: f.deviceId },
      data: { createdAt: new Date(Date.now() - 90 * 86400_000), lastSyncAt: new Date(), pendingCount: 0, oldestPendingAt: null },
    });
    const all = await call('GET', `/admin/periods/check-all?month=${lastMonth}`, undefined, O);
    assert.equal(all.s, 200, JSON.stringify(all.j));
    const st = (id: string) => all.j.rows.find((x: { branch: { id: string } }) => x.branch.id === id).status;
    assert.equal(st(f.branchId), 'READY');
    assert.equal(st(f.branch2Id), 'WARN', 'فرع بلا جهاز لا يمكن تأكيده');

    const r = await call('POST', '/admin/periods/close-batch', { month: lastMonth, branchIds: [f.branchId, f.branch2Id] }, O);
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal(r.j.closed, 1);
    assert.equal(r.j.skipped.length, 1);
    assert.equal(r.j.skipped[0].branchId, f.branch2Id);

    const again = await call('GET', `/admin/periods/check-all?month=${lastMonth}`, undefined, O);
    assert.equal(again.j.rows.find((x: { branch: { id: string } }) => x.branch.id === f.branchId).status, 'CLOSED');
    const list = await call('GET', `/admin/periods?month=${lastMonth}`, undefined, O);
    assert.equal(list.j.length, 1);
    assert.equal(list.j[0].lateOrders, 0);
  });

  it('حالة المزامنة والفوترة ترجع بيانات الفرع للبحث والتجميع', async () => {
    const s = await call('GET', '/admin/sync-status', undefined, O);
    assert.equal(s.s, 200);
    assert.ok('region' in s.j[0].branch && 'franchisee' in s.j[0].branch && 'code' in s.j[0].branch);
    const z = await call('GET', '/admin/zatca/devices', undefined, O);
    assert.equal(z.s, 200);
    assert.equal(typeof z.j[0].failedDocuments, 'number');
  });

  it('التقارير الجديدة تعمل، والمجموعات الجديدة في الكتالوج', async () => {
    const cat = (await call('GET', '/admin/report-center', undefined, O)).j as { id: string; group: string }[];
    for (const id of ['50', '51', '52', '53', '54', '55', '56', '57', '58', '59', '60', '61']) assert.ok(cat.some((x) => x.id === id), id);
    assert.equal(cat.find((x) => x.id === '30')!.group, 'الكاشير والورديات');
    for (const q of ['50', '51', '52', '53', '54', '54&groupBy=year', '55', '56', `56&supplierId=${supplier}`, '58', '58&groupBy=device', '59', '60', '60&groupBy=franchisee', '61', '61&groupBy=branch', '61&groupBy=month']) {
      const r = await call('GET', `/admin/report-center/${q.split('&')[0]}?from=${today}&to=${today}${q.includes('&') ? '&' + q.split('&').slice(1).join('&') : ''}`, undefined, O);
      assert.equal(r.s, 200, `${q}: ${JSON.stringify(r.j).slice(0, 300)}`);
    }
    // الموردون: الصافي من استلام أمر الشراء (80 × 50)
    const rank = await call('GET', `/admin/report-center/53?from=${docDay}&to=${docDay}`, undefined, O);
    assert.equal(rank.j.rows[0].net, 4000);
    assert.equal(rank.j.rows[0].share, 1);
    const prices = await call('GET', `/admin/report-center/55?from=${docDay}&to=${docDay}`, undefined, O);
    assert.equal(Number(prices.j.rows[0].lastCost), 50);
  });

  it('تقارير الكاشير بالبيانات: الأداء والورديات والإلغاءات، والفوترة تعرض الجهاز غير المربوط', async () => {
    const s = shift(f);
    assert.equal((await call('POST', '/sync/push', { shifts: [s], orders: [] }, f.deviceHeaders)).s, 200);
    const o1 = paidOrder(f, s.id, { gross: 2300 });
    // خصم 1.00 قبل الضريبة على صنف 10.00: الصافي 9.00 والضريبة 1.35
    const o2base = paidOrder(f, s.id, { gross: 1150 });
    const o2 = { ...o2base, discount: 100, subtotal: 900, vatAmount: 135, total: 1035, payments: [{ ...o2base.payments[0], amount: 1035 }] };
    const v = paidOrder(f, s.id, { gross: 1150, extra: { status: 'VOIDED', voidReason: 'خطأ في الإدخال', voidedAt: new Date().toISOString() } });
    const p = await call('POST', '/sync/push', { shifts: [], orders: [o1, o2, v] }, f.deviceHeaders);
    assert.equal(p.s, 200, JSON.stringify(p.j));
    await settle(c, f.companyId);

    const perf = await call('GET', `/admin/report-center/50?from=${today}&to=${today}`, undefined, O);
    assert.equal(perf.s, 200, JSON.stringify(perf.j));
    const me = perf.j.rows[0];
    assert.equal(me.invoices, 2, JSON.stringify({ push: p.j, me }));
    assert.equal(me.voidCount, 1);
    assert.equal(me.shifts, 1);
    assert.equal(me.discountCount, 1);
    const sh = await call('GET', `/admin/report-center/51?from=${today}&to=${today}`, undefined, O);
    assert.equal(sh.j.rows[0].open, 1, 'الوردية مفتوحة');
    const voids = await call('GET', `/admin/report-center/52?from=${today}&to=${today}`, undefined, O);
    const vr = voids.j.rows.find((x: { kind: string }) => x.kind === 'إلغاء فاتورة');
    assert.ok(vr, JSON.stringify(voids.j.rows));
    assert.equal(vr.reason, 'خطأ في الإدخال');
    const z = await call('GET', `/admin/report-center/58?from=${today}&to=${today}`, undefined, O);
    assert.equal(z.s, 200, JSON.stringify(z.j));
    assert.equal(z.j.totals.unlinked, 1, 'جهاز الكاشير غير مربوط بالهيئة');
    const zd = await call('GET', `/admin/report-center/58?from=${today}&to=${today}&groupBy=device`, undefined, O);
    assert.equal(zd.s, 200, JSON.stringify(zd.j));
  });

  it('أسباب الإلغاء والمرتجع: تصل مع المنيو، وتعديلها يغيّر علامة المنيو، والكود يُحفظ ويُجمَّع في التقرير', async () => {
    const m1 = await call('GET', '/sync/menu', undefined, f.deviceHeaders);
    assert.equal(m1.s, 200);
    assert.deepEqual(m1.j.reasons.ORDER_VOID.map((x: { code: string }) => x.code), ['ENTRY_ERROR', 'CUSTOMER_REQUEST', 'DELAY', 'QUALITY', 'OTHER']);
    assert.ok(m1.j.reasons.ORDER_RETURN.some((x: { code: string }) => x.code === 'WRONG_ITEM'));
    await new Promise((r) => setTimeout(r, 20));
    const add = await call('POST', '/admin/reasons', { kind: 'ORDER_VOID', code: 'TEST_ORDER', label: 'طلب تجريبي' }, O);
    assert.equal(add.s, 201, JSON.stringify(add.j));
    const co = await c.prisma.company.findUniqueOrThrow({ where: { id: f.companyId }, select: { menuChangedAt: true } });
    assert.ok(co.menuChangedAt && co.menuChangedAt.toISOString() !== m1.j.menuStamp, 'العلامة تغيّرت فتسحب الأجهزة المنيو');

    const s = shift(f);
    await call('POST', '/sync/push', { shifts: [s], orders: [] }, f.deviceHeaders);
    const v = paidOrder(f, s.id, { gross: 2300, extra: { status: 'VOIDED', voidReason: 'مشكلة في الجودة — بارد', voidReasonCode: 'QUALITY', voidedAt: new Date().toISOString() } });
    const p = await call('POST', '/sync/push', { shifts: [], orders: [v] }, f.deviceHeaders);
    assert.equal(p.j.orders[0].result, 'accepted', JSON.stringify(p.j));
    const saved = await c.prisma.order.findUniqueOrThrow({ where: { id: v.id } });
    assert.equal(saved.voidReasonCode, 'QUALITY');

    const r = await call('GET', `/admin/report-center/62?from=${today}&to=${today}`, undefined, O);
    assert.equal(r.s, 200, JSON.stringify(r.j));
    const q = r.j.rows.find((x: { reason: string }) => x.reason === 'مشكلة في الجودة');
    assert.ok(q, JSON.stringify(r.j.rows));
    assert.equal(q.kind, 'إلغاء فاتورة');
    assert.equal(q.amount, 2300);
    // السجل القديم بلا كود يُجمع بنصه
    assert.ok(r.j.rows.some((x: { reason: string }) => x.reason === 'خطأ في الإدخال'));
    const byCashier = await call('GET', `/admin/report-center/62?from=${today}&to=${today}&groupBy=cashier&kind=VOID`, undefined, O);
    assert.equal(byCashier.s, 200);
  });

  it('مسؤول التوريد يعدّل أسباب الاستلام فقط، لا أسباب الفواتير', async () => {
    const role = await call('POST', '/admin/roles', { name: 'توريد', permissions: ['supply.settings'] }, O);
    const pass = 'Supply#123';
    await call('POST', '/admin/users', { name: 'توريد', email: `sp.${f.tag}@test.local`, password: pass, mustChangePassword: false, roleId: role.j.id, branchIds: [f.branchId] }, O);
    const S = bearer((await call('POST', '/auth/login', { email: `sp.${f.tag}@test.local`, password: pass })).j.token);
    assert.equal((await call('POST', '/admin/reasons', { kind: 'RECEIPT_SHORT', code: 'WET', label: 'مبلل' }, S)).s, 201);
    assert.equal((await call('POST', '/admin/reasons', { kind: 'ORDER_RETURN', code: 'NOPE', label: 'غير مسموح' }, S)).s, 403);
  });

  it('تقارير الامتياز والموردين تحتاج صلاحيتها فوق عرض التقارير', async () => {
    const role = await call('POST', '/admin/roles', { name: 'محلل', permissions: ['reports.view'] }, O);
    assert.equal(role.s, 201, JSON.stringify(role.j));
    const pass = 'Analyst#123';
    const u = await call('POST', '/admin/users', { name: 'محلل', email: `an.${f.tag}@test.local`, password: pass, mustChangePassword: false, roleId: role.j.id, branchIds: [f.branchId, f.branch2Id] }, O);
    assert.equal(u.s, 201, JSON.stringify(u.j));
    const login = await call('POST', '/auth/login', { email: `an.${f.tag}@test.local`, password: pass });
    const A = bearer(login.j.token);
    const cat = (await call('GET', '/admin/report-center', undefined, A)).j as { id: string }[];
    assert.ok(cat.some((x) => x.id === '50'));
    assert.ok(!cat.some((x) => x.id === '60' || x.id === '53'), 'المحجوبة لا تظهر');
    const r = await call('GET', `/admin/report-center/60?from=${today}&to=${today}`, undefined, A);
    assert.equal(r.s, 403);
  });
});
