import { expect, Locator, Page } from '@playwright/test';
import { readFileSync } from 'fs';
import { join } from 'path';

export interface Account { tag: string; email: string; password: string; company: string; token: string }

export const account = (): Account => JSON.parse(readFileSync(join(__dirname, '.account.json'), 'utf8'));

/** يفتح قائمة الاختيار بالبحث (SearchSelect) ويختار الخيار الذي يحوي النص */
export async function pick(trigger: Locator, text: string) {
  await trigger.click();
  const page = trigger.page();
  await page.getByRole('textbox', { name: 'بحث' }).fill(text);
  await page.getByRole('option').filter({ hasText: text }).first().click();
}

/** يفتح قائمة الاختيار ويعيد خياراتها المطابقة للنص (ثم تُغلق بالضغط على الزر نفسه) */
export async function expectOption(trigger: Locator, text: string, count = 1) {
  await trigger.click();
  await expect(trigger.page().getByRole('option').filter({ hasText: text })).toHaveCount(count);
  await trigger.click();
}

/** دخول من صفحة الدخول كما يفعل المدير */
export async function login(page: Page, a = account()) {
  await page.goto('/login');
  await page.getByLabel('البريد').fill(a.email);
  await page.getByLabel('كلمة المرور').fill(a.password);
  await page.getByRole('button', { name: 'دخول', exact: true }).click();
  await expect(page.getByRole('button', { name: 'تسجيل الخروج', exact: true })).toBeVisible();
}

/** يعدّل قاعدة البيانات مباشرة لحالات لا تصنعها الواجهة (مثل شهادة جهاز قاربت الانتهاء) */
export function db() {
  // عميل Prisma المولَّد في الخادم (يقرأ DATABASE_URL من البيئة أو backend/.env)
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { PrismaClient } = require(join(__dirname, '..', '..', 'backend', 'node_modules', '@prisma/client'));
  return new PrismaClient() as {
    company: { findFirstOrThrow(a: unknown): Promise<{ id: string }> };
    device: {
      findFirstOrThrow(a: unknown): Promise<{ id: string; name: string }>;
      update(a: unknown): Promise<unknown>;
    };
    $disconnect(): Promise<void>;
  };
}
