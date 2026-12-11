import { expect, test, Page } from '@playwright/test';
import { login } from './helpers';

/**
 * «العروض»: إنشاء عرض بالنموذج (فئة + معاينة)، رسائل التحقق لكل نوع، الحالات (ساري/مجدول/منتهي/موقوف)
 * والتصفية، شارات الأيام والساعات، التعديل والنسخ والحذف.
 */
test.describe.configure({ mode: 'serial' });

test.describe('العروض', () => {
  const tag = Date.now().toString(36);
  const NAME = `عرض E2E ${tag}`;
  const RENAMED = `عرض E2E معدّل ${tag}`;
  const FUTURE = `عرض E2E مجدول ${tag}`;
  const PAST = `عرض E2E منتهٍ ${tag}`;
  const TIMED = `عرض E2E ساعات ${tag}`;
  let category = '';

  const card = (page: Page, name: string) => page.locator('.pr-card', { hasText: name });
  const dlg = (page: Page) => page.getByRole('dialog');
  const ymd = (days: number) => {
    const d = new Date(Date.now() + days * 86400_000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  async function openForm(page: Page) {
    await page.getByRole('button', { name: '+ عرض جديد' }).click();
    await expect(dlg(page).getByRole('heading', { name: 'عرض جديد' })).toBeVisible();
  }
  async function save(page: Page) {
    await dlg(page).getByRole('button', { name: 'حفظ العرض' }).click();
  }

  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/promotions');
    await expect(page.getByRole('button', { name: '+ عرض جديد' })).toBeEnabled();
  });

  test('رسائل التحقق في النموذج قبل الحفظ', async ({ page }) => {
    await openForm(page);
    const d = dlg(page);
    await save(page);
    await expect(d).toContainText('اكتب اسم العرض');
    await d.getByLabel(/الاسم بالعربية/).fill(NAME);
    await d.getByLabel('نسبة الخصم (%)').fill('150');
    await save(page);
    await expect(d).toContainText('النسبة بين 1 و100');
    await d.getByRole('button', { name: /سعر ثابت/ }).click();
    await save(page);
    await expect(d).toContainText('السعر الثابت يحتاج صنفًا أو فئة محددة');
    await d.getByRole('button', { name: /اشترِ واحصل/ }).click();
    await d.getByLabel('اشترِ (عدد)').fill('0');
    await save(page);
    await expect(d).toContainText('حدّد كمية الشراء وكمية الهدية');
    await d.getByLabel('اشترِ (عدد)').fill('2');
    await d.getByLabel('خصم الهدية (%)').fill('0');
    await save(page);
    await expect(d).toContainText('نسبة الخصم على الهدية بين 1 و100');
    await d.getByRole('button', { name: /نسبة خصم/ }).click();
    await d.getByLabel('نسبة الخصم (%)').fill('10');
    await d.getByLabel('ينتهي في (اختياري)').fill(ymd(1));
    await d.getByLabel('يبدأ في (اختياري)').fill(ymd(5));
    await save(page);
    await expect(d).toContainText('تاريخ النهاية قبل البداية');
    await d.getByLabel('يبدأ في (اختياري)').fill('');
    await d.getByRole('button', { name: 'فترة محددة' }).click();
    await d.getByLabel('إلى').fill('14:00');
    await d.getByLabel('من', { exact: true }).fill('14:00');
    await save(page);
    await expect(d).toContainText('حدّد بداية الفترة ونهايتها');
    await d.getByRole('button', { name: 'إلغاء' }).click();
    await expect(dlg(page)).toHaveCount(0);
    await expect(card(page, NAME)).toHaveCount(0);
  });

  test('إنشاء عرض نسبة على فئة: معاينة ثم بطاقة سارية', async ({ page }) => {
    await openForm(page);
    const d = dlg(page);
    await d.getByLabel(/الاسم بالعربية/).fill(NAME);
    await d.getByLabel('نسبة الخصم (%)').fill('25');
    const cats = d.getByPlaceholder('ابحث عن فئة…');
    await cats.focus();
    const first = d.locator('.pf-list button').first();
    category = ((await first.locator('span').first().textContent()) ?? '').trim();
    expect(category).not.toBe('');
    await first.click();
    // المعاينة تعرض اسم العرض وخصمه والأصناف المطابقة بسعرها قبل وبعد
    const preview = d.locator('.pf-preview');
    await expect(preview).toContainText(NAME);
    await expect(preview).toContainText('خصم 25%');
    await expect(preview).toContainText(`فئة ${category}`);
    await expect(preview.locator('.pf-ex tr').first()).toBeVisible();
    await save(page);
    await expect(dlg(page)).toHaveCount(0);
    const c = card(page, NAME);
    await expect(c).toContainText('خصم 25%');
    await expect(c).toContainText(`فئة ${category}`);
    await expect(c).toContainText('ساري الآن');
    await expect(c).toContainText('لا استخدام في آخر 30 يومًا');
  });

  test('إيقاف العرض ينقله لتبويب «موقوف» وتفعيله يعيده', async ({ page }) => {
    const c = card(page, NAME);
    // الخانة مضبوطة من الخادم: تتغيّر بعد اكتمال الحفظ، فلا نستخدم uncheck() الذي يتحقق فورًا
    await c.getByRole('checkbox').click();
    await expect(c.getByRole('checkbox')).not.toBeChecked();
    await expect(c).toContainText('موقوف');
    await expect(c.getByText('موقوف').first()).toBeVisible();
    await page.locator('.seg').getByRole('button', { name: /^موقوف/ }).click();
    await expect(card(page, NAME)).toHaveCount(1);
    await page.locator('.seg').getByRole('button', { name: /^ساري/ }).click();
    await expect(card(page, NAME)).toHaveCount(0);
    await page.locator('.seg').getByRole('button', { name: /^الكل/ }).click();
    await card(page, NAME).getByRole('checkbox').click();
    await expect(card(page, NAME).getByRole('checkbox')).toBeChecked();
    await expect(card(page, NAME)).toContainText('ساري الآن');
  });

  test('مجدول ومنتهٍ وشارات الأيام والساعات', async ({ page }) => {
    await openForm(page);
    let d = dlg(page);
    await d.getByLabel(/الاسم بالعربية/).fill(FUTURE);
    await d.getByLabel('يبدأ في (اختياري)').fill(ymd(10));
    await d.getByLabel('ينتهي في (اختياري)').fill(ymd(20));
    await save(page);
    await expect(card(page, FUTURE)).toContainText('مجدول');

    await openForm(page);
    d = dlg(page);
    await d.getByLabel(/الاسم بالعربية/).fill(PAST);
    await d.getByLabel('يبدأ في (اختياري)').fill(ymd(-20));
    await d.getByLabel('ينتهي في (اختياري)').fill(ymd(-10));
    await save(page);
    await expect(card(page, PAST)).toContainText('منتهي');

    await openForm(page);
    d = dlg(page);
    await d.getByLabel(/الاسم بالعربية/).fill(TIMED);
    await d.getByRole('button', { name: 'الجمعة', exact: true }).click();
    await d.getByRole('button', { name: 'السبت', exact: true }).click();
    await d.getByRole('button', { name: 'فترة محددة' }).click();
    await d.getByLabel('من', { exact: true }).fill('14:00');
    await d.getByLabel('إلى').fill('17:00');
    await d.getByRole('button', { name: 'سفري', exact: true }).click();
    await d.getByLabel(/أقصى عدد وحدات/).fill('2');
    await save(page);
    const c = card(page, TIMED);
    await expect(c).toContainText('الجمعة، السبت');
    await expect(c).toContainText('2 م – 5 م');
    await expect(c).toContainText('سفري');
    await expect(c).toContainText('حتى 2 وحدات في الطلب');

    // التصفية بالحالة
    await page.locator('.seg').getByRole('button', { name: /^مجدول/ }).click();
    await expect(card(page, FUTURE)).toHaveCount(1);
    await expect(card(page, PAST)).toHaveCount(0);
    await page.locator('.seg').getByRole('button', { name: /^منتهي/ }).click();
    await expect(card(page, PAST)).toHaveCount(1);
    await expect(card(page, FUTURE)).toHaveCount(0);
  });

  test('تعديل العرض ونسخه ثم حذف النسخة بتأكيد', async ({ page }) => {
    await card(page, NAME).getByRole('button', { name: 'تعديل' }).click();
    const d = dlg(page);
    await expect(d.getByRole('heading', { name: 'تعديل العرض' })).toBeVisible();
    await expect(d.getByLabel('نسبة الخصم (%)')).toHaveValue('25');
    await expect(d.locator('.chip', { hasText: category })).toBeVisible();
    await d.getByLabel(/الاسم بالعربية/).fill(RENAMED);
    await d.getByLabel('نسبة الخصم (%)').fill('30');
    await save(page);
    await expect(card(page, NAME)).toHaveCount(0);
    await expect(card(page, RENAMED)).toContainText('خصم 30%');

    await card(page, RENAMED).getByRole('button', { name: 'نسخ' }).click();
    await expect(card(page, RENAMED)).toHaveCount(2);

    // حذف أول بطاقة بعد تأكيد؛ الإلغاء لا يحذف
    await card(page, RENAMED).first().getByRole('button', { name: 'حذف' }).click();
    await expect(dlg(page)).toContainText('سيتوقف تطبيق');
    await dlg(page).getByRole('button', { name: 'إلغاء' }).click();
    await expect(card(page, RENAMED)).toHaveCount(2);
    await card(page, RENAMED).first().getByRole('button', { name: 'حذف' }).click();
    await dlg(page).getByRole('button', { name: 'حذف نهائيًا' }).click();
    await expect(card(page, RENAMED)).toHaveCount(1);
    await page.reload();
    await expect(card(page, RENAMED)).toHaveCount(1);
  });
});
