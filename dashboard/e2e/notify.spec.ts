import { expect, test } from '@playwright/test';
import { login } from './helpers';

test.describe('الإشعارات واستعادة كلمة المرور', () => {
  test('من صفحة الدخول: نسيت كلمة المرور ← رسالة لا تكشف البريد، ورابط ناقص يُوجَّه لطلب جديد', async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('link', { name: 'نسيت كلمة المرور؟' }).click();
    await expect(page.getByRole('heading', { name: 'نسيت كلمة المرور' })).toBeVisible();
    await page.getByLabel('البريد الإلكتروني').fill('nobody.e2e@example.com');
    await page.getByRole('button', { name: 'أرسل الرابط' }).click();
    await expect(page.locator('.ok-box')).toBeVisible();

    await page.goto('/reset-password');
    await expect(page.getByText('الرابط غير مكتمل')).toBeVisible();
    await page.goto('/reset-password?t=invalid-token-0123456789abcdef');
    await page.getByLabel(/كلمة المرور الجديدة/).fill('NewPass#2026');
    await page.getByLabel('تأكيدها').fill('NewPass#2026');
    await page.getByRole('button', { name: 'حفظ' }).click();
    await expect(page.locator('p.error-box, .error-box')).toBeVisible();
    await expect(page.getByRole('link', { name: 'طلب رابط جديد' })).toBeVisible();
  });

  test('بيانات المنشأة: قسم الإشعارات يعرض حالة المزوّد ويحفظ الخيارات', async ({ page }) => {
    await login(page);
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: 'الإشعارات' })).toBeVisible();
    await expect(page.getByText('غير مضبوط').first()).toBeVisible();
    const sms = page.getByLabel(/رابط الرحلة برسالة/);
    await expect(sms).not.toBeChecked();
    await sms.check();
    await page.reload();
    await expect(page.getByLabel(/رابط الرحلة برسالة/)).toBeChecked();
    await page.getByLabel('المستلم').fill('ops@example.com');
    await page.getByRole('button', { name: 'إرسال تجربة' }).click();
    await expect(page.locator('.ok-box')).toContainText('لم يُضبط مزوّد');
  });
});
