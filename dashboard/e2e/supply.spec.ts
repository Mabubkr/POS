import { expect, test } from '@playwright/test';
import { expectOption, login, pick } from './helpers';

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
    // السبب من القائمة (تُعدَّل من «أسباب النقص والرفض»)
    await dialog.getByRole('combobox', { name: /^سبب النقص / }).first().selectOption({ label: 'تالف أو مكسور' });
    await dialog.getByRole('button', { name: 'تأكيد الاستلام' }).click();
    await expect(dialog.locator('.badge').filter({ hasText: 'مستلم' })).toBeVisible();
    // سبب النقص على السطر نفسه (تطابق كامل)، ويُنشأ إشعار دائن لفاتورة الامتياز بنفس السبب
    await expect(dialog.getByText('تالف أو مكسور', { exact: true })).toBeVisible();
    await expect(dialog.getByText('نقص في الاستلام: تالف أو مكسور')).toBeVisible();
  });

  test('طلب جديد بالكميات المقترحة، والإعدادات تعرض مستويات الفرع', async ({ page }) => {
    await page.goto('/supply/settings');
    await expect(page.getByRole('textbox', { name: /^الحد الأدنى / }).first()).toBeVisible();
    await page.getByRole('button', { name: 'مراحل الاعتماد' }).click();
    await expect(page.getByText('فروع الامتياز')).toBeVisible();

    await page.goto('/supply');
    await page.getByRole('button', { name: '+ طلب توريد' }).click();
    const dialog = page.getByRole('dialog', { name: 'طلب توريد' });
    await pick(dialog.getByLabel('الفرع'), 'فرع الملقا');
    // ننتظر اقتراح الفرع الجديد (الامتياز يغطي 30 يومًا) قبل الكتابة، حتى لا يمسح ما كتبناه
    await expect(dialog.getByText(/لتغطية 30 يوم/)).toBeVisible();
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

  test('المستودعات في تبويبها، ونموذجها بلا حقول البيع', async ({ page }) => {
    await page.goto('/branches');
    await page.getByRole('tab', { name: /المستودعات والمصانع/ }).click();
    const row = page.getByRole('row').filter({ hasText: 'مستودع جدة' });
    await expect(row).toContainText('مستودع');
    await row.getByRole('button', { name: 'تعديل' }).click();
    const dialog = page.getByRole('dialog', { name: /تعديل مستودع/ });
    await expect(dialog.getByLabel('نوع الموقع')).toHaveValue('WAREHOUSE');
    await expect(dialog.getByText('مزود أجهزة الشبكة')).toHaveCount(0);
    await expect(dialog.getByText('يوم العمل')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'إلغاء' }).click();

    // الفروع لا تعرض المستودع، ومصدر توريد الملقا يُختار من القائمة
    await page.getByRole('tab', { name: /^الفروع/ }).click();
    await expect(page.getByRole('row').filter({ hasText: 'مستودع جدة' })).toHaveCount(0);
    await page.getByRole('row').filter({ hasText: 'فرع الملقا' }).getByRole('button', { name: 'تعديل' }).click();
    await expectOption(page.getByRole('dialog').getByLabel('يورّد له'), 'مستودع جدة');
  });

  test('تقرير الصلاحية: يُفتح على المستودع أولًا ويعرض المؤشرات', async ({ page }) => {
    await page.goto('/supply/expiry');
    await expect(page.getByLabel('الموقع')).not.toContainText('اختر');
    await expect(page.locator('.kpi-label').filter({ hasText: 'منتهٍ في الرصيد' })).toBeVisible();
    await page.getByLabel('ينتهي خلال').selectOption('60');
    await expect(page.locator('.kpi-label').filter({ hasText: 'ينتهي خلال 60 يوم' })).toBeVisible();
  });

  test('الأسطول والرحلات: سيارة بوثائقها، سائق برخصة منتهية يُنبَّه عنه، والمخطِّط يعرض السيارة، ورابط سائق خاطئ يُرفض', async ({ page }) => {
    await page.goto('/supply/fleet');
    await expect(page.getByRole('row').filter({ hasText: 'سيارة التوزيع 1' })).toContainText('مبرّدة');
    await page.getByRole('button', { name: '+ سيارة' }).click();
    const v = page.getByRole('dialog', { name: 'سيارة جديدة' });
    await v.getByLabel('الاسم *').fill('ناقل خارجي');
    await v.getByLabel('النوع').selectOption({ label: 'شاحنة' });
    await v.getByLabel('الحمولة القصوى (كجم)').fill('3000');
    await v.getByLabel('انتهاء الاستمارة').fill('2030-01-31');
    await v.getByRole('button', { name: 'حفظ' }).click();
    const row = page.getByRole('row').filter({ hasText: 'ناقل خارجي' });
    await expect(row).toContainText('شاحنة');
    await expect(row).toContainText('3,000 كجم');

    await page.getByRole('tab', { name: 'السائقون' }).click();
    await page.getByRole('button', { name: '+ سائق' }).click();
    const d = page.getByRole('dialog', { name: 'سائق جديد' });
    await d.getByLabel('الاسم *').fill('سائق الاختبار');
    await d.getByLabel('انتهاء الرخصة').fill('2020-01-01');
    await d.getByRole('button', { name: 'حفظ' }).click();
    await expect(page.getByRole('row').filter({ hasText: 'سائق الاختبار' })).toContainText('منتهية');
    await expect(page.locator('p.error-box')).toContainText('تمنع الخروج');
    await page.getByRole('tab', { name: /^التنبيهات/ }).click();
    await expect(page.getByRole('row').filter({ hasText: 'سائق الاختبار' })).toContainText('رخصة القيادة');

    await page.goto('/supply/trips');
    await expect(page.getByText('لا رحلات في هذا اليوم')).toBeVisible();
    await page.getByRole('button', { name: '+ رحلة', exact: true }).click();
    const plan = page.getByRole('dialog', { name: 'رحلة جديدة' });
    await expectOption(plan.getByLabel('من (المستودع)'), 'فرع العليا');
    await expect(plan.getByLabel('السيارة').locator('option', { hasText: 'ناقل خارجي' })).toHaveCount(1);
    // السائق برخصة منتهية: تنبيه في المخطِّط قبل الحفظ
    await plan.getByRole('combobox', { name: /^السائق/ }).selectOption({ label: 'سائق الاختبار' });
    await expect(plan.getByRole('alert')).toContainText('رخصة السائق منتهية');
    await expect(plan.getByRole('button', { name: 'حفظ الرحلة' })).toBeDisabled();

    await page.goto('/driver?t=not-a-real-token-at-all-xx');
    await expect(page.getByText('رابط الرحلة غير صالح')).toBeVisible();
  });
});
