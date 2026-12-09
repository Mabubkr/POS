import { test } from '@playwright/test';
import { login } from './helpers';

/**
 * نقطة بداية وكلاء Playwright (planner / generator):
 * global-setup ينشئ منشأة تجريبية جديدة ببيانات نموذجية، وهذا الاختبار يدخل بها كمالك
 * ويقف في الصفحة الرئيسية. أي سيناريو يولّده الوكيل يبدأ من هنا.
 * لا تضع هنا خطوات خاصة بميزة معيّنة.
 */
test.describe('بداية الوكلاء', () => {
  test('seed', async ({ page }) => {
    await login(page);
  });
});
