// تشغيل الاختبارات: كل ملفات *.test.ts بمشغّل Node المدمج (بلا مكتبات إضافية)
const { readdirSync } = require('fs');
const { join } = require('path');
const { spawnSync } = require('child_process');
const only = process.argv[2];
const dir = __dirname;
const files = readdirSync(dir).filter((f) => f.endsWith('.test.ts') && (!only || f.includes(only))).map((f) => join(dir, f));
const r = spawnSync(process.execPath, ['--require', 'ts-node/register/transpile-only', '--test', ...files], {
  stdio: 'inherit',
  // NODE_ENV=test يوقف المؤقتات الخلفية (طابور الهيئة والطلبات وعيّنات الموارد): ملفات الاختبار تعمل
  // متوازية على قاعدة واحدة، ومؤقت نسخة قد يعالج مستندات اختبار آخر في منتصفه
  env: { ...process.env, TS_NODE_PROJECT: join(dir, '..', 'tsconfig.json'), NODE_ENV: 'test' },
});
process.exit(r.status ?? 1);
