import { expect, request as pwRequest, test, Page } from '@playwright/test';
import { E2E_PORT } from '../playwright.config';
import { account, login } from './helpers';

/**
 * صفحة «حركات المخزون»: التبويبات، رصيد افتتاحي بتكلفة يُرحَّل بقيمة صحيحة، هالك بمتوسط التكلفة،
 * مسودة تُحذف، جرد بتعبئة أرصدة النظام وعرض الفرق، وتحويل بين فرعين، ورفض مستند بلا أصناف.
 * أرقام المنشأة التجريبية تختلف بين تشغيل وآخر، فنقيس الفروق التي نصنعها نحن فقط.
 */
test.describe.configure({ mode: 'serial' });

test.describe('حركات المخزون', () => {
  const dialog = (page: Page) => page.getByRole('dialog');
  const rows = (page: Page) => page.locator('table').first().locator('tbody tr');
  const docRows = (page: Page) => rows(page).filter({ has: page.locator('td code') });
  const tab = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
  /** صنف جديد بلا رصيد سابق: متوسط التكلفة بعد الافتتاحي = تكلفة الافتتاحي بالضبط (بيانات الديمو فيها أرصدة تخلط المتوسط) */
  const ITEM = 'صنف E2E للمخزون';

  test.beforeAll(async () => {
    const api = await pwRequest.newContext();
    const r = await api.post(`http://127.0.0.1:${E2E_PORT}/api/v1/admin/inventory/items`, {
      headers: { authorization: `Bearer ${account().token}` },
      data: { name: ITEM, type: 'RAW', baseUnit: 'جم' },
    });
    expect(r.ok(), await r.text()).toBe(true);
    await api.dispose();
  });

  test.beforeEach(async ({ page }) => {
    page.on('dialog', (d) => d.accept()); // «ترحيل المستند؟»
    await login(page);
    await page.goto('/inventory/stock');
    await expect(tab(page, 'جرد')).toBeVisible();
  });

  const newDoc = async (page: Page, label: string) => {
    await tab(page, label).click();
    await page.getByRole('button', { name: `+ ${label}` }).click();
    await expect(dialog(page)).toBeVisible();
  };
  const pickFirstItem = async (page: Page, qty: string, cost?: string, named = false) => {
    const d = dialog(page);
    await d.locator('tbody select').first().selectOption(named ? { label: ITEM } : { index: 1 });
    await d.locator('tbody input[inputmode="decimal"]').first().fill(qty);
    if (cost !== undefined) await d.locator('tbody input[inputmode="decimal"]').nth(1).fill(cost);
  };

  test('K1: التبويبات الأربعة تغيّر العنوان وزر الإضافة والتلميح', async ({ page }) => {
    for (const [label, hint] of [
      ['رصيد افتتاحي', 'إدخال الكميات الموجودة عند بدء النظام'],
      ['جرد', 'الفرق يُسوّى بمتوسط التكلفة'],
      ['هالك', 'تالف أو منتهي الصلاحية'],
      ['تحويل بين الفروع', 'يدخل الآخر بنفس القيمة'],
    ]) {
      await tab(page, label).click();
      await expect(page.getByRole('button', { name: `+ ${label}` })).toBeVisible();
      await expect(page.getByText(hint)).toBeVisible();
    }
  });

  test('K2: رصيد افتتاحي بتكلفة: حفظ وترحيل يعرض القيمة = الكمية × التكلفة', async ({ page }) => {
    await newDoc(page, 'رصيد افتتاحي');
    await pickFirstItem(page, '100', '0.5', true);
    await dialog(page).getByRole('button', { name: 'حفظ وترحيل' }).click();
    await expect(dialog(page)).toHaveCount(0);
    const r = docRows(page).first();
    await expect(r.locator('.badge')).toHaveClass(/b-ok/);
    await expect(r).toContainText(/50\.00/);
  });

  test('K3: هالك يُرحَّل بمتوسط التكلفة: 10 وحدات × 0.5 = 5.00', async ({ page }) => {
    await newDoc(page, 'هالك');
    await pickFirstItem(page, '10', undefined, true);
    await dialog(page).locator('label', { hasText: 'السبب' }).locator('input').fill('تالف E2E');
    await dialog(page).getByRole('button', { name: 'حفظ وترحيل' }).click();
    await expect(dialog(page)).toHaveCount(0);
    const r = docRows(page).first();
    await expect(r).toContainText('تالف E2E');
    await expect(r.locator('.badge')).toHaveClass(/b-ok/);
    await expect(r).toContainText(/5\.00/);
  });

  test('K4: مسودة: تظهر بلا قيمة وبزر ترحيل، وتُحذف', async ({ page }) => {
    await newDoc(page, 'هالك');
    await pickFirstItem(page, '1');
    await dialog(page).getByRole('button', { name: 'حفظ كمسودة' }).click();
    await expect(dialog(page)).toHaveCount(0);
    const draft = docRows(page).filter({ has: page.locator('.badge.b-wait') }).first();
    await expect(draft).toBeVisible();
    await expect(draft.getByRole('button', { name: 'ترحيل' })).toBeVisible();
    await page.waitForLoadState('networkidle');
    const before = await docRows(page).count();
    await draft.getByRole('button', { name: 'حذف' }).click();
    await expect(docRows(page)).toHaveCount(before - 1);
  });

  test('K5: مستند بلا أصناف يُرفض برسالة ولا يُنشأ', async ({ page }) => {
    await tab(page, 'هالك').click();
    await expect(docRows(page).first()).toBeVisible(); // انتظر تحميل القائمة قبل العدّ
    await page.waitForLoadState('networkidle');
    const before = await docRows(page).count();
    await page.getByRole('button', { name: '+ هالك' }).click();
    await dialog(page).getByRole('button', { name: 'حفظ كمسودة' }).click();
    await expect(dialog(page).locator('.error-box')).toBeVisible();
    await dialog(page).getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(docRows(page)).toHaveCount(before);
  });

  test('K6: الجرد: تعبئة أرصدة النظام ثم تغيير معدود يُظهر الفرق ويُحفظ مسودة', async ({ page }) => {
    await newDoc(page, 'جرد');
    await dialog(page).getByRole('button', { name: 'تعبئة كل الأصناف بأرصدة النظام' }).click();
    const lines = dialog(page).locator('tbody tr');
    expect(await lines.count()).toBeGreaterThan(1);
    const first = lines.first().locator('input[inputmode="decimal"]');
    const sys = Number(await first.inputValue());
    await first.fill(String(sys + 3));
    await expect(lines.first()).toContainText('(+3)');
    await first.fill(String(Math.max(0, sys - 1)));
    if (sys >= 1) await expect(lines.first()).toContainText('(-1)');
    await first.fill(String(sys));
    await expect(lines.first()).not.toContainText(/\([+-]/);
    await dialog(page).getByRole('button', { name: 'حفظ كمسودة' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(docRows(page).filter({ has: page.locator('.badge.b-wait') }).first()).toBeVisible();
  });

  test('K7: التحويل بين الفروع: مسودة تعرض «من ← إلى»', async ({ page }) => {
    await newDoc(page, 'تحويل بين الفروع');
    await expect(dialog(page)).toContainText('من فرع');
    await expect(dialog(page)).toContainText('إلى فرع');
    await pickFirstItem(page, '1');
    await dialog(page).getByRole('button', { name: 'حفظ كمسودة' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(docRows(page).first()).toContainText('←');
  });
});
