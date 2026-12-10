import { expect, request as pwRequest, test, Page } from '@playwright/test';
import { E2E_PORT } from '../playwright.config';
import { account, login } from './helpers';

/**
 * صفحة «التصنيع»: تخطيط أمر بفحص التوفر والتكلفة التقديرية، إكماله بناتج فعلي وتكلفة إضافية
 * (الإنتاجية والتكلفة الفعلية في شاشة العرض)، تنبيه النقص، حذف المسودة، وتبويب التقرير.
 * دقيق جديد بتكلفة ثابتة (جرامان للهللة) وصنف مُحضّر بوصفة 800 جم دقيق لكل 1000 جم عجين.
 */
test.describe.configure({ mode: 'serial' });

test.describe('التصنيع', () => {
  const FLOUR = 'دقيق E2E للتصنيع';
  const DOUGH = 'عجين E2E';
  const dialog = (page: Page) => page.getByRole('dialog');
  const orderRow = (page: Page, text: string) => page.locator('tbody tr', { hasText: DOUGH }).filter({ hasText: text });
  const labelled = (page: Page, text: string) => dialog(page).locator('label', { hasText: text }).locator('input, select').first();
  let api: Awaited<ReturnType<typeof pwRequest.newContext>>;
  let branchId = '', doughId = '';
  const H = () => ({ authorization: `Bearer ${account().token}` });
  const root = `http://127.0.0.1:${E2E_PORT}/api/v1/admin/inventory`;

  test.beforeAll(async () => {
    api = await pwRequest.newContext();
    const ok = async <T>(r: Awaited<ReturnType<typeof api.post>>) => {
      expect(r.ok(), await r.text()).toBe(true);
      return (await r.json()) as T;
    };
    const flour = await api.post(`${root}/items`, { headers: H(), data: { name: FLOUR, type: 'RAW', baseUnit: 'جم' } }).then((r) => ok<{ id: string }>(r));
    const dough = await api.post(`${root}/items`, { headers: H(), data: { name: DOUGH, type: 'PREPARED', baseUnit: 'جم' } }).then((r) => ok<{ id: string }>(r));
    doughId = dough.id;
    await ok(await api.put(`${root}/items/${dough.id}/production-recipe`, { headers: H(), data: { outputQty: '1000', lines: [{ itemId: flour.id, quantity: '800' }] } }));
    const sup = await api.post(`${root}/suppliers`, { headers: H(), data: { name: 'مورد E2E للتصنيع' } }).then((r) => ok<{ id: string }>(r));
    const branches = await api.get(`http://127.0.0.1:${E2E_PORT}/api/v1/admin/branches`, { headers: H() }).then((r) => ok<{ id: string }[]>(r));
    branchId = branches[0].id;
    // 5000 جم × هللتان = 100 ر.س (الضريبة خارج التكلفة)
    const inv = await api.post(`${root}/purchase-invoices`, {
      headers: H(),
      data: { branchId, supplierId: sup.id, date: new Date().toISOString().slice(0, 10), lines: [{ itemId: flour.id, quantity: '5000', unit: 'BASE', unitPrice: '2' }] },
    }).then((r) => ok<{ id: string }>(r));
    await ok(await api.post(`${root}/purchase-invoices/${inv.id}/post`, { headers: H(), data: {} }));
  });
  test.afterAll(async () => { await api.dispose(); });

  test.beforeEach(async ({ page }) => {
    page.on('dialog', (d) => d.accept()); // «إكمال الأمر وترحيله؟» و«حذف أمر التصنيع؟»
    await login(page);
    await page.goto('/inventory/production');
    await expect(page.getByRole('button', { name: '+ أمر تصنيع' })).toBeEnabled();
  });

  test('PD1: تخطيط أمر: الكمية تُملأ من الوصفة، المطلوب 800 متوفر، التقدير 16.00، ويُنشأ قيد التنفيذ', async ({ page }) => {
    await page.getByRole('button', { name: '+ أمر تصنيع' }).click();
    await expect(dialog(page).getByRole('button', { name: 'إنشاء الأمر' })).toBeDisabled();
    await labelled(page, 'الصنف المُنتج').selectOption({ label: DOUGH });
    await expect(labelled(page, 'الكمية المخططة')).toHaveValue('1000');
    const comp = dialog(page).locator('table.lines-table tbody tr', { hasText: FLOUR });
    await expect(comp).toContainText('800');
    await expect(comp.locator('.badge')).toHaveClass(/b-ok/);
    await expect(dialog(page).locator('tfoot')).toContainText(/16\.00/);
    await dialog(page).getByRole('button', { name: 'إنشاء الأمر' }).click();
    // يفتح التنفيذ مباشرة؛ نغلقه فيبقى الأمر قيد التنفيذ
    await expect(dialog(page)).toContainText('تنفيذ أمر التصنيع');
    await dialog(page).getByRole('button', { name: 'إغلاق (يبقى قيد التنفيذ)' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(orderRow(page, 'قيد التنفيذ')).toHaveCount(1);
  });

  test('PD2: إكمال بناتج 900 وتكلفة إضافية 4: الإنتاجية 90.0% والتكلفة الفعلية 20.00', async ({ page }) => {
    await orderRow(page, 'قيد التنفيذ').getByRole('button', { name: 'تنفيذ وإكمال' }).click();
    await expect(dialog(page)).toContainText('تنفيذ أمر التصنيع');
    await labelled(page, 'الكمية الفعلية المنتجة').fill('900');
    await labelled(page, 'تكاليف إضافية').fill('4');
    await expect(dialog(page).locator('.kpis')).toContainText('90.0%');
    await dialog(page).getByRole('button', { name: 'إكمال وترحيل' }).click();
    // تفتح شاشة العرض بالأرقام المعتمدة
    const view = dialog(page);
    await expect(view).toContainText('أمر التصنيع');
    await expect(view.locator('.kpis')).toContainText('90.0%');
    await expect(view.locator('.kpis')).toContainText(/20\.00/);
    await expect(view.locator('tfoot')).toContainText(/20\.00/);
    await view.getByRole('button', { name: 'إغلاق' }).last().click();
    await expect(dialog(page)).toHaveCount(0);
    const done = orderRow(page, 'مكتمل');
    await expect(done).toHaveCount(1);
    await expect(done).toContainText(/20\.00/);
    await expect(done.locator('.badge').first()).toBeVisible();
    await expect(done.getByRole('button', { name: 'عرض' })).toBeVisible();
    await expect(done.getByRole('button', { name: 'تنفيذ وإكمال' })).toHaveCount(0);
  });

  test('PD3: كمية تفوق الرصيد: يظهر النقص باللون الأحمر، وتنبيه السالب عند التنفيذ', async ({ page }) => {
    await page.getByRole('button', { name: '+ أمر تصنيع' }).click();
    await labelled(page, 'الصنف المُنتج').selectOption({ label: DOUGH });
    await labelled(page, 'الكمية المخططة').fill('100000');
    const comp = dialog(page).locator('table.lines-table tbody tr', { hasText: FLOUR });
    await expect(comp.locator('.badge')).toHaveClass(/b-err/);
    await dialog(page).getByRole('button', { name: 'إنشاء الأمر' }).click();
    await expect(dialog(page).locator('.warn-box')).toContainText('أكبر من رصيد الفرع');
    await dialog(page).getByRole('button', { name: 'إغلاق (يبقى قيد التنفيذ)' }).click();
    // تنظيف: حذف المسودة
    await orderRow(page, 'قيد التنفيذ').getByRole('button', { name: 'حذف' }).click();
    await expect(orderRow(page, 'قيد التنفيذ')).toHaveCount(0);
  });

  test('PD4: مسودة أنشئت بالـAPI تُحذف من الجدول، والمكتمل لا يعرض زر حذف', async ({ page }) => {
    const r = await api.post(`${root}/production/orders`, {
      headers: H(),
      data: { branchId, date: new Date().toISOString().slice(0, 10), outputItemId: doughId, plannedQty: '500', reason: 'مسودة للحذف E2E' },
    });
    expect(r.ok(), await r.text()).toBe(true);
    await page.reload();
    const draft = page.locator('tbody tr', { hasText: 'مسودة للحذف E2E' });
    await expect(draft).toHaveCount(1);
    await draft.getByRole('button', { name: 'حذف' }).click();
    await expect(draft).toHaveCount(0);
    await expect(orderRow(page, 'مكتمل').getByRole('button', { name: 'حذف' })).toHaveCount(0);
  });

  test('PD5: تبويب التقرير يعرض الصنف المنتَج بعد الإكمال', async ({ page }) => {
    await page.getByRole('button', { name: 'تقرير الإنتاج والانحرافات' }).click();
    await expect(page.locator('tbody', { hasText: DOUGH }).first()).toBeVisible();
  });
});
