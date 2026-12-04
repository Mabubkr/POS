import { expect, test } from '@playwright/test';
import { account, login } from './helpers';

const icon = (page: import('@playwright/test').Page) => page.locator('link[rel="icon"]').first();

test.describe('الصفحات العامة وهوية زمام', () => {
  test('الصفحة التعريفية: شعار زمام وأيقونة التبويب وروابط الشروط والخصوصية', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('.lp-nav .lp-logo-ic')).toBeVisible();
    await expect(icon(page)).toHaveAttribute('href', /zimam-fav\.png/);
    const foot = page.locator('.lp-foot');
    await expect(foot.getByRole('link', { name: 'شروط الاستخدام' })).toBeVisible();
    await expect(foot.getByRole('link', { name: 'سياسة الخصوصية' })).toBeVisible();
    // ألوان الهوية: الهيرو بنفسجي ليلي لا أخضر
    const bg = await page.locator('.lp-hero').evaluate((e) => getComputedStyle(e).backgroundImage);
    expect(bg).toContain('49, 16, 104');
  });

  test('الشروط: صفحة عامة بفهرس ومحتوى، وتعمل دون تسجيل دخول', async ({ page }) => {
    await page.goto('/terms');
    await expect(page).toHaveURL(/\/terms/);
    await expect(page.getByRole('heading', { level: 1, name: 'شروط الاستخدام' })).toBeVisible();
    await expect(page.locator('.lp-legal-toc a').first()).toBeVisible();
    await expect(page.getByRole('heading', { level: 2 }).first()).toBeVisible();
    await expect(page).toHaveTitle(/شروط الاستخدام/);
    await expect(icon(page)).toHaveAttribute('href', /zimam-fav\.png/);
    await page.locator('.lp-foot').getByRole('link', { name: 'سياسة الخصوصية' }).click();
    await expect(page).toHaveURL(/\/privacy/);
  });

  test('الخصوصية: صفحة عامة، ورابط التواصل يعود للنموذج', async ({ page }) => {
    await page.goto('/privacy');
    await expect(page.getByRole('heading', { level: 1, name: 'سياسة الخصوصية' })).toBeVisible();
    await expect(page).toHaveTitle(/سياسة الخصوصية/);
    await page.locator('.lp-legal').getByRole('link', { name: 'نموذج التواصل' }).first().click();
    await expect(page).toHaveURL(/#contact/);
    await expect(page.locator('#contact')).toBeVisible();
  });

  test('صفحة الدخول: روابط الشروط والخصوصية، وأيقونة زمام لا شعار شركة', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('link', { name: 'شروط الاستخدام' })).toBeVisible();
    await expect(icon(page)).toHaveAttribute('href', /zimam-fav\.png/);
  });

  test('داخل الحساب: أيقونة التبويب شعار الشركة أو زمام، ولا تُحذف', async ({ page }) => {
    await login(page);
    await expect(page.getByText(account().company).first()).toBeVisible();
    await expect(icon(page)).toHaveAttribute('href', /.+/);
  });
});
