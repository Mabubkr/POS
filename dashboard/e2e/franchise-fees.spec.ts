import { expect, test, Page } from '@playwright/test';
import { login } from './helpers';

/**
 * «مستحقات الامتياز» على شركة الامتياز التجريبية: عرض الشهر السابق وفروعه والبحث، إصدار الكشف،
 * رقم SAP، إلغاء بسبب (سبب مسافات لا يلغي)، سجل الكشوف، والشهر الجاري تقديري بلا إصدار.
 */
test.describe.configure({ mode: 'serial' });

test.describe('مستحقات الامتياز', () => {
  const FR = 'مؤسسة الملقا للضيافة';
  const dialog = (page: Page) => page.getByRole('dialog');
  const row = (page: Page) => page.locator('tbody tr', { hasText: FR }).first();
  let promptText = '';

  test.beforeEach(async ({ page }) => {
    page.on('dialog', (d) => (d.type() === 'prompt' ? d.accept(promptText) : d.accept()));
    await login(page);
    await page.goto('/franchise-fees');
    await expect(row(page)).toBeVisible();
  });

  test('الشركة وفروعها والبحث بالفرع', async ({ page }) => {
    await expect(row(page)).toContainText('1'); // عدد الفروع
    await row(page).getByRole('button', { name: 'فروع الشركة' }).click();
    await expect(page.locator('tr.detail-row')).toContainText('فرع الملقا');
    await page.getByPlaceholder(/ابحث بشركة الامتياز/).fill('الملقا');
    await expect(row(page)).toBeVisible();
    await page.getByPlaceholder(/ابحث بشركة الامتياز/).fill('لا-يوجد-هذا-الاسم');
    await expect(page.getByText('لا نتائج')).toBeVisible();
  });

  test('إصدار الكشف ثم SAP ثم إلغاء (سبب مسافات لا يلغي) ثم يظهر في السجل', async ({ page }) => {
    await row(page).getByRole('button', { name: 'الكشف' }).click();
    await expect(dialog(page).getByRole('button', { name: 'إصدار الكشف' })).toBeVisible();
    await dialog(page).getByRole('button', { name: 'إصدار الكشف' }).click();
    await expect(dialog(page).getByText(/رقم الكشف\s*FS-/)).toBeVisible();
    await expect(row(page).locator('.badge')).toContainText('FS-');

    await dialog(page).getByPlaceholder('رقم فاتورة SAP').fill('SAP-E2E-1');
    await dialog(page).getByRole('button', { name: 'حفظ رقم SAP' }).click();
    await expect(row(page)).toContainText('SAP SAP-E2E-1');

    // مع رقم SAP الإلغاء مرفوض برسالة
    promptText = 'إلغاء لإعادة الإصدار';
    await dialog(page).getByRole('button', { name: 'إلغاء الكشف' }).click();
    await expect(dialog(page).locator('.error-box')).toContainText('SAP');
    await dialog(page).getByPlaceholder('رقم فاتورة SAP').fill('');
    await dialog(page).getByRole('button', { name: 'حفظ رقم SAP' }).click();
    await expect(row(page)).not.toContainText('SAP SAP-E2E-1');

    // سبب مسافات: لا طلب أصلًا والكشف يبقى
    promptText = '   ';
    await dialog(page).getByRole('button', { name: 'إلغاء الكشف' }).click();
    await expect(row(page).locator('.badge')).toContainText('FS-');

    promptText = 'خطأ في الأرقام E2E';
    await dialog(page).getByRole('button', { name: 'إلغاء الكشف' }).click();
    await expect(row(page).locator('.badge')).not.toContainText('FS-');
    await expect(dialog(page)).toContainText('ملغى: خطأ في الأرقام E2E');
  });

  test('الشهر الجاري تقديري: لا زر إصدار وتنبيه الفترة لم تنتهِ', async ({ page }) => {
    await page.locator('input[type=month]').fill(new Date().toISOString().slice(0, 7));
    await expect(row(page).locator('.badge')).toContainText('تقديري');
    await row(page).getByRole('button', { name: 'الكشف' }).click();
    await expect(dialog(page)).toContainText('الفترة لم تنتهِ بعد');
    await expect(dialog(page).getByRole('button', { name: 'إصدار الكشف' })).toHaveCount(0);
  });
});
