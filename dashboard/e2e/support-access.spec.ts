import { Browser, expect, Page, test } from '@playwright/test';
import { join } from 'path';
import { account, login } from './helpers';

/**
 * دخول الدعم الفني من الواجهات كما يحدث فعلًا (specs/coverage-map.md البند 8):
 * المدير يمنح الإذن من صفحة «الدعم الفني» ويلغيه، وموظف الدعم يدخل من بوابة /support-session برمز المنصة
 * ويتصفح اللوحة، والإذن «قراءة فقط» يمنع الحفظ، وإلغاء الإذن يُنهي جلسته المفتوحة،
 * وكل ذلك يظهر في «سجل التدقيق» باسم موظف الدعم.
 * عضو فريق المنصة يُنشأ مباشرة في القاعدة (لا واجهة لإنشائه خارج لوحة المنصة).
 */

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const backend = join(__dirname, '..', '..', 'backend');
const { PrismaClient } = require(join(backend, 'node_modules', '@prisma/client'));
// نفس توقيع الخادم المُختبَر (JWT_SECRET من البيئة المشتركة)
const { signJwt } = require(join(backend, 'dist', 'auth', 'crypto.js'));

const prisma = new PrismaClient() as any;
const SUPPORT_NAME = `سارة الدعم ${account().tag}`;
let adminId = '';
let platformToken = '';
let companyId = '';

/** معرّف المنشأة من رمز التجربة المحفوظ */
const companyOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).companyId as string;

test.describe.configure({ mode: 'serial' });

