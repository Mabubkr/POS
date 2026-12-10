import { expect, test, Page } from '@playwright/test';
import { account, db, login } from './helpers';

/**
 * «التحليلات الذكية» على الشركة التجريبية: كل تبويب يفتح بلا خطأ، الرابط يحفظ التبويب، فترات الحالات غير المعتادة،
 * تصنيف هندسة المنيو وفلترته، ومراجعة تنبيه سلامة طلب (ملاحظة، ثم يخرج من المفتوح ويظهر في «ما رُوجع»).
 */
test.describe.configure({ mode: 'serial' });

test.describe('التحليلات الذكية', () => {
  const NOTE = 'تنبيه E2E تحليلات';
  let seeded = false;
  const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });

  test.beforeAll(async () => {
    const prisma = db() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      const company = await prisma.company.findFirstOrThrow({ where: { name: account().company } });
      const order = await prisma.order.findFirst({ where: { branch: { companyId: company.id } }, orderBy: { createdAt: 'desc' } });
      if (!order) return;
      await prisma.orderFlag.create({
        data: { companyId: company.id, branchId: order.branchId, orderId: order.id, userId: order.userId, kind: 'PRICE_BELOW_MENU', amount: 500, text: NOTE },
      });
      seeded = true;
    } finally {
      await prisma.$disconnect();
    }
  });

  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test('كل التبويبات تفتح بلا رسالة خطأ، والتبويب يُحفظ في الرابط', async ({ page }) => {
    await page.goto('/insights');
    const names = ['الملخص اليومي', 'إنذار المزامنة', 'الحالات غير المعتادة', 'فروع الامتياز', 'تآكل الهامش', 'هندسة المنيو', 'مقارنة الفروع', 'ربحية القنوات'];
    for (const n of names) {
      await tab(page, n).click();
      await expect(tab(page, n)).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('.error-box')).toHaveCount(0);
      await expect(page.getByText('جارٍ التحليل…')).toHaveCount(0, { timeout: 15_000 });
    }
    await page.goto('/insights?tab=menu');
    await expect(tab(page, 'هندسة المنيو')).toHaveAttribute('aria-selected', 'true');
    await page.reload();
    await expect(tab(page, 'هندسة المنيو')).toHaveAttribute('aria-selected', 'true');
  });

  test('الحالات غير المعتادة: تبديل الفترة يغيّر نافذة التحليل', async ({ page }) => {
    await page.goto('/insights?tab=anomalies');
    await expect(page.getByText(/فُحص/)).toBeVisible();
    const range = page.getByText(/←/).first();
    const before = await range.textContent();
    await page.getByRole('group', { name: 'الفترة' }).getByRole('button', { name: /آخر/ }).last().click();
    await expect(range).not.toHaveText(before ?? '');
    await expect(page.locator('.error-box')).toHaveCount(0);
  });

  test('هندسة المنيو: الملخص يتطابق مع الجدول، وفلترة التصنيف تعمل وتُلغى', async ({ page }) => {
    await page.goto('/insights?tab=menu');
    const kpis = page.locator('section.kpis button.kpi');
    await expect(kpis).toHaveCount(5);
    const all = await page.locator('tbody tr').count();
    let sum = 0;
    for (let i = 0; i < 5; i++) sum += Number((await kpis.nth(i).locator('.kpi-value').textContent()) ?? 0);
    if (all === 1 && (await page.getByText('لا أصناف').count())) expect(sum).toBe(0);
    else expect(sum).toBe(all);
    // فلترة على أول تصنيف فيه أصناف
    for (let i = 0; i < 5; i++) {
      const n = Number((await kpis.nth(i).locator('.kpi-value').textContent()) ?? 0);
      if (!n) continue;
      await kpis.nth(i).click();
      await expect(page.locator('tbody tr')).toHaveCount(n);
      await kpis.nth(i).click();
      await expect(page.locator('tbody tr')).toHaveCount(all);
      break;
    }
  });

  test('مراجعة تنبيه: بملاحظة، يخرج من المفتوح ويظهر في «ما رُوجع»', async ({ page }) => {
    test.skip(!seeded, 'لا طلبات في الشركة التجريبية');
    page.on('dialog', (d) => d.accept('راجعتها E2E'));
    await page.goto('/insights?tab=anomalies');
    const row = page.locator('tbody tr', { hasText: NOTE });
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'تمت المراجعة' }).click();
    await expect(row).toHaveCount(0);
    await page.getByLabel('إظهار ما رُوجع').check();
    await expect(page.locator('tbody tr', { hasText: NOTE })).toContainText('راجعتها E2E');
    await expect(page.locator('tbody tr', { hasText: NOTE }).getByRole('button', { name: 'تمت المراجعة' })).toHaveCount(0);
  });
});
