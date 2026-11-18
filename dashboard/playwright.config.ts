import { defineConfig } from '@playwright/test';
import { resolve } from 'path';

/**
 * ع7 — اختبارات لوحة التحكم من المتصفح (Playwright):
 * تشغّل الخادم المبني (backend/dist) وهو يخدم اللوحة الثابتة (dashboard/out) على منفذ مستقل،
 * وتسجّل شركة تجريبية جديدة لكل تشغيل، ثم تمرّ على الشاشات كما يستعملها المدير.
 * المتطلبات: npm run build في backend، و STATIC_EXPORT=1 NEXT_PUBLIC_SAME_ORIGIN=1 npm run build:export هنا،
 * وقاعدة بيانات (DATABASE_URL) عليها آخر الترحيلات. على جهاز يشغّل next start: ابنِ بـ NEXT_DIST_DIR=.next-e2e
 * وشغّل الاختبارات بنفس المتغير.
 */
export const E2E_PORT = Number(process.env.E2E_PORT ?? 3300);

export default defineConfig({
  testDir: './e2e',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  // الشاشات تعمل على شركة واحدة: تشغيل متتابع أوضح وأثبت
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  globalSetup: './e2e/global-setup.ts',
  use: {
    baseURL: `http://127.0.0.1:${E2E_PORT}`,
    locale: 'ar-SA',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'node dist/main.js',
    cwd: resolve(__dirname, '..', 'backend'),
    url: `http://127.0.0.1:${E2E_PORT}/api/v1/health`,
    reuseExistingServer: false,
    timeout: 90_000,
    stdout: 'ignore',
    // مجلد اللوحة المبنية: out افتراضيًا، أو مجلد NEXT_DIST_DIR إن بُنيت فيه (البناء الثابت يخرج إليه)
    env: { PORT: String(E2E_PORT), DASHBOARD_DIR: resolve(__dirname, process.env.NEXT_DIST_DIR ?? 'out'), DEMO_ENABLED: '1' },
  },
});
