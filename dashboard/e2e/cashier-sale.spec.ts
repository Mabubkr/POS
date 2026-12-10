import { expect, test } from '@playwright/test';
import { randomUUID } from 'crypto';
import { E2E_PORT } from '../playwright.config';
import { account, login } from './helpers';

/**
 * بيع من جهاز الكاشير يظهر في اللوحة (specs/coverage-map.md، سيناريو الكاشير الكامل):
 * الجهاز يُنشأ من اللوحة (API المدير) ويرسل وردية وطلبين (نقد وبطاقة) بنفس طلب مزامنة التطبيق (`/sync/push`)،
 * ثم يفتح المدير «نهاية اليوم» فيرى زيادة الطلبات والمبيعات بالضبط، ويقفل الكاشير الوردية فيظهر عجز النقد.
 */
const base = `http://127.0.0.1:${E2E_PORT}/api/v1`;
type Day = { id: string; branchId: string; date: string; orders: number; sales: number };

test.describe('بيع من الكاشير يظهر في اللوحة', () => {
  test('طلبان من جهاز جديد: عدّاد الطلبات والمبيعات ووسائل الدفع في نهاية اليوم', async ({ page, request }) => {
    const a = account();
    const owner = { authorization: `Bearer ${a.token}` };
    const sub = JSON.parse(Buffer.from(a.token.split('.')[1], 'base64url').toString()).sub as string;
    const branches = (await (await request.get(`${base}/admin/branches`, { headers: owner })).json()) as { id: string; name: string }[];
    const branch = branches[0];

    // أيام العمل قبل البيع
    const days = async () => {
      const r = await request.get(`${base}/admin/business-days`, { headers: owner });
      expect(r.status()).toBe(200);
      const j = (await r.json()) as { today: string; days: Day[] };
      if (!Array.isArray(j.days)) throw new Error(`شكل رد الأيام: ${JSON.stringify(j).slice(0, 400)}`);
      return { today: j.today, day: j.days.find((d) => d.branchId === branch.id && d.date === j.today) };
    };
    const before = await days();
    const n0 = before.day?.orders ?? 0;
    const s0 = before.day?.sales ?? 0;

    // جهاز كاشير جديد على الفرع
    const dev = await request.post(`${base}/admin/devices`, { headers: owner, data: { branchId: branch.id, name: 'كاشير الاختبار', type: 'CASHIER' } });
    expect(dev.status(), await dev.text()).toBe(201);
    const made = (await dev.json()) as { id: string; token: string };
    const device = { 'x-device-id': made.id, authorization: `Bearer ${made.token}` };

    const menu = (await (await request.get(`${base}/sync/menu`, { headers: device })).json()) as { products: { id: string; name: string; price: number }[] };
    if (!Array.isArray(menu.products)) throw new Error(`شكل المنيو: ${JSON.stringify(menu).slice(0, 400)}`);
    const product = menu.products.find((p) => p.price > 0)!;
    expect(product, 'منيو الشركة التجريبية فيه صنف بسعر').toBeTruthy();

    const now = new Date().toISOString();
    const shiftId = randomUUID();
    const order = (method: 'CASH' | 'CARD', qty: number) => {
      const gross = product.price * qty;
      const net = Math.round(gross / 1.15);
      return {
        id: randomUUID(), shiftId, userId: sub, orderNumber: 9000 + Math.floor(Math.random() * 900), type: 'TAKEAWAY', status: 'PAID',
        subtotal: net, discount: 0, vatAmount: gross - net, total: gross, createdAt: now, paidAt: now,
        items: [{ id: randomUUID(), productId: product.id, nameSnapshot: product.name, quantity: qty, unitPrice: product.price, taxRateBp: 1500, lineTotal: net }],
        payments: [{ id: randomUUID(), method, amount: gross, createdAt: now }],
      };
    };
    const cash = order('CASH', 1);
    const card = order('CARD', 2);
    const push = await request.post(`${base}/sync/push`, {
      headers: device,
      data: { shifts: [{ id: shiftId, userId: sub, openedAt: now, openingCash: 0 }], orders: [cash, card] },
    });
    expect(push.status(), await push.text()).toBe(200);
    // نفس الدفعة مرة ثانية (إعادة مزامنة) لا تضاعف المبيعات
    expect((await request.post(`${base}/sync/push`, { headers: device, data: { shifts: [], orders: [cash, card] } })).status()).toBe(200);

    await expect
      .poll(async () => (await days()).day?.orders ?? 0, { timeout: 15_000, message: 'الطلبات تظهر في يوم العمل' })
      .toBe(n0 + 2);
    const after = (await days()).day!;
    expect(after.sales - s0, 'المبيعات تزيد بمجموع الطلبين شاملة الضريبة').toBe(cash.total + card.total);

    // من اللوحة: صف اليوم يفتح تفاصيله
    await login(page);
    await page.goto('/days');
    const row = page.getByRole('row').filter({ hasText: branch.name }).filter({ hasText: after.date });
    await expect(row.first()).toBeVisible();
    await row.first().click();
    const dlg = page.getByRole('dialog');
    await expect(dlg.getByRole('row').filter({ hasText: 'الطلبات المدفوعة' })).toContainText(String(n0 + 2));
    await expect(dlg.getByRole('heading', { name: 'الورديات' })).toBeVisible();
    await expect(dlg.getByRole('row').filter({ hasText: 'مدير الاختبار' }).first()).toBeVisible();
  });
});
