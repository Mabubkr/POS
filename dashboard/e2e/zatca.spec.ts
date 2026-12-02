import { expect, Page, test } from '@playwright/test';
import { account, db, login } from './helpers';

/** الوضع المختار في صف «طريقة الإرسال» (صف البيئة تحته له نفس الشكل) */
const chosenMode = (page: Page) => page.locator('.mode-row').first().locator('label.mode.on');

test.describe('الفوترة الإلكترونية', () => {
  test('اختيار الربط المباشر يُظهر الأجهزة، وشهادة تقارب الانتهاء تُنبَّه (م8)', async ({ page }) => {
    // جهاز كاشير مفعّل ومربوط تنتهي شهادته خلال 5 أيام (حالة لا تصنعها الواجهة)
    const prisma = db();
    let deviceName = '';
    try {
      const company = await prisma.company.findFirstOrThrow({ where: { name: account().company } });
      const device = await prisma.device.findFirstOrThrow({ where: { branch: { companyId: company.id }, type: 'CASHIER' }, orderBy: { name: 'asc' } });
      deviceName = device.name;
      await prisma.device.update({
        where: { id: device.id },
        data: {
          apiTokenHash: `e2e-${account().tag}-${device.id}`,
          zatcaStatus: 'ACTIVE', zatcaEnv: 'SANDBOX', zatcaKeyOnDevice: true, zatcaCsidExpires: new Date(Date.now() + 5 * 86400_000),
        },
      });
    } finally {
      await prisma.$disconnect();
    }

    await login(page);
    await page.goto('/zatca');
    // الصفحة تفتح على المستندات؛ الإعداد والأجهزة في تبويبين
    await expect(page.getByRole('tab', { name: 'المستندات' })).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('tab', { name: 'طريقة الإرسال ووحدة التوريد' }).click();
    await expect(page.getByRole('heading', { name: 'طريقة الإرسال' })).toBeVisible();
    await page.locator('label.mode').filter({ hasText: 'ربط مباشر' }).click();
    await expect(chosenMode(page)).toContainText('ربط مباشر');
    await page.getByRole('tab', { name: /^ربط أجهزة الكاشير/ }).click();

    const devices = page.locator('.card').filter({ has: page.getByRole('heading', { name: 'ربط أجهزة الكاشير بمنصة فاتورة' }) });
    const row = devices.getByRole('row').filter({ hasText: deviceName });
    await expect(row).toBeVisible();
    await expect(row).toContainText('باقي 5 أيام');
    const warn = devices.locator('.warn-box').filter({ hasText: 'شهادات أجهزة تحتاج تجديدًا' });
    await expect(warn).toContainText(deviceName);
    await expect(warn).toContainText('من جهاز الكاشير نفسه');
  });

  test('الوضع يُحفظ: الرجوع إلى «متوقف» يبقى بعد إعادة التحميل', async ({ page }) => {
    await login(page);
    await page.goto('/zatca');
    await page.getByRole('tab', { name: 'طريقة الإرسال ووحدة التوريد' }).click();
    await page.locator('label.mode').filter({ hasText: 'متوقف' }).click();
    await expect(chosenMode(page)).toContainText('متوقف');
    // التبويب محفوظ في الرابط فيبقى بعد التحديث
    await page.reload();
    await expect(chosenMode(page)).toContainText('متوقف');
    await page.getByRole('tab', { name: /^ربط أجهزة الكاشير/ }).click();
    await expect(page.getByRole('heading', { name: 'ربط أجهزة الكاشير بمنصة فاتورة' })).toBeHidden();
    await expect(page.getByText('ربط الأجهزة مطلوب فقط في «الربط المباشر»')).toBeVisible();
  });
});
