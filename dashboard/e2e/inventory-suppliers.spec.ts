import { expect, test, Page } from '@playwright/test';
import { login } from './helpers';

/**
 * صفحة «الموردون» (المخزون): إضافة مورد، رفض الاسم الفارغ، التعديل والإيقاف، ربط الأصناف بأكواد المورد،
 * السداد وظهوره في كشف الحساب والإجمالي. المنشأة تجريبية جديدة لكل تشغيل فالأسماء لا تتعارض.
 */
test.describe.configure({ mode: 'serial' });

test.describe('الموردون', () => {
  const NAME = 'مورد اختبار E2E';
  const dialog = (page: Page) => page.getByRole('dialog');
  const field = (page: Page, label: string) => dialog(page).locator('label', { hasText: label }).locator('input, select').first();
  const row = (page: Page, name = NAME) => page.locator('tbody tr', { hasText: name });

  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/inventory/suppliers');
    await expect(page.getByRole('button', { name: '+ مورد' })).toBeVisible();
  });

  test('S1: إضافة مورد: يظهر في الجدول ببياناته ومدة سداده', async ({ page }) => {
    await page.getByRole('button', { name: '+ مورد' }).click();
    await field(page, 'الاسم').fill(NAME);
    await field(page, 'الرقم الضريبي').fill('300111222333003');
    await field(page, 'الجوال').fill('0551234567');
    await field(page, 'مدة السداد').fill('30');
    await dialog(page).getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(row(page)).toBeVisible();
    await expect(row(page)).toContainText('300111222333003');
    await expect(row(page)).toContainText('0551234567');
    await expect(row(page)).toContainText('30');
    await expect(row(page)).not.toContainText('نقدًا');
  });

  test('S2: الاسم الفارغ يُرفض برسالة والمربع يبقى مفتوحًا ولا يُنشأ صف', async ({ page }) => {
    // الجدول يُحمَّل بعد ظهور الزر، وبيانات الديمو فيها موردون: نعدّ بعد ظهور الصفوف (S1 أضاف واحدًا على الأقل)
    await expect(row(page)).toBeVisible();
    const before = await page.locator('tbody tr').count();
    await page.getByRole('button', { name: '+ مورد' }).click();
    await field(page, 'الجوال').fill('0500000001');
    await dialog(page).getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(dialog(page).locator('.error-box')).toBeVisible();
    await dialog(page).getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(page.locator('tbody tr')).toHaveCount(before);
  });

  test('S3: التعديل يحفظ الجوال، والإيقاف يُخفّت الصف', async ({ page }) => {
    await row(page).getByRole('button', { name: 'تعديل' }).click();
    await expect(field(page, 'الاسم')).toHaveValue(NAME);
    await field(page, 'الجوال').fill('0559999999');
    await dialog(page).getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(row(page)).toContainText('0559999999');
    await row(page).getByRole('button', { name: 'تعديل' }).click();
    await dialog(page).getByLabel('نشط').uncheck();
    await dialog(page).getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(row(page)).toHaveClass(/dim/);
    await row(page).getByRole('button', { name: 'تعديل' }).click();
    await dialog(page).getByLabel('نشط').check();
    await dialog(page).getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(row(page)).not.toHaveClass(/dim/);
  });

  test('S4: ربط الأصناف بكود المورد يُحفظ ويُسترجع', async ({ page }) => {
    await row(page).getByRole('button', { name: 'الأصناف' }).click();
    const d = page.getByRole('dialog');
    await expect(d).toContainText('أصناف المورد');
    await expect(d).toContainText('0 صنف');
    const first = d.locator('tbody tr').first();
    await first.getByRole('checkbox').check();
    await first.locator('input[dir="ltr"]').fill('SKU-E2E-1');
    await expect(d).toContainText('1 صنف');
    await d.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await row(page).getByRole('button', { name: 'الأصناف' }).click();
    const again = page.getByRole('dialog');
    await expect(again).toContainText('1 صنف');
    await expect(again.locator('input[dir="ltr"]').first()).toHaveValue('SKU-E2E-1');
    await again.getByRole('button', { name: 'إلغاء', exact: true }).click();
  });

  test('S5: السداد: الزر معطّل حتى يُدخل مبلغ، ثم يظهر في كشف الحساب', async ({ page }) => {
    await row(page).getByRole('button', { name: 'سداد' }).click();
    const d = page.getByRole('dialog');
    const submit = d.getByRole('button', { name: 'تسجيل السداد' });
    await expect(submit).toBeDisabled();
    await d.locator('label', { hasText: 'المبلغ' }).locator('input').fill('0');
    await expect(submit).toBeDisabled();
    await d.locator('label', { hasText: 'المبلغ' }).locator('input').fill('150');
    await d.locator('label', { hasText: 'المرجع' }).locator('input').fill('TRX-E2E');
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await row(page).getByRole('button', { name: 'كشف حساب' }).click();
    const st = page.getByRole('dialog');
    await expect(st).toContainText('كشف حساب');
    await expect(st.locator('tbody tr', { hasText: 'سداد' })).toContainText('TRX-E2E');
    await expect(st.locator('tbody tr', { hasText: 'سداد' })).toContainText(/150\.00/);
  });
});
