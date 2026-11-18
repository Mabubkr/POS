import { expect, request, test } from '@playwright/test';
import { account, login } from './helpers';
import { E2E_PORT } from '../playwright.config';
// نفس خوارزمية الخادم لحساب الرمز كما يفعل تطبيق الجوال
import { stepOf, totpAt } from '../../backend/src/auth/two-factor';

/** ث4 — تفعيل التحقق الثنائي من «حسابي» ثم الدخول بخطوتين (بحساب مستقل كي لا تتأثر بقية الاختبارات) */
test('التحقق الثنائي: الإعداد برمز QR، ورموز الاسترداد، والدخول بخطوتين', async ({ page }) => {
  const a = account();
  const user = { ...a, email: `tfa.${a.tag}@test.local`, password: 'Tfa#Pass2026' };
  const api = await request.newContext({ baseURL: `http://127.0.0.1:${E2E_PORT}/api/v1/`, extraHTTPHeaders: { authorization: `Bearer ${a.token}` } });
  const roles = (await (await api.get('admin/roles')).json()) as { id: string; name: string }[];
  const branches = (await (await api.get('admin/branches')).json()) as { id: string }[];
  const created = await api.post('admin/users', {
    data: {
      name: 'مدير التحقق', email: user.email, passwordMode: 'SET', password: user.password, mustChangePassword: false,
      roleId: roles.find((r) => r.name === 'مدير النظام')!.id, branchIds: [branches[0].id],
    },
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  await api.dispose();

  await login(page, user);
  await page.goto('/account');
  await page.getByRole('button', { name: 'إعداد التحقق الثنائي' }).click();
  await expect(page.getByLabel('رمز QR لإضافة الحساب')).toBeVisible();
  const key = (await page.locator('.tfa-qr + p .mono').innerText()).replace(/\s/g, '');
  expect(key).toMatch(/^[A-Z2-7]{32}$/);
  await page.locator('.code-input').fill(totpAt(key, stepOf()));
  await page.getByRole('button', { name: 'تفعيل' }).click();
  await expect(page.getByText('تم تفعيل التحقق الثنائي.')).toBeVisible();
  await expect(page.locator('.recovery-codes li')).toHaveCount(8);
  const recovery = await page.locator('.recovery-codes li').first().innerText();
  await page.getByRole('button', { name: 'حفظتها — متابعة' }).click();
  await expect(page.getByText('مفعّل', { exact: true })).toBeVisible();

  // الخروج ثم الدخول: كلمة المرور ثم الرمز
  await page.getByRole('button', { name: 'تسجيل الخروج', exact: true }).click();
  await page.goto('/login');
  await page.getByLabel('البريد').fill(user.email);
  await page.getByLabel('كلمة المرور').fill(user.password);
  await page.getByRole('button', { name: 'دخول', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'التحقق الثنائي' })).toBeVisible();
  await page.locator('.code-input').fill('000000');
  await page.getByRole('button', { name: 'تحقق ودخول' }).click();
  await expect(page.locator('.error-box')).toContainText('غير صحيح');

  // رمز استرداد بدل التطبيق
  await page.getByRole('button', { name: /استخدم رمز استرداد/ }).click();
  await page.locator('.code-input').fill(recovery);
  await page.getByRole('button', { name: 'تحقق ودخول' }).click();
  await expect(page.getByRole('button', { name: 'تسجيل الخروج', exact: true })).toBeVisible();
});
