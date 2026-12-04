import { expect, test } from '@playwright/test';
import { login } from './helpers';

test.describe('القائمة', () => {
  test('المجموعات الجديدة، وأوامر الشراء في المشتريات، والأسباب شاشة واحدة بتبويبين', async ({ page }) => {
    await login(page);
    const side = page.getByRole('complementary', { name: 'القائمة الرئيسية' });
    for (const g of ['التوريد للفروع', 'التوزيع والأسطول', 'الامتياز', 'الإقفال والفوترة', 'الإعدادات']) {
      await expect(side.getByRole('button', { name: g, exact: true })).toBeVisible();
    }

    await page.goto('/supply/purchase-orders');
    await expect(page.locator('.crumb')).toHaveText('المشتريات');
    await expect(page.locator('.subnav a.on')).toHaveText('أوامر الشراء للفروع');

    await page.goto('/supply/fleet');
    await expect(page.locator('.crumb')).toHaveText('التوزيع والأسطول');
    await expect(page.locator('.subnav a')).toHaveText(['رحلات التوزيع', 'المركبات والسائقون']);

    await page.goto('/order-reasons');
    await expect(page.locator('.subnav a.on')).toHaveText('الأسباب');
    await page.getByRole('tab', { name: /النقص والرفض/ }).click();
    await expect(page).toHaveURL(/\/reasons$/);
    await expect(page.locator('.subnav a.on')).toHaveText('الأسباب', { timeout: 10_000 });
    await expect(page.getByRole('tab', { name: /النقص والرفض/ })).toHaveAttribute('aria-selected', 'true');
  });
});
