import { expect, test, Page } from '@playwright/test';
import { randomUUID } from 'crypto';
import { account, db, login } from './helpers';

/**
 * «نهاية اليوم»: يومان مزروعان في 2019 لأول فرع بأجهزة (لا طلبات معلّقة على أجهزته في أي اختبار):
 * يوم مفتوح بوردية لم تُغلق، ويوم بوردتين مغلقتين (عجز 10 ر.س في الأولى) يُقفل تلقائيًا عند فتح الصفحة.
 * نغطي: الفترات السريعة، حد 92 يومًا، فترة بلا أيام، حالة اليوم وسبب بقائه مفتوحًا،
 * وتصحيح النقد المعدود (سبب لا يقل عن 3 أحرف، مبلغ غير صالح، المبلغ نفسه، ثم النجاح مع بقاء الأصل ظاهرًا).
 */
test.describe.configure({ mode: 'serial' });

const OPEN_DAY = '2019-06-10';
const CLOSED_DAY = '2019-06-11';

test.describe('نهاية اليوم', () => {
  let branchName = '';
  let userName = '';
  const rowOf = (page: Page, date: string) => page.locator('table tbody tr', { hasText: date }).first();

  async function range(page: Page, from: string, to: string) {
    await page.getByLabel('إلى', { exact: true }).fill(to);
    await page.getByLabel('من', { exact: true }).fill(from);
  }

  test.beforeAll(async () => {
    const prisma = db() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      const company = await prisma.company.findFirstOrThrow({ where: { name: account().company } });
      const user = await prisma.user.findFirstOrThrow({ where: { companyId: company.id }, orderBy: { createdAt: 'asc' } });
      userName = user.name;
      const devices = await prisma.device.findMany({
        where: { type: 'CASHIER', branch: { companyId: company.id, locationType: 'STORE' } },
        include: { branch: { select: { id: true, name: true } } },
        orderBy: [{ name: 'asc' }],
      });
      const byBranch = new Map<string, typeof devices>();
      for (const d of devices) byBranch.set(d.branchId, [...(byBranch.get(d.branchId) ?? []), d]);
      const groups = [...byBranch.values()];
      expect(groups.length, 'يلزم فرع واحد على الأقل بجهاز كاشير').toBeGreaterThanOrEqual(1);
      // أول فرع: اختبار الإقفال الشهري يترك أجهزته بلا طلبات معلّقة (المعلّقة على الفرع الثاني)، فلا يمنع إقفال الأيام
      const mine = groups[0];
      const branchId = mine[0].branchId;
      branchName = mine[0].branch.name;
      const base = { branchId, deviceId: mine[0].id, userId: user.id };
      await prisma.businessDay.createMany({
        data: [
          { companyId: company.id, branchId, date: new Date(`${OPEN_DAY}T00:00:00Z`), status: 'OPEN' },
          { companyId: company.id, branchId, date: new Date(`${CLOSED_DAY}T00:00:00Z`), status: 'OPEN' },
        ],
      });
      await prisma.shift.createMany({
        data: [
          { id: randomUUID(), ...base, openedAt: new Date(`${OPEN_DAY}T06:00:00Z`), closedAt: null, openingCash: 10000, businessDate: new Date(`${OPEN_DAY}T00:00:00Z`) },
          { id: randomUUID(), ...base, openedAt: new Date(`${CLOSED_DAY}T06:00:00Z`), closedAt: new Date(`${CLOSED_DAY}T12:00:00Z`),
            openingCash: 10000, expectedCash: 50000, closingCash: 49000, businessDate: new Date(`${CLOSED_DAY}T00:00:00Z`) },
          { id: randomUUID(), ...base, openedAt: new Date(`${CLOSED_DAY}T12:30:00Z`), closedAt: new Date(`${CLOSED_DAY}T18:00:00Z`),
            openingCash: 0, expectedCash: 30000, closingCash: 30000, businessDate: new Date(`${CLOSED_DAY}T00:00:00Z`) },
        ],
      });
    } finally {
      await prisma.$disconnect();
    }
  });

  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/days');
    await expect(page.getByRole('heading', { name: 'نهاية اليوم' }).first()).toBeVisible();
  });

  test('الفترات السريعة تضبط التاريخين', async ({ page }) => {
    const from = page.getByLabel('من', { exact: true });
    const to = page.getByLabel('إلى', { exact: true });
    const days = async () => (Date.parse(await to.inputValue()) - Date.parse(await from.inputValue())) / 86400_000;
    await page.getByRole('button', { name: 'اليوم', exact: true }).click();
    expect(await days()).toBe(0);
    await page.getByRole('button', { name: 'أمس', exact: true }).click();
    expect(await days()).toBe(0);
    await page.getByRole('button', { name: '30 يومًا', exact: true }).click();
    expect(await days()).toBe(29);
    await page.getByRole('button', { name: '7 أيام', exact: true }).click();
    expect(await days()).toBe(6);
  });

  test('فترة أطول من 92 يومًا تُرفض برسالة، وفترة بلا أيام تُعرض فارغة', async ({ page }) => {
    await page.getByLabel('من', { exact: true }).fill('2010-01-01');
    await expect(page.locator('.error-box')).toContainText('92 يومًا');
    await range(page, '2010-01-01', '2010-01-05');
    await expect(page.getByText('لا توجد أيام عمل في هذه الفترة')).toBeVisible();
    await expect(page.locator('.error-box')).toHaveCount(0);
  });

  test('اليوم المفتوح يذكر سبب بقائه مفتوحًا ولا يُقفل يدويًا بعد انتهائه', async ({ page }) => {
    await range(page, OPEN_DAY, CLOSED_DAY);
    const open = rowOf(page, OPEN_DAY);
    await expect(open).toContainText(branchName);
    await expect(open).toContainText('مفتوح');
    await expect(open).toContainText('وردية لم تُغلق');
    await expect(page.locator('.kpi').filter({ hasText: 'أيام مفتوحة' })).toContainText('1');
    await open.click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('مفتوح — 1 وردية لم تُغلق');
    await expect(dlg.getByRole('button', { name: 'إقفال اليوم الآن' })).toHaveCount(0);
    await expect(dlg.locator('table').filter({ hasText: 'الكاشير' }).locator('tbody tr')).toHaveCount(1);
    await expect(dlg).toContainText('مفتوحة');
    await dlg.getByRole('button', { name: 'إغلاق' }).first().click();
    await expect(dlg).toHaveCount(0);
  });

  test('اليوم المقفل: عجز الصندوق وتصحيح العدّ مع بقاء الرقم الأصلي', async ({ page }) => {
    await range(page, OPEN_DAY, CLOSED_DAY);
    const day = rowOf(page, CLOSED_DAY);
    await expect(day).toContainText('مقفل');
    await expect(day).toContainText(branchName);
    await expect(day.locator('.neg')).toHaveCount(1); // عجز 10 ر.س
    await day.click();
    const dlg = page.getByRole('dialog').first();
    await expect(dlg).toContainText('الصندوق (2 وردية)');
    const shifts = dlg.locator('table').filter({ hasText: 'الكاشير' });
    await expect(shifts.locator('tbody tr')).toHaveCount(2);
    await expect(shifts.locator('tbody tr').first()).toContainText(userName);
    const first = shifts.locator('tbody tr').first();
    await expect(first.locator('.neg')).toHaveCount(1);

    await first.getByRole('button', { name: 'تصحيح العدّ' }).click();
    const form = dlg.locator('.card').filter({ hasText: 'تصحيح النقد المعدود' });
    const amount = form.getByLabel('المبلغ المعدود الصحيح (ريال)');
    await expect(amount).toHaveValue('490.00');
    const save = form.getByRole('button', { name: 'حفظ التصحيح' });
    await amount.fill('500');
    await form.getByLabel('السبب *').fill('عد');
    await expect(save).toBeDisabled();
    // مبلغ غير صالح
    await form.getByLabel('السبب *').fill('عدّ الدرج الثاني');
    await amount.fill('-5');
    await save.click();
    await expect(form).toContainText('أدخل المبلغ المعدود بالريال');
    // المبلغ الصحيح
    await amount.fill('500');
    await save.click();
    await expect(form).toHaveCount(0);
    await expect(first).toContainText('مصحَّح من');
    await expect(first).toContainText('عدّ الدرج الثاني');
    await expect(first).toContainText(userName);
    await expect(first.locator('.neg')).toHaveCount(0);

    // المبلغ نفسه المسجّل بعد التصحيح مرفوض
    await first.getByRole('button', { name: 'تصحيح العدّ' }).click();
    const again = dlg.locator('.card').filter({ hasText: 'تصحيح النقد المعدود' });
    await again.getByLabel('السبب *').fill('محاولة مكررة');
    await again.getByRole('button', { name: 'حفظ التصحيح' }).click();
    await expect(again).toContainText('المبلغ نفسه');
  });

  test('بعد التصحيح لم يعد في اليوم عجز', async ({ page }) => {
    await range(page, CLOSED_DAY, CLOSED_DAY);
    const day = rowOf(page, CLOSED_DAY);
    await expect(day).toContainText('مقفل');
    await expect(day.locator('.neg')).toHaveCount(0);
  });
});