test.describe('دخول الدعم الفني', () => {
  test.beforeAll(async () => {
    companyId = companyOf(account().token);
    const a = await prisma.platformAdmin.create({
      data: { name: SUPPORT_NAME, email: `support.${account().tag}@platform.local`, passwordHash: 'x', role: 'SUPPORT' },
    });
    adminId = a.id;
    platformToken = signJwt({ sub: a.id, companyId: '', permissions: [], scope: 'platform', tv: a.tokenVersion });
  });
  test.afterAll(async () => {
    // أي إذن متبقٍ يُلغى حتى لا يؤثر في بقية الاختبارات
    await prisma.supportAccess.updateMany({ where: { companyId, revokedAt: null }, data: { revokedAt: new Date(), revokedByName: 'e2e' } });
    if (adminId) await prisma.platformAdmin.delete({ where: { id: adminId } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  /** المدير يمنح الإذن من بطاقة «دخول فريق الدعم الفني» */
  async function grant(page: Page, mode: 'READ' | 'EDIT', reason: string) {
    await page.goto('/support');
    const card = page.locator('section').filter({ has: page.getByRole('heading', { name: 'دخول فريق الدعم الفني' }) });
    await card.getByRole('button', { name: 'السماح لفريق الدعم بالدخول' }).click();
    await card.getByLabel('المدة').selectOption({ label: 'ساعة واحدة' });
    await card.getByLabel('الصلاحية').selectOption(mode);
    if (mode === 'EDIT') await expect(card.getByText('كل تعديل يُسجَّل باسم موظف الدعم')).toBeVisible();
    await card.getByLabel('السبب (اختياري)').fill(reason);
    await card.getByRole('button', { name: 'منح الإذن' }).click();
    await expect(card.getByText(`الإذن ساري (${mode === 'EDIT' ? 'قراءة وتعديل' : 'قراءة فقط'})`)).toBeVisible();
    await expect(card.getByText(`السبب: ${reason}`)).toBeVisible();
    return card;
  }

  /** المدير يلغي الإذن الساري (مع تأكيد المتصفح) */
  async function revoke(page: Page) {
    await page.goto('/support');
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'إلغاء الإذن الآن' }).click();
    await expect(page.getByRole('button', { name: 'السماح لفريق الدعم بالدخول' })).toBeVisible();
  }

  /** موظف الدعم يبدأ جلسة من لوحة المنصة ثم يفتح بوابة الدعم في متصفح مستقل */
  async function supportPage(browser: Browser, page: Page) {
    const r = await page.request.post(`/api/v1/platform/companies/${companyId}/support-session`, {
      headers: { authorization: `Bearer ${platformToken}` },
    });
    expect(r.status(), await r.text()).toBe(200);
    const { token } = await r.json();
    const ctx = await browser.newContext({ locale: 'ar-SA' });
    const sp = await ctx.newPage();
    await sp.goto(`/support-session#t=${encodeURIComponent(token)}`);
    await expect(sp).toHaveURL(/\/$/);
    // الرمز لا يبقى في رابط الصفحة
    expect(sp.url()).not.toContain(token.slice(0, 20));
    return { sp, ctx };
  }

  test('المدير يمنح إذن قراءة ويلغيه: يظهر في الأذونات السابقة وفي سجل التدقيق', async ({ page }) => {
    await login(page);
    await grant(page, 'READ', 'مراجعة تقرير المبيعات');
    await expect(page.getByText('لم يدخل فريق الدعم بعد.')).toBeVisible();
    await revoke(page);

    await page.getByText('الأذونات السابقة').click();
    await expect(page.getByRole('row').filter({ hasText: 'أُلغي' }).first()).toBeVisible();

    await page.goto('/audit');
    await expect(page.getByRole('cell', { name: 'منح فريق الدعم إذن دخول (قراءة فقط) لمدة 1 ساعة' }).first()).toBeVisible();
    await expect(page.getByRole('cell', { name: 'إلغاء إذن دخول فريق الدعم' }).first()).toBeVisible();
  });

  test('بلا إذن ساري: لوحة المنصة لا تستطيع فتح جلسة دعم', async ({ page }) => {
    await login(page);
    const r = await page.request.post(`/api/v1/platform/companies/${companyId}/support-session`, {
      headers: { authorization: `Bearer ${platformToken}` },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).message).toContain('لا يوجد إذن');
  });

  test('إذن قراءة فقط: الدعم يتصفح ولا يحفظ، لا يرى بطاقة الأذونات، والإلغاء يُنهي جلسته المفتوحة', async ({ page, browser }) => {
    await login(page);
    await grant(page, 'READ', 'مراجعة طرق الدفع');
    const { sp, ctx } = await supportPage(browser, page);
    try {
      // يتصفح طرق الدفع ويفتح التعديل، لكن الحفظ مرفوض برسالة واضحة
      await sp.goto('/payment-methods');
      const row = sp.getByRole('row').filter({ has: sp.getByRole('button', { name: 'تعديل' }) }).first();
      await row.getByRole('button', { name: 'تعديل' }).click();
      const dialog = sp.getByRole('dialog');
      await dialog.getByLabel('الاسم في الكاشير والإيصال *').fill('اسم من الدعم');
      await dialog.getByRole('button', { name: 'حفظ' }).click();
      await expect(dialog.locator('.error-box')).toContainText('للقراءة فقط');

      // داخل جلسة الدعم لا تظهر بطاقة منح الأذونات (لا يمنح الدعم نفسه إذنًا)
      await sp.goto('/support');
      await expect(sp.getByRole('heading', { name: 'دخول فريق الدعم الفني' })).toHaveCount(0);

      // المدير يرى أن الدعم دخل، ثم يلغي الإذن
      await page.goto('/support');
      await expect(page.getByText(`آخر دخول: ${SUPPORT_NAME}`).first()).toBeVisible();
      await revoke(page);

      // الجلسة المفتوحة تتوقف: أي طلب تالٍ يُخرج الدعم إلى صفحة «انتهت الجلسة»
      await expect(async () => {
        await sp.goto('/payment-methods');
        await expect(sp.getByRole('heading', { name: 'انتهت جلسة الدعم الفني' })).toBeVisible({ timeout: 3000 });
      }).toPass({ timeout: 20_000 });
    } finally {
      await ctx.close();
    }

    // سجل التدقيق: الدخول باسم موظف الدعم، ولا تعديل لطريقة الدفع
    await page.goto('/audit');
    const entry = page.getByRole('row').filter({ hasText: 'دخول فريق الدعم الفني إلى الحساب (قراءة فقط)' }).first();
    await expect(entry).toContainText(`${SUPPORT_NAME} (الدعم الفني)`);
    await page.getByPlaceholder('بحث باسم المنتج أو المستخدم').fill('اسم من الدعم');
    await expect(page.getByText('لا توجد أحداث بهذه الفلاتر')).toBeVisible();
  });

  test('إذن تعديل: تعديل الدعم يُحفظ ويظهر في سجل التدقيق باسم موظف الدعم', async ({ page, browser }) => {
    const tag = account().tag.slice(-4).toUpperCase();
    const before = `قسيمة ${tag}`;
    const after = `قسيمة الدعم ${tag}`;
    await login(page);
    // المدير ينشئ طريقة دفع من الواجهة
    await page.goto('/payment-methods');
    await page.getByRole('button', { name: '+ طريقة دفع' }).click();
    const create = page.getByRole('dialog', { name: 'طريقة دفع جديدة' });
    await create.getByLabel('الكود *').fill(`SUP${tag}`);
    await create.getByLabel('التصنيف *').selectOption('OTHER');
    await create.getByLabel('الاسم في الكاشير والإيصال *').fill(before);
    await create.getByRole('button', { name: 'حفظ' }).click();
    await expect(create).toBeHidden();
    await expect(page.getByRole('row').filter({ hasText: before })).toBeVisible();

    await grant(page, 'EDIT', 'تصحيح اسم طريقة دفع');
    const { sp, ctx } = await supportPage(browser, page);
    try {
      await sp.goto('/payment-methods');
      await sp.getByRole('row').filter({ hasText: before }).getByRole('button', { name: 'تعديل' }).click();
      const dialog = sp.getByRole('dialog');
      await dialog.getByLabel('الاسم في الكاشير والإيصال *').fill(after);
      await dialog.getByRole('button', { name: 'حفظ' }).click();
      await expect(dialog).toBeHidden();
      await expect(sp.getByRole('row').filter({ hasText: after })).toBeVisible();
    } finally {
      await ctx.close();
    }
    await revoke(page);

    // المدير يرى التعديل باسم موظف الدعم، مع الاسم القديم والجديد
    await page.goto('/audit');
    await page.getByPlaceholder('بحث باسم المنتج أو المستخدم').fill(after);
    const row = page.getByRole('row').filter({ hasText: 'تعديل طريقة دفع' }).first();
    await expect(row).toContainText(`${SUPPORT_NAME} (الدعم الفني)`);
    await expect(row).toContainText(before);
    await expect(row).toContainText(after);
  });
});
