import { Browser, expect, Page, test } from '@playwright/test';
import { join } from 'path';
import { account, login } from './helpers';

/**
 * تذاكر الدعم بين التطبيقين بالواجهات (specs/coverage-map.md البند 9):
 * المدير يفتح تذكرة من «الدعم الفني» في لوحة المنشأة، وموظف الدعم يردّ من لوحة المنصة بملاحظة داخلية ثم رد،
 * فترى المنشأة الرد وحده، ثم تغلق التذكرة فلا يبقى للدعم إلا الملاحظة الداخلية.
 * ودور المبيعات لا يرى تبويب الدعم. أعضاء الفريق يُنشؤون مباشرة في القاعدة.
 */

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const backend = join(__dirname, '..', '..', 'backend');
const { PrismaClient } = require(join(backend, 'node_modules', '@prisma/client'));
const { signJwt } = require(join(backend, 'dist', 'auth', 'crypto.js'));
const prisma = new PrismaClient() as any;

const tag = account().tag;
const SUBJECT = `الكاشير لا يطبع الإيصال ${tag}`;
const NOTE = `ملاحظة داخلية: الطابعة قديمة ${tag}`;
const REPLY = `أعد تشغيل الطابعة ثم جرّب طباعة تجريبية ${tag}`;
const ids: string[] = [];
const tokens: Record<string, string> = {};

test.describe.configure({ mode: 'serial' });

/** لوحة المنصة في متصفح مستقل بجلسة عضو فريق */
async function platform(browser: Browser, role: 'SUPPORT' | 'SALES'): Promise<{ p: Page; close: () => Promise<void> }> {
  const ctx = await browser.newContext({ locale: 'ar-SA' });
  await ctx.addInitScript((t) => localStorage.setItem('pos_platform_token', t), tokens[role]);
  const p = await ctx.newPage();
  await p.goto('/platform');
  await expect(p.getByRole('navigation', { name: 'أقسام المنصة' }).getByRole('button').first()).toBeVisible();
  return { p, close: () => ctx.close() };
}

test.describe('تذاكر الدعم بين المنشأة وفريق المنصة', () => {
  test.beforeAll(async () => {
    for (const role of ['SUPPORT', 'SALES']) {
      const a = await prisma.platformAdmin.create({ data: { name: role === 'SUPPORT' ? `نورة الدعم ${tag}` : `سالم المبيعات ${tag}`, email: `${role.toLowerCase()}.t.${tag}@platform.local`, passwordHash: 'x', role,
        // لوحة المنصة تشترط التحقق الثنائي قبل أي تبويب (يغطيه platform.spec.ts)
        totpEnabledAt: new Date() } });
      ids.push(a.id);
      tokens[role] = signJwt({ sub: a.id, companyId: '', permissions: [], scope: 'platform', tv: a.tokenVersion });
    }
  });
  test.afterAll(async () => {
    await prisma.platformAdmin.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
  });

  test('المبيعات لا ترى تبويب الدعم الفني، والدعم لا يرى الديمو ولا التواصل', async ({ browser }) => {
    const sales = await platform(browser, 'SALES');
    const nav = sales.p.getByRole('navigation', { name: 'أقسام المنصة' });
    await expect(nav.getByRole('button', { name: /الدعم الفني/ })).toHaveCount(0);
    await expect(nav.getByRole('button', { name: /طلبات الديمو/ })).toBeVisible();
    await sales.close();
    const support = await platform(browser, 'SUPPORT');
    const nav2 = support.p.getByRole('navigation', { name: 'أقسام المنصة' });
    await expect(nav2.getByRole('button', { name: /الدعم الفني/ })).toBeVisible();
    await expect(nav2.getByRole('button', { name: /طلبات الديمو/ })).toHaveCount(0);
    await expect(nav2.getByRole('button', { name: /رسائل التواصل/ })).toHaveCount(0);
    await support.close();
  });

  test('تذكرة من المنشأة، ملاحظة داخلية ورد من الدعم، والمنشأة ترى الرد وحده ثم تغلق', async ({ page, browser }) => {
    // المنشأة تفتح التذكرة
    await login(page);
    await page.goto('/support');
    await page.getByRole('button', { name: '+ تذكرة جديدة' }).click();
    const form = page.getByRole('dialog', { name: 'تذكرة دعم جديدة' });
    await form.getByLabel('العنوان').fill(SUBJECT);
    await form.getByLabel('التفاصيل').fill('في فرع العليا الإيصال لا يُطبع منذ الصباح');
    await form.getByRole('button', { name: 'إرسال' }).click();
    await expect(form).toBeHidden();
    await expect(page.getByRole('button', { name: new RegExp(SUBJECT) })).toBeVisible();

    // فريق الدعم: ملاحظة داخلية ثم رد
    const s = await platform(browser, 'SUPPORT');
    try {
      await s.p.getByRole('navigation', { name: 'أقسام المنصة' }).getByRole('button', { name: /الدعم الفني/ }).click();
      await s.p.getByRole('button', { name: new RegExp(SUBJECT) }).click();
      await expect(s.p.getByRole('heading', { name: SUBJECT })).toBeVisible();
      await s.p.getByLabel('ملاحظة داخلية').check();
      await s.p.getByPlaceholder('ملاحظة لفريق المنصة فقط — لا يراها العميل').fill(NOTE);
      await s.p.getByRole('button', { name: 'حفظ الملاحظة' }).click();
      await expect(s.p.locator('.msg.internal').filter({ hasText: NOTE })).toBeVisible();
      await s.p.getByLabel('ملاحظة داخلية').uncheck();
      await s.p.locator('.reply-box textarea, textarea').last().fill(REPLY);
      await s.p.getByRole('button', { name: 'إرسال الرد' }).click();
      await expect(s.p.locator('.msg').filter({ hasText: REPLY })).toBeVisible();
    } finally {
      await s.close();
    }

    // المنشأة: الرد باسم الدعم الفني، والملاحظة الداخلية لا تظهر أبدًا
    await page.reload();
    await page.getByRole('button', { name: new RegExp(SUBJECT) }).click();
    await expect(page.locator('.msg').filter({ hasText: REPLY })).toContainText(`نورة الدعم ${tag} · الدعم الفني`);
    await expect(page.getByText(NOTE)).toHaveCount(0);
    expect(await page.content()).not.toContain(NOTE);

    // تقييم وإغلاق
    await page.getByRole('radio', { name: '5 من 5' }).click();
    await page.getByRole('button', { name: 'إغلاق التذكرة' }).click();
    await expect(page.getByRole('button', { name: 'إغلاق التذكرة' })).toHaveCount(0);

    // بعد الإغلاق: الدعم لا يستطيع إلا ملاحظة داخلية
    const s2 = await platform(browser, 'SUPPORT');
    try {
      await s2.p.getByRole('navigation', { name: 'أقسام المنصة' }).getByRole('button', { name: /الدعم الفني/ }).click();
      await s2.p.getByRole('button', { name: 'مغلقة' }).click();
      await s2.p.getByRole('button', { name: new RegExp(SUBJECT) }).click();
      await expect(s2.p.getByText('أغلق العميل هذه التذكرة؛ تستطيع إضافة ملاحظة داخلية فقط.')).toBeVisible();
      await expect(s2.p.getByLabel('ملاحظة داخلية')).toBeChecked();
      await expect(s2.p.getByLabel('ملاحظة داخلية')).toBeDisabled();
    } finally {
      await s2.close();
    }
  });
});
