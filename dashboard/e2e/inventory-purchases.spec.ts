import { expect, request as pwRequest, test, Page } from '@playwright/test';
import { E2E_PORT } from '../playwright.config';
import { account, login } from './helpers';

/**
 * صفحة «المشتريات»: فاتورة جديدة بمعاينة المجاميع، حفظ وترحيل، مسودة تُعدَّل وتُحذف، عرض فاتورة مرحّلة،
 * مرتجع (رفض الكمية الزائدة ثم ترحيل صحيح)، ورفض الفاتورة بلا أسطر أو بخصم أكبر من قيمتها.
 * صنف ومورد جديدان بالـAPI حتى لا تتأثر الأرقام ببيانات الديمو، وكل فاتورة تُعرَّف برقم مورد فريد.
 */
test.describe.configure({ mode: 'serial' });

test.describe('المشتريات', () => {
  const ITEM = 'صنف E2E للمشتريات';
  const SUP = 'مورد E2E للمشتريات';
  const dialog = (page: Page) => page.getByRole('dialog');
  const row = (page: Page, no: string) => page.locator('tbody tr', { hasText: no });
  const label = (page: Page, text: string) => dialog(page).locator('label', { hasText: text }).locator('input, select').first();
  const tab = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
  let postedNo = '';
  let postedInvoice = '';

  test.beforeAll(async () => {
    const api = await pwRequest.newContext();
    const h = { authorization: `Bearer ${account().token}` };
    const base = `http://127.0.0.1:${E2E_PORT}/api/v1/admin/inventory`;
    const i = await api.post(`${base}/items`, { headers: h, data: { name: ITEM, type: 'RAW', baseUnit: 'جم' } });
    expect(i.ok(), await i.text()).toBe(true);
    const s = await api.post(`${base}/suppliers`, { headers: h, data: { name: SUP } });
    expect(s.ok(), await s.text()).toBe(true);
    await api.dispose();
  });

  test.beforeEach(async ({ page }) => {
    page.on('dialog', (d) => d.accept()); // «ترحيل الفاتورة؟» و«حذف المسودة؟»
    await login(page);
    await page.goto('/inventory/purchases');
    await expect(page.getByRole('button', { name: '+ فاتورة مشتريات' })).toBeEnabled();
  });

  /** يفتح فاتورة جديدة ويملأ سطرًا واحدًا (الصنف الجديد، وحدة أساسية) */
  const fill = async (page: Page, no: string, qty: string, price: string) => {
    await page.getByRole('button', { name: '+ فاتورة مشتريات' }).click();
    await expect(dialog(page)).toBeVisible();
    await label(page, 'المورد').selectOption({ label: SUP });
    await label(page, 'رقم فاتورة المورد').fill(no);
    const line = dialog(page).locator('tbody tr').first();
    await line.locator('select.item-select').selectOption({ label: ITEM });
    const nums = line.locator('input[inputmode="decimal"]');
    await nums.nth(0).fill(qty);
    await nums.nth(1).fill(price);
  };

  test('U1: فاتورة جديدة: المعاينة 20 + 3 ضريبة = 23، وحفظ وترحيل يظهر مرحّلة بالإجمالي', async ({ page }) => {
    postedNo = `PUR-${Date.now()}`;
    await fill(page, postedNo, '10', '2');
    const totals = dialog(page).locator('.totals-box');
    await expect(totals).toContainText(/20\.00/);
    await expect(totals.locator('.grand')).toContainText(/23\.00/);
    await dialog(page).getByRole('button', { name: 'حفظ وترحيل' }).click();
    await expect(dialog(page)).toHaveCount(0);
    const r = row(page, postedNo);
    await expect(r).toHaveCount(1);
    await expect(r.locator('.badge')).toHaveClass(/b-ok/);
    await expect(r).toContainText(/23\.00/);
    await expect(r).toContainText(SUP);
    postedInvoice = (await r.locator('td code').first().innerText()).trim();
    await expect(r.getByRole('button', { name: 'عرض' })).toBeVisible();
    await expect(r.getByRole('button', { name: 'تعديل' })).toHaveCount(0);
  });

  test('U2: مسودة: تُحفظ بحالة انتظار، تعديل الكمية يغيّر الإجمالي، والحذف يزيلها', async ({ page }) => {
    const no = `DRF-${Date.now()}`;
    await fill(page, no, '10', '2');
    await dialog(page).getByRole('button', { name: 'حفظ كمسودة' }).click();
    await expect(dialog(page)).toHaveCount(0);
    const r = row(page, no);
    await expect(r).toHaveCount(1);
    await expect(r.locator('.badge')).toHaveClass(/b-wait/);
    await expect(r).toContainText(/23\.00/);

    await r.getByRole('button', { name: 'تعديل' }).click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).locator('tbody tr').first().locator('input[inputmode="decimal"]').nth(0).fill('20');
    await expect(dialog(page).locator('.totals-box .grand')).toContainText(/46\.00/);
    await dialog(page).getByRole('button', { name: 'حفظ كمسودة' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(row(page, no)).toContainText(/46\.00/);
    await expect(row(page, no)).toHaveCount(1);

    await row(page, no).getByRole('button', { name: 'حذف' }).click();
    await expect(row(page, no)).toHaveCount(0);
  });

  test('U3: عرض فاتورة مرحّلة: التكلفة الداخلة والمستحق للمورد', async ({ page }) => {
    await row(page, postedNo).getByRole('button', { name: 'عرض' }).click();
    const d = dialog(page);
    await expect(d).toContainText(postedInvoice);
    await expect(d).toContainText(ITEM);
    await expect(d.locator('.totals-box .grand')).toContainText(/23\.00/);
    await expect(d.locator('tbody')).toContainText(/20\.00/);
    await d.getByRole('button', { name: 'إغلاق' }).last().click(); // زر الترويسة وزر التذييل
    await expect(d).toHaveCount(0);
  });

  test('U4: مرتجع: كمية أكبر من المتبقي تُرفض، والصحيحة تُرحَّل وتظهر 8 + ضريبة 1.20 = 9.20', async ({ page }) => {
    await row(page, postedNo).getByRole('button', { name: 'مرتجع' }).click();
    const d = dialog(page);
    await expect(d).toContainText('مرتجع من الفاتورة');
    const qty = d.locator('tbody input[inputmode="decimal"]').first();
    await qty.fill('99999');
    await expect(d.locator('.error-box')).toBeVisible();
    await expect(d.getByRole('button', { name: 'حفظ وترحيل' })).toBeDisabled();
    await qty.fill('4');
    await expect(d.locator('.error-box')).toHaveCount(0);
    await d.getByRole('button', { name: 'حفظ وترحيل' }).click();
    await expect(d).toHaveCount(0);

    // ينتقل تلقائيًا إلى تبويب المرتجعات
    const r = page.locator('tbody tr', { hasText: postedInvoice });
    await expect(r).toHaveCount(1);
    await expect(r.locator('.badge')).toHaveClass(/b-ok/);
    await expect(r).toContainText(/9\.20/);
    // والفاتورة تعرض عدد مرتجعاتها
    await tab(page, 'فواتير المشتريات').click();
    await expect(row(page, postedNo)).toContainText('1 مرتجع');
  });

  test('U5: فاتورة بلا أسطر تُرفض برسالة والمربع يبقى ولا تُنشأ فاتورة', async ({ page }) => {
    const before = await page.locator('tbody tr', { has: page.locator('td code') }).count();
    await page.getByRole('button', { name: '+ فاتورة مشتريات' }).click();
    await label(page, 'المورد').selectOption({ label: SUP });
    await dialog(page).getByRole('button', { name: 'حفظ كمسودة' }).click();
    await expect(dialog(page).locator('.error-box')).toBeVisible();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole('button', { name: 'إلغاء' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator('tbody tr', { has: page.locator('td code') })).toHaveCount(before);
  });

  test('U6: خصم الفاتورة أكبر من مجموع الأسطر يُرفض برسالة ولا يُحفظ', async ({ page }) => {
    const no = `BAD-${Date.now()}`;
    await fill(page, no, '1', '1');
    await label(page, 'خصم على الفاتورة').fill('5');
    await dialog(page).getByRole('button', { name: 'حفظ كمسودة' }).click();
    await expect(dialog(page).locator('.error-box')).toBeVisible();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole('button', { name: 'إلغاء' }).click();
    await expect(row(page, no)).toHaveCount(0);
  });
});
