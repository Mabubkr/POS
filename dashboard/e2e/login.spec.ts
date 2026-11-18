import { expect, test } from '@playwright/test';
import { account, login } from './helpers';

test.describe('الدخول', () => {
  test('كلمة مرور خاطئة: رسالة واضحة ويبقى في صفحة الدخول', async ({ page }) => {
    const a = account();
    await page.goto('/login');
    await page.getByLabel('البريد').fill(a.email);
    await page.getByLabel('كلمة المرور').fill('wrong-password-1');
    await page.getByRole('button', { name: 'دخول', exact: true }).click();
    await expect(page.locator('.error-box')).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });

  test('دخول صحيح يفتح اللوحة باسم الشركة، والخروج يعيد لصفحة الدخول', async ({ page }) => {
    await login(page);
    await expect(page).not.toHaveURL(/\/login/);
    await expect(page.getByText(account().company).first()).toBeVisible();
    await page.getByRole('button', { name: 'تسجيل الخروج' }).click();
    await expect(page).toHaveURL(/\/login/);
    // الصفحات المحمية تعيد للدخول بعد الخروج
    await page.goto('/users');
    await expect(page).toHaveURL(/\/login/);
  });
});
