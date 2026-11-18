import { request } from '@playwright/test';
import { writeFileSync } from 'fs';
import { join } from 'path';
import { E2E_PORT } from '../playwright.config';

/**
 * شركة جديدة لكل تشغيل من رابط النسخة التجريبية (نفس طريق العميل)، مع بيانات القهوة النموذجية:
 * فروع وأجهزة ومنيو وطلبات. ننتظر اكتمال التجهيز ثم نحفظ بيانات الدخول للاختبارات.
 */
export default async function globalSetup() {
  const base = `http://127.0.0.1:${E2E_PORT}/api/v1`;
  const tag = Date.now().toString(36);
  const account = { tag, email: `e2e.${tag}@test.local`, password: 'E2e#Pass2026', company: `شركة اختبار ${tag}` };
  const api = await request.newContext();
  const r = await api.post(`${base}/public/demo`, {
    data: {
      companyName: account.company, fullName: 'مدير الاختبار', phone: '0500000000',
      email: account.email, password: account.password, consent: true, openedAt: Date.now() - 5000,
    },
  });
  if (!r.ok()) throw new Error(`تسجيل الشركة التجريبية: ${r.status()} ${await r.text()}`);
  const { token } = (await r.json()) as { token: string };
  const deadline = Date.now() + 180_000;
  for (;;) {
    const s = await api.get(`${base}/demo/status`, { headers: { authorization: `Bearer ${token}` } });
    const { seedState } = (await s.json()) as { seedState?: string };
    if (seedState === 'READY') break;
    if (seedState === 'FAILED') throw new Error('فشل تجهيز بيانات الشركة التجريبية');
    if (Date.now() > deadline) throw new Error('تجهيز بيانات الشركة التجريبية تجاوز 3 دقائق');
    await new Promise((ok) => setTimeout(ok, 1000));
  }
  await api.dispose();
  writeFileSync(join(__dirname, '.account.json'), JSON.stringify({ ...account, token }));
}
