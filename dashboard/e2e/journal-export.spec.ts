import { expect, test } from '@playwright/test';
import { readFileSync } from 'fs';
import { login } from './helpers';

/**
 * تصدير دفتر اليومية CSV للمحاسب (تبويب «دفتر اليومية» في تقارير المخزون):
 * الزر يحمّل ملفًا باسم الفترة، يبدأ بـ BOM ورؤوس عربية، ومدينه يساوي دائنه؛ وفترة معكوسة تظهر رسالة الخادم بدل ملف.
 * الأرقام تختلف بين تشغيل وآخر (منشأة تجريبية جديدة)، فلا تُثبَّت.
 */
test.describe('تصدير دفتر اليومية', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/inventory/reports');
    await page.getByRole('button', { name: 'دفتر اليومية' }).click();
  });

  const setRange = async (page: import('@playwright/test').Page, from: string, to: string) => {
    await page.locator('label.inline', { hasText: 'من' }).locator('input').fill(from);
    await page.locator('label.inline', { hasText: 'إلى' }).locator('input').fill(to);
  };

  test('J1: يحمّل ملف CSV للسنة: BOM ورؤوس عربية وصفوف، والمدين = الدائن', async ({ page }) => {
    const y = new Date().getFullYear();
    await setRange(page, `${y}-01-01`, `${y}-12-31`);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'تصدير CSV للمحاسب' }).click()]);
    expect(dl.suggestedFilename()).toBe(`journal-${y}-01-01_${y}-12-31.csv`);
    const buf = readFileSync((await dl.path())!);
    expect([buf[0], buf[1], buf[2]]).toEqual([0xef, 0xbb, 0xbf]);
    const lines = buf.toString('utf8').replace(/^﻿/, '').trim().split('\r\n');
    expect(lines[0].split(',').slice(0, 9)).toEqual(['رقم القيد', 'التاريخ', 'نوع المستند', 'مرجع المستند', 'البيان', 'رمز الحساب', 'اسم الحساب', 'مدين', 'دائن']);
    expect(lines.length).toBeGreaterThan(1);
    // المدين والدائن آخر عمودين قبل الفرع والمورد... نحسبهما من الأعمدة 7 و8 (البيان قد يحوي فاصلة مقتبسة، فنستعمل تحليلًا بسيطًا يراعي الاقتباس)
    const cells = (l: string) => [...l.matchAll(/("([^"]|"")*"|[^,]*)(,|$)/g)].map((m) => m[1].replace(/^"|"$/g, '').replace(/""/g, '"')).slice(0, 13);
    let d = 0, c = 0;
    for (const l of lines.slice(1)) {
      const x = cells(l);
      d += Math.round(Number(x[7]) * 100);
      c += Math.round(Number(x[8]) * 100);
    }
    expect(d).toBeGreaterThan(0);
    expect(c).toBe(d);
  });

  test('J2: فترة معكوسة: رسالة الخادم بالعربية ولا ملف', async ({ page }) => {
    const y = new Date().getFullYear();
    await setRange(page, `${y}-03-31`, `${y}-03-01`);
    let downloaded = false;
    page.on('download', () => { downloaded = true; });
    await page.getByRole('button', { name: 'تصدير CSV للمحاسب' }).click();
    await expect(page.getByText('تاريخ البداية بعد النهاية')).toBeVisible();
    expect(downloaded).toBe(false);
  });
});
