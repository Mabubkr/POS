import { expect, request as pwRequest, test, Page } from '@playwright/test';
import { E2E_PORT } from '../playwright.config';
import { account, login } from './helpers';

/**
 * صفحة «وصفات المنيو»: وصفة منتج (تكلفة الطبق ونسبتها)، الهدر %، البدائل، إفراغ الوصفة وتبويب «بدون وصفة»،
 * رفض هدر فوق 1000%، ووصفة إضافة (كمية ثابتة) مع رفض الصنف المكرر.
 * منتج وإضافة وأصناف جديدة بالـAPI، وتكلفة البن من فاتورة مشتريات مرحّلة (5 هللات للجرام)،
 * فالتكلفة المتوقعة ثابتة بغض النظر عن بيانات الديمو.
 */
test.describe.configure({ mode: 'serial' });

test.describe('وصفات المنيو', () => {
  const BEANS = 'بن E2E للوصفات';
  const MILK = 'حليب E2E للوصفات';
  const PROD = 'منتج E2E للوصفة';
  const MOD = 'شوت E2E';
  const dialog = (page: Page) => page.getByRole('dialog');
  const row = (page: Page, name = PROD) => page.locator('tbody tr', { hasText: name });
  const tab = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

  test.beforeAll(async () => {
    const api = await pwRequest.newContext();
    const H = { authorization: `Bearer ${account().token}` };
    const root = `http://127.0.0.1:${E2E_PORT}/api/v1/admin`;
    const ok = async <T>(r: Awaited<ReturnType<typeof api.post>>) => {
      expect(r.ok(), await r.text()).toBe(true);
      return (await r.json()) as T;
    };
    const mkItem = (name: string, unit: string) => api.post(`${root}/inventory/items`, { headers: H, data: { name, type: 'RAW', baseUnit: unit } }).then((r) => ok<{ id: string }>(r));
    const beans = await mkItem(BEANS, 'جم');
    await mkItem(MILK, 'مل');
    const sup = await api.post(`${root}/inventory/suppliers`, { headers: H, data: { name: 'مورد E2E للوصفات' } }).then((r) => ok<{ id: string }>(r));
    const branches = await api.get(`${root}/branches`, { headers: H }).then((r) => ok<{ id: string }[]>(r));
    // 1000 جم × 5 هللات: تكلفة الجرام 5 هللات (الضريبة لا تدخل التكلفة)
    const inv = await api.post(`${root}/inventory/purchase-invoices`, {
      headers: H,
      data: { branchId: branches[0].id, supplierId: sup.id, date: new Date().toISOString().slice(0, 10), lines: [{ itemId: beans.id, quantity: '1000', unit: 'BASE', unitPrice: '5' }] },
    }).then((r) => ok<{ id: string }>(r));
    await ok(await api.post(`${root}/inventory/purchase-invoices/${inv.id}/post`, { headers: H, data: {} }));

    const cats = await api.get(`${root}/menu/categories`, { headers: H }).then((r) => ok<{ id: string }[]>(r));
    await api.post(`${root}/menu/products`, { headers: H, data: { categoryId: cats[0].id, name: PROD, price: 1150 } }).then((r) => ok(r));
    await api.post(`${root}/menu/modifier-groups`, {
      headers: H,
      data: { name: 'مجموعة E2E للوصفات', minSelect: 0, maxSelect: 1, modifiers: [{ name: MOD, price: 300 }] },
    }).then((r) => ok(r));
    await api.dispose();
  });

  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/inventory/recipes');
    await expect(tab(page, 'وصفات المنتجات')).toBeVisible();
    await expect(row(page)).toHaveCount(1);
  });

  /** يضيف سطر مكوّن بالصنف والكمية */
  const addLine = async (page: Page, item: string, qty: string) => {
    await dialog(page).getByRole('button', { name: '+ مكوّن' }).click();
    const last = dialog(page).locator('table.lines-table tbody tr').last();
    await last.locator('select.item-select').selectOption({ label: item });
    await last.locator('input[inputmode="decimal"]').fill(qty);
  };

  test('RC1: منتج بلا وصفة: إضافة 18 جم بن تعطي تكلفة 0.90 ونسبة 9%', async ({ page }) => {
    await expect(row(page)).toContainText('—');
    await row(page).getByRole('button', { name: 'إضافة وصفة' }).click();
    await expect(dialog(page)).toContainText(`وصفة: ${PROD}`);
    await addLine(page, BEANS, '18');
    await dialog(page).getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(row(page)).toContainText(BEANS);
    await expect(row(page)).toContainText(/0\.90/);
    await expect(row(page).locator('.badge')).toContainText('9%');
    await expect(row(page).getByRole('button', { name: 'تعديل' })).toBeVisible();
  });

  test('RC2: هدر 10% يرفع المخصوم إلى 19.8 والتكلفة إلى 0.99', async ({ page }) => {
    await row(page).getByRole('button', { name: 'تعديل' }).click();
    await dialog(page).getByLabel(`نسبة الهدر ${BEANS}`).fill('10');
    await expect(dialog(page)).toContainText('يُخصم 19.8');
    await dialog(page).getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(row(page)).toContainText(/0\.99/);
  });

  test('RC3: بديل للمكوّن يظهر بين قوسين «أو» في الجدول ويبقى بعد إعادة الفتح', async ({ page }) => {
    await row(page).getByRole('button', { name: 'تعديل' }).click();
    await dialog(page).getByRole('button', { name: '+ بديل' }).click();
    await dialog(page).getByLabel('بديل 1', { exact: true }).selectOption({ label: `${MILK} (مل)` });
    await dialog(page).getByLabel('كمية البديل 1').fill('30');
    await dialog(page).getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(row(page)).toContainText(`(أو ${MILK})`);

    await row(page).getByRole('button', { name: 'تعديل' }).click();
    await expect(dialog(page).getByLabel('بديل 1', { exact: true })).toHaveValue(/.+/);
    await expect(dialog(page).getByLabel('كمية البديل 1')).toHaveValue('30');
    await dialog(page).getByRole('button', { name: 'إلغاء' }).click();
  });

  test('RC4: هدر فوق 1000% يُرفض برسالة والمربع يبقى، ولا تتغير الوصفة', async ({ page }) => {
    await row(page).getByRole('button', { name: 'تعديل' }).click();
    await dialog(page).getByLabel(`نسبة الهدر ${BEANS}`).fill('1001');
    await dialog(page).getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(dialog(page).locator('.error-box')).toBeVisible();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole('button', { name: 'إلغاء' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(row(page)).toContainText(/0\.99/);
  });

  test('RC5: إفراغ الوصفة يعيد المنتج إلى «بدون وصفة» ويظهر في الفلتر', async ({ page }) => {
    await row(page).getByRole('button', { name: 'تعديل' }).click();
    await dialog(page).getByRole('button', { name: 'حذف', exact: true }).first().click();
    await dialog(page).getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(row(page).getByRole('button', { name: 'إضافة وصفة' })).toBeVisible();
    await page.getByRole('button', { name: /^بدون وصفة/ }).click();
    await expect(row(page)).toHaveCount(1);
  });

  test('RC6: وصفة إضافة: 18 جم بن تظهر بتكلفة 0.90، وتكرار الصنف يُرفض', async ({ page }) => {
    await tab(page, 'وصفات الإضافات').click();
    const r = row(page, MOD);
    await expect(r).toHaveCount(1);
    await r.getByRole('button', { name: 'إضافة وصفة' }).click();
    await expect(dialog(page)).toContainText(MOD);

    // سطران بنفس الصنف: يُرفض
    const addMod = async (qty: string) => {
      await dialog(page).getByRole('button', { name: '+ سطر' }).click();
      const last = dialog(page).locator('table.lines tbody tr').last();
      await last.locator('select').first().selectOption({ label: `${BEANS} (جم)` });
      await last.locator('input[inputmode="decimal"]').fill(qty);
    };
    await addMod('18');
    await addMod('5');
    await dialog(page).getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(dialog(page).locator('.error-box')).toBeVisible();
    await expect(dialog(page)).toBeVisible();

    // احذف السطر المكرر وأعد الحفظ
    await dialog(page).getByRole('button', { name: 'حذف السطر' }).last().click();
    await dialog(page).getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(row(page, MOD)).toContainText(`${BEANS} 18 جم`);
    await expect(row(page, MOD)).toContainText(/0\.90/);
  });
});
