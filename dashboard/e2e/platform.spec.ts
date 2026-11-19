import { expect, test } from '@playwright/test';
import { join } from 'path';
import { account } from './helpers';
import { hashPassword } from '../../backend/src/auth/crypto';
import { stepOf, totpAt } from '../../backend/src/auth/two-factor';

/** ث7 — لوحة المنصة: الدخول، إعداد التحقق الثنائي الإلزامي، ثم كل التبويبات بلا أخطاء */
test.describe('إدارة المنصة', () => {
  const tag = account().tag;
  const admin = { email: `platform.${tag}@test.local`, password: 'Platform#E2e2026' };
  // عميل Prisma المولَّد في الخادم
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { PrismaClient } = require(join(__dirname, '..', '..', 'backend', 'node_modules', '@prisma/client'));
  const prisma = new PrismaClient();

  test.beforeAll(async () => {
    // كما يُنشأ عند تشغيل خادم جديد: كلمة مؤقتة من متغيرات البيئة
    await prisma.platformAdmin.create({ data: { name: 'مالك الاختبار', email: admin.email, passwordHash: hashPassword(admin.password), role: 'OWNER', mustChangePassword: true } });
  });
  test.afterAll(async () => {
    await prisma.platformAdmin.deleteMany({ where: { email: admin.email } });
    await prisma.$disconnect();
  });

  test('أول دخول: كلمة المرور المؤقتة ثم التحقق الثنائي، ثم الدخول بخطوتين وكل التبويبات تعمل', async ({ page }) => {
    await page.goto('/platform/login');
    await page.getByLabel('البريد الإلكتروني').fill(admin.email);
    await page.getByLabel('كلمة المرور').fill(admin.password);
    await page.getByRole('button', { name: 'دخول', exact: true }).click();

    // أولًا: الكلمة المؤقتة، ولا تبويبات قبلها
    await expect(page.getByRole('heading', { name: 'غيّر كلمة المرور المؤقتة' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'أقسام المنصة' }).getByRole('button')).toHaveCount(0);
    const mine = 'Platform#Mine2026';
    await page.getByLabel('كلمة المرور المؤقتة').fill(admin.password);
    await page.getByLabel(/^كلمة المرور الجديدة/).fill(mine);
    await page.getByLabel('تأكيدها').fill(mine);
    await page.getByRole('button', { name: 'حفظ والمتابعة' }).click();
    admin.password = mine;

    // ثانيًا: التحقق الثنائي
    await expect(page.getByRole('heading', { name: 'فعّل التحقق الثنائي للمتابعة' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'أقسام المنصة' }).getByRole('button')).toHaveCount(0);
    await page.getByRole('button', { name: 'إعداد التحقق الثنائي' }).click();
    const key = (await page.locator('.tfa-qr + p .mono').innerText()).replace(/\s/g, '');
    await page.locator('.code-input').fill(totpAt(key, stepOf()));
    await page.getByRole('button', { name: 'تفعيل' }).click();
    await expect(page.locator('.recovery-codes li')).toHaveCount(8);
    await page.getByRole('button', { name: 'حفظتها — متابعة' }).click();

    const tabs = page.getByRole('navigation', { name: 'أقسام المنصة' }).getByRole('button');
    await expect(tabs.first()).toBeVisible();
    const names = await tabs.allInnerTexts();
    expect(names.length).toBeGreaterThanOrEqual(8);
    for (let i = 0; i < names.length; i++) {
      await tabs.nth(i).click();
      await page.waitForLoadState('networkidle');
      await expect(page.locator('.platform-body .error-box'), `تبويب ${names[i]}`).toHaveCount(0);
      await expect(page.locator('.platform-body')).not.toContainText('جارٍ التحميل…');
    }

    // الدخول التالي بخطوتين
    await page.getByRole('button', { name: 'تسجيل الخروج' }).click();
    await page.goto('/platform/login');
    await page.getByLabel('البريد الإلكتروني').fill(admin.email);
    await page.getByLabel('كلمة المرور').fill(admin.password);
    await page.getByRole('button', { name: 'دخول', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'التحقق الثنائي' })).toBeVisible();
    await page.locator('.code-input').fill(totpAt(key, stepOf() + 1));
    await page.getByRole('button', { name: 'تحقق ودخول' }).click();
    await expect(page.getByRole('navigation', { name: 'أقسام المنصة' }).getByRole('button').first()).toBeVisible();
  });
});
