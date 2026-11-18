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
    await dialog.getByLabel('الدور *').selectOption({ label: 'مدير النظام' });
    await dialog.getByLabel('البريد الإلكتروني').fill(account().email.toUpperCase());
    await dialog.getByLabel('أكتبها بنفسي').check();
    await dialog.getByLabel(/^كلمة المرور \(8/).fill('Secret#123');
    await dialog.getByLabel(/^رمز PIN/).fill('48261');
    await dialog.getByRole('button', { name: 'حفظ' }).click();
    await expect(dialog.locator('.error-box')).toContainText('البريد مستخدم');
  });

  test('دور من قالب «مدير مشتريات»: بلا PIN، وكلمة مرور مؤقتة تُعرض مرة ويُجبر الموظف على تغييرها', async ({ page, browser }) => {
    const tag = account().tag;
    const roleName = `مشتريات ${tag}`;
    await page.getByRole('button', { name: '+ دور' }).click();
    const roleDialog = page.getByRole('dialog', { name: 'دور جديد' });
    // الدور الجديد يبدأ بلا صلاحيات (لا صلاحيات ورديات مسبقة)
    await expect(roleDialog.getByText('لا صلاحيات بعد')).toBeVisible();
    await roleDialog.getByRole('button', { name: 'مدير مشتريات' }).click();
    await roleDialog.getByLabel('اسم الدور *').fill(roleName);
    await expect(roleDialog.getByText(/يدخل لوحة التحكم فقط/)).toBeVisible();
    await roleDialog.getByRole('button', { name: 'حفظ' }).click();
    await expect(roleDialog).toBeHidden();

    const email = `buyer.${tag}@test.local`;
    await page.getByRole('button', { name: '+ موظف' }).click();
    const dialog = page.getByRole('dialog', { name: 'موظف جديد' });
    await dialog.getByLabel('الاسم *').fill(`مشتريات ${tag}`);
    await dialog.getByLabel('الدور *').selectOption({ label: roleName });
    await expect(dialog.getByLabel(/رمز PIN/)).toHaveCount(0);
    await dialog.getByLabel('البريد الإلكتروني').fill(email);
    await expect(dialog.getByLabel(/كلمة مرور مؤقتة يولّدها النظام/)).toBeChecked();
    await dialog.getByRole('button', { name: 'حفظ' }).click();

    const issued = page.getByRole('dialog', { name: 'كلمة المرور المؤقتة' });
    await expect(issued).toBeVisible();
    const temp = await issued.getByLabel('كلمة المرور المؤقتة').inputValue();
    expect(temp).toMatch(/^[A-Za-z2-9]{10}$/);
    await issued.getByRole('button', { name: 'تم' }).click();
    await expect(page.getByRole('row').filter({ hasText: email })).toContainText('مؤقتة');

    // الموظف يدخل في متصفح آخر: يُوجَّه لـ«حسابي» ولا يفتح غيرها حتى يغيّرها
    const ctx = await browser.newContext();
    const p2 = await ctx.newPage();
    await login(p2, { ...account(), email, password: temp });
    await expect(p2).toHaveURL(/\/account/);
    await expect(p2.getByText('كلمة مرورك مؤقتة.')).toBeVisible();
    await p2.goto('/inventory');
    await expect(p2).toHaveURL(/\/account/);
    await p2.getByLabel('كلمة المرور الحالية').fill(temp);
    await p2.getByLabel('كلمة المرور الجديدة', { exact: true }).fill('Buyer#Pass2026');
    await p2.getByLabel('تأكيد كلمة المرور الجديدة').fill('Buyer#Pass2026');
    await p2.getByRole('button', { name: 'تغيير كلمة المرور' }).click();
    await expect(p2.getByText('كلمة مرورك مؤقتة.')).toBeHidden();
    await p2.goto('/inventory');
    await expect(p2).toHaveURL(/\/inventory/);
    await ctx.close();
  });
});
