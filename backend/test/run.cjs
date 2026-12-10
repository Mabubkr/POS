// تشغيل الاختبارات: كل ملفات *.test.ts بمشغّل Node المدمج (بلا مكتبات إضافية)
const { readdirSync } = require('fs');
const { join } = require('path');
const { spawnSync } = require('child_process');
const only = process.argv[2];
const dir = __dirname;
const files = readdirSync(dir).filter((f) => f.endsWith('.test.ts') && (!only || f.includes(only))).map((f) => join(dir, f));
// --test-force-exit: ملف يترك مقبضًا مفتوحًا (مؤقت أو اتصال) كان يعلّق التشغيل كله بعد نجاح كل الاختبارات
//   (حدث في CI مرتين، وبقي الجوب ساعة). --test-timeout: اختبار عالق فعلًا يفشل باسمه بدل تعليق الجوب.
// timeout على العملية الأم شبكة أمان أخيرة: تفشل برسالة واضحة بدل الانتظار حتى حد GitHub.
const r = spawnSync(process.execPath, ['--require', 'ts-node/register/transpile-only', '--test', '--test-force-exit', '--test-timeout=600000', ...files], {
  stdio: 'inherit',
  timeout: 40 * 60 * 1000,
  killSignal: 'SIGKILL',
  // NODE_ENV=test يوقف المؤقتات الخلفية (طابور الهيئة والطلبات وعيّنات الموارد): ملفات الاختبار تعمل
  // متوازية على قاعدة واحدة، ومؤقت نسخة قد يعالج مستندات اختبار آخر في منتصفه
  env: { ...process.env, TS_NODE_PROJECT: join(dir, '..', 'tsconfig.json'), NODE_ENV: 'test' },
});
if (r.error && r.error.code === 'ETIMEDOUT') console.error('✖ انتهت مهلة تشغيل الاختبارات (40 دقيقة): ملف عالق أو مقبض مفتوح');
process.exit(r.status ?? 1);
