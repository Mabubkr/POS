import { expect, test } from '@playwright/test';
import { login } from './helpers';

/** التوريد للفروع: طلب الملقا (فرع امتياز في بيانات الشركة النموذجية) يمر بمراحله حتى الاستلام */
test.describe('التوريد للفروع', () => {
  test.beforeEach(async ({ page }) => {
    page.on('dialog', (d) => d.accept());
    await login(page);
  });

  test('طلب امتياز: مراجعة وتسعير، اعتماد، صرف بفاتورة، ثم استلام بنقص وسببه', async ({ page }) => {
    await page.goto('/supply');
    await expect(page.getByRole('heading', { name: 'طلبات التوريد' })).toBeVisible();
    await page.getByRole('button', { name: /^المراجعة/ }).click();
    const row = page.getByRole('row').filter({ hasText: 'فرع الملقا' }).first();
    await expect(row).toContainText('بانتظار المراجعة');
    await row.click();

    const dialog = page.getByRole('dialog', { name: /طلب توريد SR-/ });
    await expect(dialog.getByText('فرع امتياز: بيع بفاتورة')).toBeVisible();
    await dialog.getByRole('button', { name: 'اعتماد الكميات والتسعير' }).click();
    await expect(dialog.locator('.badge').filter({ hasText: 'بانتظار الاعتماد' })).toBeVisible();
    await dialog.getByRole('button', { name: 'اعتماد أمر البيع' }).click();
    await expect(dialog.locator('.badge').filter({ hasText: 'بانتظار الصرف' })).toBeVisible();

    // الامتياز يستلم من المستودع بسيارته: اسم السائق إلزامي
    await dialog.getByLabel('مستلم الفرع (السائق)').fill('سائق الملقا');
    await dialog.getByRole('button', { name: 'صرف وإصدار الفاتورة' }).click();
    await expect(dialog.locator('.badge').filter({ hasText: 'بانتظار الاستلام' })).toBeVisible();
    await expect(dialog.getByText(/فاتورة التوريد/)).toContainText('SI-');
    await expect(dialog.getByText('سُلّم لـ سائق الملقا')).toBeVisible();

    // استلام أقل من المصروف في أول صنف
    const first = dialog.getByRole('textbox', { name: /^المستلم / }).first();
    const issued = Number(await first.inputValue());
    await first.fill(String(Math.max(0, issued - 1)));
    await dialog.getByRole('button', { name: 'تأكيد الاستلام' }).click();
    await expect(dialog.locator('.error-box')).toContainText('سبب النقص');
    await dialog.getByRole('textbox', { name: /^سبب النقص / }).first().fill('عبوة تالفة');
    await dialog.getByRole('button', { name: 'تأكيد الاستلام' }).click();
    await expect(dialog.locator('.badge').filter({ hasText: 'مستلم' })).toBeVisible();
    await expect(dialog.getByText('عبوة تالفة')).toBeVisible();
  });

  test('طلب جديد بالكميات المقترحة، والإعدادات تعرض مستويات الفرع', async ({ page }) => {
    await page.goto('/supply/settings');
    await expect(page.getByRole('textbox', { name: /^الحد الأدنى / }).first()).toBeVisible();
    await page.getByRole('button', { name: 'مراحل الاعتماد' }).click();
    await expect(page.getByText('فروع الامتياز')).toBeVisible();

    await page.goto('/supply');
    await page.getByRole('button', { name: '+ طلب توريد' }).click();
    const dialog = page.getByRole('dialog', { name: 'طلب توريد' });
    await dialog.getByLabel('إظهار كل الأصناف').check();
    await dialog.getByRole('textbox', { name: /^كمية / }).first().fill('5');
    await dialog.getByRole('button', { name: 'إرسال الطلب' }).click();
    const view = page.getByRole('dialog', { name: /طلب توريد SR-/ });
    await expect(view.locator('.badge').filter({ hasText: 'بانتظار المراجعة' })).toBeVisible();
  });

  test('أمر شراء للفروع: صنف وكمية لفرع، ثم الإرسال', async ({ page }) => {
    await page.goto('/supply/purchase-orders');
    await page.getByRole('button', { name: '+ أمر شراء' }).click();
    const dialog = page.getByRole('dialog', { name: 'أمر شراء للفروع' });
    await dialog.getByLabel('إضافة صنف').selectOption({ index: 1 });
    await dialog.getByRole('textbox', { name: /فرع الملقا$/ }).first().fill('120');
    await dialog.getByRole('button', { name: 'إرسال', exact: true }).click();
    const view = page.getByRole('dialog', { name: /أمر شراء PO-/ });
    await expect(view.locator('.badge').filter({ hasText: 'بانتظار الاستلام' })).toBeVisible();
    await expect(view.getByText('لم يُستلم')).toBeVisible();
  });
});
