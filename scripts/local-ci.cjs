#!/usr/bin/env node
/**
 * الفحص المحلي: نفس خطوات .github/workflows/ci.yml على جهاز المطوّر (بلا دقائق GitHub Actions).
 *
 *   node scripts/local-ci.cjs                 كل شيء
 *   node scripts/local-ci.cjs --changed       ما يلزم فقط حسب الملفات المتغيرة عن origin/main (نفس قواعد CI)
 *   node scripts/local-ci.cjs --only=backend,e2e
 *   node scripts/local-ci.cjs --skip=live
 *   node scripts/local-ci.cjs --tests=admin-audit-support   اختبارات خادم محددة بدل الكل
 *   node scripts/local-ci.cjs --only=e2e --e2e=support-access  ملفات متصفح محددة بدل الكل
 *
 * المجموعات: backend (أنواع + بناء + اختبارات تكامل)، dashboard (أنواع + بناء ثابت)،
 * e2e (اختبارات المتصفح Playwright على اللوحة المبنية)، cashier (تحليل + اختبارات Flutter)،
 * live (الكاشير الحقيقي ضد الخادم: مزامنة وانقطاع وإغلاق وردية).
 *
 * المتطلبات: Node، وPostgres بقاعدة DATABASE_URL (من backend/.env)، وFlutter في PATH للكاشير،
 * ومتصفح Playwright (npx playwright install chromium). السجل الكامل لكل خطوة في .local-ci/.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const LOGS = path.join(ROOT, '.local-ci');
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v ?? true];
}));
const list = (v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : []);

// متغيرات الخادم من backend/.env (لا تستبدل ما هو مضبوط في البيئة)
function loadEnv(file) {
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}
const env = {
  ...loadEnv(path.join(ROOT, 'backend', '.env')),
  JWT_SECRET: 'local-ci-secret',
  DATA_KEY: 'local-ci-data-key',
  DEMO_PURGE_DAYS: '0',
  ...process.env,
};
if (!env.DATABASE_URL) {
  console.error('DATABASE_URL غير مضبوط: أضفه في backend/.env أو في البيئة');
  process.exit(2);
}

const GROUPS = {
  backend: [
    ['الخادم: Prisma (توليد + ترحيل)', 'backend', 'npx prisma generate && npx prisma migrate deploy'],
    ['الخادم: فحص الأنواع', 'backend', 'npx tsc --noEmit'],
    ['الخادم: البناء', 'backend', 'npm run build'],
    ['الخادم: اختبارات التكامل', 'backend', `node test/run.cjs ${list(args.tests).join(' ')}`.trim()],
  ],
  dashboard: [
    ['اللوحة: فحص الأنواع', 'dashboard', 'npx tsc --noEmit'],
    ['اللوحة: البناء الثابت', 'dashboard', 'npm run build:export', { STATIC_EXPORT: '1', NEXT_PUBLIC_SAME_ORIGIN: '1' }],
  ],
  e2e: [
    ['اختبارات المتصفح (Playwright)', 'dashboard', `npx playwright test ${list(args.e2e).join(' ')}`.trim()],
  ],
  cashier: [
    ['الكاشير: الحزم', 'cashier_app', 'flutter pub get'],
    ['الكاشير: التحليل', 'cashier_app', 'flutter analyze --no-fatal-infos'],
    ['الكاشير: الاختبارات', 'cashier_app', 'flutter test'],
  ],
  live: [
    ['الكاشير مع الخادم الحقيقي', 'backend', 'npm run test:live'],
  ],
};
// خطوات يحتاجها غيرها: اختبارات المتصفح تعمل على الخادم واللوحة المبنيين
const PREREQ = {
  e2e: [GROUPS.backend[0], GROUPS.backend[2], GROUPS.dashboard[1]],
  live: [GROUPS.backend[0]],
};

/** نفس قواعد وظيفة changes في ci.yml */
function changedGroups() {
  const r = spawnSync('git', ['diff', '--name-only', 'origin/main...HEAD'], { cwd: ROOT, encoding: 'utf8' });
  const w = spawnSync('git', ['diff', '--name-only', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) return Object.keys(GROUPS);
  const files = `${r.stdout}\n${w.stdout}`.split('\n').filter(Boolean);
  const srv = /^backend\/(src|prisma)\/|^backend\/package(-lock)?\.json/;
  const has = (re) => files.some((f) => re.test(f));
  return [
    has(/^backend\//) && 'backend',
    has(/^dashboard\//) && 'dashboard',
    (has(/^dashboard\//) || has(srv)) && 'e2e',
    has(/^cashier_app\//) && 'cashier',
    (has(/^cashier_app\//) || has(srv) || has(/^backend\/test\/live-cashier\.ts$/)) && 'live',
  ].filter(Boolean);
}

let groups = args.changed ? changedGroups() : list(args.only).length ? list(args.only) : Object.keys(GROUPS);
groups = groups.filter((g) => !list(args.skip).includes(g));
for (const g of groups) if (!GROUPS[g]) { console.error(`مجموعة غير معروفة: ${g}`); process.exit(2); }

const steps = [];
const add = (s) => { if (!steps.includes(s)) steps.push(s); };
for (const g of Object.keys(GROUPS)) {
  if (!groups.includes(g)) continue;
  for (const p of PREREQ[g] ?? []) add(p);
  for (const s of GROUPS[g]) add(s);
}

fs.mkdirSync(LOGS, { recursive: true });
console.log(`المجموعات: ${groups.join('، ') || '(لا شيء تغيّر)'}\n`);
const results = [];
const started = Date.now();
for (const [i, step] of steps.entries()) {
  const [name, dir, cmd, extra] = step;
  const t0 = Date.now();
  process.stdout.write(`▶ ${name} … `);
  const log = path.join(LOGS, `${String(i + 1).padStart(2, '0')}-${dir}.log`);
  const r = spawnSync(cmd, {
    cwd: path.join(ROOT, dir), shell: true, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024,
    env: { ...env, ...(extra ?? {}), FORCE_COLOR: '0', NO_COLOR: '1' },
  });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  fs.writeFileSync(log, `$ ${cmd}\n\n${out}`);
  const sec = Math.round((Date.now() - t0) / 1000);
  const ok = r.status === 0;
  results.push({ name, ok, sec, log: path.relative(ROOT, log) });
  console.log(ok ? `✔ (${sec} ث)` : `✖ (${sec} ث)`);
  if (!ok) {
    const tail = out.split(/\r?\n/).filter((l) => /✖|not ok|Error|error|fail|FAIL|expected|actual|›/.test(l)).slice(-25);
    console.log(tail.map((l) => `    ${l.trim().slice(0, 220)}`).join('\n'));
    console.log(`    السجل الكامل: ${path.relative(ROOT, log)}`);
    // خطوة أساسية فشلت: ما بعدها يعتمد عليها
    if (/البناء|Prisma|الحزم/.test(name)) { console.log('    توقف: خطوة أساسية فشلت'); break; }
  }
}
const min = Math.round((Date.now() - started) / 60000);
const failed = results.filter((r) => !r.ok);
const allRan = results.length === steps.length;
console.log(`\n${failed.length || !allRan ? '✖ فشل' : '✔ نجح'}: ${results.length - failed.length}/${steps.length} خطوة في ${min} دقيقة`);
fs.writeFileSync(path.join(LOGS, 'summary.json'), JSON.stringify({ at: new Date().toISOString(), groups, results }, null, 2));
process.exit(failed.length || !allRan ? 1 : 0);
