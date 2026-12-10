import { expect, test, Page } from '@playwright/test';
import { login } from './helpers';

/**
 * صفحة «طرق الدفع»: الجدول، الإضافة السريعة، التحقق قبل الإرسال، تعديل طريقة (الكود ثابت)،
 * إيقافها، ورفض كود مكرر برسالة الخادم دون إنشاء صف ثانٍ.
 * الأكواد ثابتة لكن المنشأة التجريبية جديدة في كل تشغيل فلا تتعارض بين التشغيلات.
 */
test.describe.configure({ mode: 'serial' });

test.describe('طرق الدفع', () => {
  const modal = (page: Page) => page.locator('.modal, [role="dialog"]').last();
  const field = (page: Page, label: string) => page.locator('label', { hasText: label }).locator('input, select').first();
  const row = (page: Page, code: string) => page.locator('tbody tr', { has: page.locator('td.mono', { hasText: new RegExp(`^${code}$`) }) });
  const save = (page: Page) => page.getByRole('button', { name: 'حفظ', exact: true }).click();

  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/payment-methods');
    await expect(page.getByRole('button', { name: '+ طريقة دفع' })).toBeVisible();
  });

  test('T1: الجدول يعرض الطرق الأساسية بأعمدتها ويعرض اقتراحات الإضافة السريعة', async ({ page }) => {
    for (const h of ['الكود', 'الطريقة', 'التصنيف', 'حساب SAP', 'رقم العملية', 'الحالة']) {
      await expect(page.getByRole('columnheader', { name: h })).toBeVisible();
    }
    await expect(row(page, 'CASH')).toBeVisible();
    await expect(row(page, 'CASH')).toContainText('نقد');
    await expect(row(page, 'CASH')).toContainText('مفعّلة');
    await expect(page.getByRole('button', { name: 'أمريكان إكسبريس' })).toBeVisible();
  });

  test('T2: الإضافة السريعة تملأ الكود والاسم والتصنيف، وبعد الحفظ يختفي الاقتراح', async ({ page }) => {
    await page.getByRole('button', { name: 'أمريكان إكسبريس' }).click();
    await expect(field(page, 'الكود')).toHaveValue('AMEX');
    await expect(field(page, 'الاسم في الكاشير')).toHaveValue('أمريكان إكسبريس');
    await expect(field(page, 'التصنيف')).toHaveValue('CARD');
    await save(page);
    await expect(row(page, 'AMEX')).toBeVisible();
    await expect(row(page, 'AMEX')).toContainText('بطاقة');
    await expect(page.getByRole('button', { name: 'أمريكان إكسبريس' })).toHaveCount(0);
  });

  test('T3: التحقق قبل الإرسال: كود غير صالح، اسم فارغ أو مسافات، ولا يُنشأ شيء', async ({ page }) => {
    await page.getByRole('button', { name: '+ طريقة دفع' }).click();
    await field(page, 'الكود').fill('مدى');
    await field(page, 'الاسم في الكاشير').fill('طريقة');
    await save(page);
    await expect(page.getByText('الكود حروف إنجليزية وأرقام')).toBeVisible();
    await field(page, 'الكود').fill('mada1');
    await expect(field(page, 'الكود')).toHaveValue('MADA1');
    await field(page, 'الاسم في الكاشير').fill('   ');
    await save(page);
    await expect(page.getByText('الاسم مطلوب')).toBeVisible();
    await page.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(row(page, 'MADA1')).toHaveCount(0);
  });

  test('T4: التعديل: الكود للقراءة فقط، وحساب SAP ورقم العملية يظهران في الجدول', async ({ page }) => {
    await row(page, 'AMEX').getByRole('button', { name: 'تعديل' }).click();
    await expect(field(page, 'الكود')).toHaveJSProperty('readOnly', true);
    await field(page, 'الاسم في الكاشير').fill('أمريكان');
    await field(page, 'حساب الأستاذ').fill('110299');
    await page.getByLabel('يطلب رقم العملية', { exact: false }).check();
    await save(page);
    const r = row(page, 'AMEX');
    await expect(r).toContainText('أمريكان');
    await expect(r).toContainText('110299');
    await expect(r).toContainText('مطلوب');
    await page.reload();
    await expect(row(page, 'AMEX')).toContainText('110299');
  });

  test('T5: كود مكرر يرفضه الخادم برسالة ولا يظهر صف ثانٍ', async ({ page }) => {
    await page.getByRole('button', { name: '+ طريقة دفع' }).click();
    await field(page, 'الكود').fill('amex');
    await field(page, 'الاسم في الكاشير').fill('مكرر');
    await save(page);
    await expect(page.getByRole('button', { name: 'حفظ', exact: true })).toBeVisible(); // المربع ما زال مفتوحًا
    await expect(page.locator('.error, .err, [role="alert"]').first()).toBeVisible();
    await page.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(row(page, 'AMEX')).toHaveCount(1);
  });

  test('T6: إيقاف طريقة: تظهر «موقوفة» ويُستعاد التفعيل', async ({ page }) => {
    await row(page, 'AMEX').getByRole('button', { name: 'تعديل' }).click();
    await page.getByLabel('مفعّلة في الكاشير').uncheck();
    await save(page);
    await expect(row(page, 'AMEX')).toContainText('موقوفة');
    await row(page, 'AMEX').getByRole('button', { name: 'تعديل' }).click();
    await page.getByLabel('مفعّلة في الكاشير').check();
    await save(page);
    await expect(row(page, 'AMEX')).toContainText('مفعّلة');
  });
});
