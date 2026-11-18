import { expect, test } from '@playwright/test';
import { account, login } from './helpers';

test.describe('الموظفون', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/users');
    await expect(page.getByRole('heading', { name: 'الموظفون والصلاحيات' })).toBeVisible();
  });

  test('رمز سهل التخمين يُرفض برسالة، والرمز الجيد يحفظ الموظف ويظهر في القائمة', async ({ page }) => {
    const name = `كاشير ${account().tag}`;
    await page.getByRole('button', { name: '+ موظف' }).click();
    const dialog = page.getByRole('dialog', { name: 'موظف جديد' });
    await dialog.getByLabel('الاسم *').fill(name);
    await dialog.getByLabel('الدور *').selectOption({ label: 'كاشير' });
    await dialog.getByLabel(/رمز PIN/).fill('1234');
    await dialog.getByRole('button', { name: 'حفظ' }).click();
    await expect(dialog.locator('.error-box')).toContainText('سهل التخمين');

    await dialog.getByLabel(/رمز PIN/).fill('4826');
    await dialog.getByRole('button', { name: 'حفظ' }).click();
    await expect(dialog).toBeHidden();
    const row = page.getByRole('row').filter({ hasText: name });
    await expect(row).toBeVisible();
    await expect(row).toContainText('PIN كاشير');
  });

  test('بريد مستخدم لموظف آخر (ولو بحروف كبيرة): رسالة واضحة لا خطأ خادم', async ({ page }) => {
    await page.getByRole('button', { name: '+ موظف' }).click();
    const dialog = page.getByRole('dialog', { name: 'موظف جديد' });
    await dialog.getByLabel('الاسم *').fill('بريد مكرر');
    await dialog.getByLabel('الدور *').selectOption({ label: 'كاشير' });
    await dialog.getByLabel('البريد').fill(account().email.toUpperCase());
    await dialog.getByLabel('كلمة المرور').fill('Secret#123');
    await dialog.getByRole('button', { name: 'حفظ' }).click();
    await expect(dialog.locator('.error-box')).toContainText('البريد مستخدم');
  });
});
