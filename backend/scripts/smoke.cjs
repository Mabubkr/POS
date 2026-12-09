#!/usr/bin/env node
/**
 * اختبار دخان بعد النشر: يتأكد أن الخادم حي وأن الحماية الأساسية تعمل. لا يكتب أي بيانات.
 *   node scripts/smoke.cjs https://<host>/api/v1
 * اختياري: EXPECT_COMMIT للتأكد أن النسخة الحية هي المطلوبة، و SMOKE_EMAIL و SMOKE_PASSWORD (من البيئة، لا تُحفظ) لفحص تسجيل الدخول وقراءة الفروع.
 * يخرج برمز 1 عند أي فشل حتى يوقف خط النشر.
 */
const base = (process.argv[2] || process.env.SMOKE_BASE || 'http://localhost:3000/api/v1').replace(/\/$/, '');
let failed = 0;

async function step(name, fn) {
  const t = Date.now();
  try {
    await fn();
    console.log(`✔ ${name} (${Date.now() - t}ms)`);
  } catch (e) {
    failed++;
    console.log(`✖ ${name}: ${e.message}`);
  }
}
const ok = (c, m) => { if (!c) throw new Error(m); };
async function req(method, path, body, headers = {}) {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  let j = null;
  try { j = await r.json(); } catch { /* بلا جسم */ }
  return { s: r.status, j };
}

(async () => {
  console.log(`فحص ${base}`);
  await step('الصحة: 200 وقاعدة البيانات تردّ', async () => {
    const r = await req('GET', '/health');
    ok(r.s === 200 && r.j && r.j.status === 'ok', `status ${r.s}`);
    const skew = Math.abs(Date.now() - new Date(r.j.time).getTime());
    ok(skew < 5 * 60_000, `ساعة الخادم تختلف ${Math.round(skew / 1000)} ثانية`);
    if (process.env.EXPECT_COMMIT) ok(r.j.commit === process.env.EXPECT_COMMIT, `النسخة الحية ${r.j.commit} وليست ${process.env.EXPECT_COMMIT}`);
  });
  await step('نقطة محمية بلا رمز: 401', async () => {
    const r = await req('GET', '/admin/branches');
    ok(r.s === 401, `status ${r.s}`);
  });
  await step('مزامنة بلا جهاز مسجّل: مرفوضة (ليست 500)', async () => {
    const r = await req('POST', '/sync/push', { shifts: [], orders: [] });
    ok([400, 401, 403].includes(r.s), `status ${r.s}`);
  });
  await step('دخول ببيانات خاطئة: 401 (ليست 500)', async () => {
    const r = await req('POST', '/auth/login', { email: 'smoke-nobody@example.invalid', password: 'wrong-password-123' });
    ok([400, 401, 403, 429].includes(r.s), `status ${r.s}`);
  });
  if (process.env.SMOKE_EMAIL && process.env.SMOKE_PASSWORD) {
    let token;
    await step('دخول حساب الفحص ثم قراءة الفروع', async () => {
      const l = await req('POST', '/auth/login', { email: process.env.SMOKE_EMAIL, password: process.env.SMOKE_PASSWORD });
      ok(l.s === 200 && l.j.token, `login status ${l.s}`);
      token = l.j.token;
      const b = await req('GET', '/admin/branches', undefined, { authorization: `Bearer ${token}` });
      ok(b.s === 200 && Array.isArray(b.j), `branches status ${b.s}`);
    });
  } else {
    console.log('… تخطّي فحص الدخول (لا SMOKE_EMAIL/SMOKE_PASSWORD)');
  }
  console.log(failed ? `\nفشل ${failed}` : '\nكل الفحوص نجحت');
  process.exit(failed ? 1 : 0);
})();
