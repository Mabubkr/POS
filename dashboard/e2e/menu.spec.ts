import { expect, test } from '@playwright/test';
import { account, login } from './helpers';

test.describe('المنيو', () => {
  test('بيانات المنيو تظهر، ومنتج جديد يُحفظ ويُعثر عليه بالبحث', async ({ page }) => {
    await login(page);
    await page.goto('/products');
    await expect(page.getByRole('heading', { name: 'المنتجات' })).toBeVisible();
    const count = page.locator('.toolbar').getByText(/\d+ منتج/);
    await expect(count).not.toHaveText('0 منتج');

    const name = `قهوة اختبار ${account().tag}`;
    await page.getByRole('button', { name: '+ منتج جديد' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('الاسم بالعربية *').fill(name);
    await dialog.getByLabel('السعر شامل الضريبة (ر.س) *').fill('12.50');
    await dialog.getByRole('button', { name: 'حفظ' }).click();
    await expect(dialog).toBeHidden();

    await page.getByPlaceholder('بحث بالاسم أو SKU').fill(name);
    await expect(count).toHaveText('1 منتج');
    const card = page.locator('.product-card').filter({ hasText: name });
    await expect(card).toBeVisible();
    await expect(card).toContainText('12.50');
  });
});
