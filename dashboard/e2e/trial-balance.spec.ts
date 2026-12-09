import { expect, test } from '@playwright/test';
import { login } from './helpers';

/**
 * ميزان المراجعة (specs/trial-balance.md: E1، E2 — SCRUM-6):
 * عند تصفية فرع واحد يتوازن الميزان بصف «مخزون بالطريق» (SCRUM-6) فتظهر «متوازن» لا «غير متوازن»،
 * وعلى «كل الفروع» يتساوى المدين والدائن وتظهر «متوازن».
 * المبالغ تختلف بين تشغيل وآخر (منشأة تجريبية جديدة)، فلا تُثبَّت في الاختبار.
 */
test.describe('ميزان المراجعة', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
    // افتح التقارير والقيود
    await page.goto('/inventory/reports');
    // افتح تبويب ميزان المراجعة
    await page.getByRole('button', { name: 'ميزان المراجعة' }).click();
  });

  test('E1: فرع واحد يتوازن بصف «مخزون بالطريق» لا «غير متوازن»', async ({ page }) => {
    // التصفية الافتراضية: أول فرع
    await expect(page.getByRole('button', { name: 'الفرع' })).not.toContainText('كل الفروع');
    const total = page.getByRole('row').filter({ hasText: 'الإجمالي' });
    await expect(total.getByRole('cell', { name: 'متوازن', exact: true })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: 'مخزون بالطريق' })).toBeVisible();
    await expect(page.getByText('غير متوازن', { exact: true })).toHaveCount(0);
    await expect(page.getByText(/فرق تحويلات بين الفروع/)).toHaveCount(0);
  });

  test('E2: كل الفروع: المدين يساوي الدائن و«متوازن»', async ({ page }) => {
    // افتح قائمة الفروع واختر كل الفروع
    await page.getByRole('button', { name: 'الفرع' }).click();
    await page.getByRole('option', { name: 'كل الفروع' }).click();
    const total = page.getByRole('row').filter({ hasText: 'الإجمالي' });
    await expect(total.getByRole('cell', { name: 'متوازن', exact: true })).toBeVisible();
    const cells = total.getByRole('cell');
    const debit = await cells.nth(1).innerText();
    const credit = await cells.nth(2).innerText();
    expect(debit).toMatch(/[\d,]+\.\d{2}\sر\.س/);
    expect(credit).toBe(debit);
    await expect(page.getByText('غير متوازن', { exact: true })).toHaveCount(0);
    await expect(page.getByText(/فرق تحويلات بين الفروع/)).toHaveCount(0);
  });
});
