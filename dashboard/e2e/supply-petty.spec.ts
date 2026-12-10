import { expect, request as pwRequest, test, Page } from '@playwright/test';
import { createHash, randomUUID } from 'crypto';
import { E2E_PORT } from '../playwright.config';
import { account, db, login } from './helpers';

/**
 * «المشتريات النقدية من الفروع»: مشتريات الكاشير من الدرج تُدفع من جهاز (كما يفعل التطبيق)،
 * فيراجع المحاسب المعلّق: اعتماد، رفض بسبب، وإرفاق إيصال. و«التزام الامتياز»: فترة خاطئة تُرفض برسالة.
 */
test.describe.configure({ mode: 'serial' });

test.describe('المشتريات النقدية والامتثال', () => {
  const API = `http://127.0.0.1:${E2E_PORT}/api/v1`;
  const V_OK = 'بقالة E2E اعتماد', V_NO = 'بقالة E2E رفض', V_SMALL = 'بقالة E2E صغيرة';
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const dialog = (page: Page) => page.getByRole('dialog');
  const H = () => ({ authorization: `Bearer ${account().token}` });
  let api: Awaited<ReturnType<typeof pwRequest.newContext>>;

  test.beforeAll(async () => {
    api = await pwRequest.newContext();
    const ok = async <T>(r: Awaited<ReturnType<typeof api.post>>) => {
      expect(r.ok(), await r.text()).toBe(true);
      return (await r.json()) as T;
    };
    const item = await api.post(`${API}/admin/inventory/items`, { headers: H(), data: { name: 'نعناع E2E نقدي', type: 'RAW', baseUnit: 'جم' } }).then((r) => ok<{ id: string }>(r));
    const branches = await api.get(`${API}/admin/branches`, { headers: H() }).then((r) => ok<{ id: string }[]>(r));

    // جهاز كاشير خاص بالاختبار برمز نعرفه، ومالك الشركة كصاحب الوردية
    const token = `e2e-petty-${randomUUID()}`;
    const prisma = db() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    let deviceId = '', userId = '';
    try {
      const company = await prisma.company.findFirstOrThrow({ where: { name: account().company } });
      userId = (await prisma.user.findFirstOrThrow({ where: { companyId: company.id }, orderBy: { createdAt: 'asc' } })).id;
      deviceId = (await prisma.device.create({ data: { branchId: branches[0].id, type: 'CASHIER', name: 'كاشير E2E نقدي', apiTokenHash: createHash('sha256').update(token).digest('hex') } })).id;
    } finally {
      await prisma.$disconnect();
    }
    const DH = { 'x-device-id': deviceId, authorization: `Bearer ${token}` };
    const shiftId = randomUUID();
    const push = async (data: unknown) => ok<{ cashMovements: { result: string }[] }>(await api.post(`${API}/sync/push`, { headers: DH, data }));
    await push({ shifts: [{ id: shiftId, userId, openedAt: new Date().toISOString(), openingCash: 0 }], orders: [] });
    const buy = async (vendorName: string, amount: number) => {
      const r = await push({
        shifts: [], orders: [],
        cashMovements: [{ id: randomUUID(), shiftId, userId, type: 'OUT', reason: 'PETTY_PURCHASE', amount, createdAt: new Date().toISOString(), purchase: { vendorName, lines: [{ itemId: item.id, quantity: '100', total: amount }] } }],
      });
      expect(r.cashMovements[0].result).toBe('accepted');
    };
    await buy(V_OK, 25000); // فوق الحد: معلّقة
    await buy(V_NO, 26000); // فوق الحد: معلّقة
    await buy(V_SMALL, 1500); // تحت الحد: معتمدة فورًا
  });
  test.afterAll(async () => { await api.dispose(); });

  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/supply/petty');
    await expect(page.getByRole('button', { name: 'بانتظار المراجعة' })).toBeVisible();
  });

  const row = (page: Page, vendor: string) => page.locator('tbody tr', { hasText: vendor });

  test('المعلّقة في تبويب الانتظار بسببها، والصغيرة المعتمدة ليست فيه', async ({ page }) => {
    await expect(row(page, V_OK)).toContainText('بانتظار المراجعة');
    await expect(row(page, V_OK)).toContainText('فوق حد الاعتماد التلقائي');
    await expect(row(page, V_NO)).toBeVisible();
    await expect(row(page, V_SMALL)).toHaveCount(0);
    await page.getByRole('button', { name: 'دخلت المخزون' }).click();
    await expect(row(page, V_SMALL)).toContainText('دخلت المخزون');
    await expect(row(page, V_OK)).toHaveCount(0);
  });

  test('اعتماد المعلّقة يدخلها المخزون وتنتقل لتبويبها', async ({ page }) => {
    await row(page, V_OK).click();
    await expect(dialog(page)).toContainText('نعناع E2E نقدي');
    await dialog(page).getByRole('button', { name: 'اعتماد وإدخال المخزون' }).click();
    await expect(row(page, V_OK)).toHaveCount(0);
    await page.getByRole('button', { name: 'دخلت المخزون' }).click();
    await expect(row(page, V_OK)).toContainText('دخلت المخزون');
  });

  test('الرفض يحتاج سببًا، ثم تظهر في «مرفوضة» بملاحظة القرار', async ({ page }) => {
    await row(page, V_NO).click();
    const reject = dialog(page).getByRole('button', { name: 'رفض', exact: true });
    await expect(reject).toBeDisabled();
    await dialog(page).getByLabel('ملاحظة القرار').fill('ا');
    await expect(reject).toBeDisabled();
    await dialog(page).getByLabel('ملاحظة القرار').fill('سعر مبالغ فيه');
    await expect(reject).toBeEnabled();
    await reject.click();
    await expect(row(page, V_NO)).toHaveCount(0);
    await page.getByRole('button', { name: 'مرفوضة', exact: true }).click();
    await expect(row(page, V_NO)).toContainText('مرفوضة');
    await row(page, V_NO).click();
    await expect(dialog(page)).toContainText('ملاحظة القرار: سعر مبالغ فيه');
    await expect(dialog(page).getByRole('button', { name: 'رفض', exact: true })).toHaveCount(0); // لا قرار ثانٍ
  });

  test('إرفاق إيصال بصورة يظهر، وملف غير صورة يُرفض برسالة', async ({ page }) => {
    await page.getByRole('button', { name: 'دخلت المخزون' }).click();
    await row(page, V_SMALL).click();
    await expect(dialog(page)).toContainText('لم تُرفق صورة بعد');
    await dialog(page).locator('input[type=file]').setInputFiles({ name: 'r.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
    await expect(dialog(page).locator('.error-box')).toBeVisible();
    await expect(dialog(page)).toContainText('لم تُرفق صورة بعد');
    await dialog(page).locator('input[type=file]').setInputFiles({ name: 'r.png', mimeType: 'image/png', buffer: PNG });
    await expect(dialog(page).locator('img[alt^="إيصال"]')).toBeAttached();
    await expect(dialog(page)).not.toContainText('لم تُرفق صورة بعد');
  });

  test('التزام الامتياز: فرع الامتياز التجريبي بفجوته وتفصيله، وفترة مقلوبة تُرفض', async ({ page }) => {
    await page.goto('/supply/compliance');
    const branch = page.locator('tbody tr.clickable', { hasText: 'فرع الملقا' });
    await expect(branch).toContainText('مؤسسة الملقا للضيافة');
    await expect(branch.locator('.badge.b-warn')).toBeVisible();
    await branch.click();
    await expect(branch).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('columnheader', { name: 'الاستهلاك النظري' })).toBeVisible();

    await page.getByLabel('من').fill('2099-02-01');
    await page.getByLabel('إلى').fill('2099-01-01');
    await expect(page.locator('.error-box')).toContainText('فترة غير صحيحة');

    // فترة مستقبلية صحيحة بلا حركة: الخطأ يزول، والفرع يبقى بلا فجوة
    await page.getByLabel('إلى').fill('2099-03-01');
    await expect(page.locator('.error-box')).toHaveCount(0);
    await expect(page.locator('tbody tr.clickable', { hasText: 'فرع الملقا' }).locator('.badge.b-ok')).toHaveText('ملتزم');
  });
});
