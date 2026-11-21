/**
 * اختبار الحمل (ح-01 إلى ح-06 في خطة الاختبار).
 *
 * يشغّل الخادم المبني (dist/main) في عملية مستقلة — كما على الاستضافة — ويولّد الحمل من هذه العملية:
 * أجهزة كاشير افتراضية تتصرف مثل تطبيق الكاشير تمامًا (دفع كل 15 ثانية بحد 100 طلب، سحب المنيو كل 5 دقائق).
 *
 *   npm run build && node -r ts-node/register/transpile-only test/load/load.ts [خيارات]
 *     --branches 500       عدد الفروع (جهاز لكل فرع)
 *     --cores 1            حصر الخادم في نواة واحدة (يحاكي خطة استضافة صغيرة)؛ 0 = كل الأنوية
 *     --phases peak,outage,menu,history,report   المراحل
 *     --perDay 500         طلبات اليوم للفرع في بيانات الشهر (مرحلة history)
 *     --days 30
 *     --seconds 60         مدة كل معدل في مرحلة الذروة
 *     --reuse              يستخدم منشأة حمل سابقة محفوظة بـ --keep (بياناتها التاريخية) بدل إنشاء جديدة
 *     --keep               لا تحذف منشأة الحمل في النهاية
 *
 * النتائج تُطبع وتُحفظ في test/load/results-<وقت>.json
 */
import 'reflect-metadata';
import { spawn, execSync, ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import { writeFileSync } from 'fs';
import { join } from 'path';
import { PrismaClient, Prisma } from '@prisma/client';
import { hashPassword, signJwt } from '../../src/auth/crypto';
import { hashToken } from '../../src/auth/device-auth.guard';
import { rollupPending } from '../../src/reports/rollup';
import { purgeCompany } from '../../src/platform/company-data';

const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : d;
};
const BRANCHES = Number(arg('branches', '500'));
const CORES = Number(arg('cores', '1'));
const PHASES = arg('phases', 'peak,outage,menu,history,report').split(',');
const PER_DAY = Number(arg('perDay', '500'));
const DAYS = Number(arg('days', '30'));
const KEEP = process.argv.includes('--keep');
const SECS = Number(arg('seconds', '60'));
const REUSE = process.argv.includes('--reuse');
const PORT = 4000 + Math.floor(Math.random() * 900);
const BASE = `http://127.0.0.1:${PORT}/api/v1`;
const win = process.platform === 'win32';

const prisma = new PrismaClient();
const results: Record<string, unknown> = { at: new Date().toISOString(), branches: BRANCHES, cores: CORES, machine: machine() };
/** معرّف مرتب زمنيًا (UUID v7) كما يولّده تطبيق الكاشير للطلبات وأسطرها ومدفوعاتها */
function uuid7() {
  const b = require('crypto').randomBytes(16) as Buffer;
  const ms = BigInt(Date.now());
  for (let i = 0; i < 6; i++) b[i] = Number((ms >> BigInt(8 * (5 - i))) & 0xffn);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** مهلة الدفع في تطبيق الكاشير (api_client.dart) */
const appTimeout = (n: number) => (10 + Math.floor(n / 2)) * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function machine() {
  const os = require('os');
  return { cpu: os.cpus()[0]?.model, logical: os.cpus().length, ramGb: Math.round(os.totalmem() / 1e9) };
}

// ───── قياس ─────

class Stats {
  lat: number[] = [];
  errors = 0;
  codes: Record<string, number> = {};
  add(ms: number, status: number) {
    this.lat.push(ms);
    if (status >= 300) {
      this.errors++;
      this.codes[status] = (this.codes[status] ?? 0) + 1;
    }
  }
  summary() {
    const a = [...this.lat].sort((x, y) => x - y);
    const q = (p: number) => (a.length ? Math.round(a[Math.min(a.length - 1, Math.floor(p * a.length))]) : 0);
    return { n: a.length, errors: this.errors, codes: this.codes, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1) };
  }
}

async function call(method: string, path: string, body: unknown, headers: Record<string, string>, st?: Stats, timeoutMs?: number) {
  const t = performance.now();
  let status = 0, j: any = null, bytes = 0;
  try {
    const r = await fetch(BASE + path, {
      method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
      ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
    });
    status = r.status;
    const txt = await r.text();
    bytes = txt.length;
    try { j = JSON.parse(txt); } catch { /* */ }
  } catch (e) {
    // انتهت مهلة الجهاز (كما في تطبيق الكاشير) = 598، وغيرها 599
    status = (e as Error)?.name === 'TimeoutError' ? 598 : 599;
  }
  const ms = performance.now() - t;
  st?.add(ms, status);
  return { status, j, ms, bytes };
}

/** وقت المعالج (ثوانٍ) والذاكرة لعملية الخادم ولعمليات قاعدة البيانات */
function cpu(pid: number) {
  if (!win) return { server: 0, db: 0, mem: 0 };
  const out = execSync(
    `powershell -NoProfile -Command "$s=Get-Process -Id ${pid}; $d=(Get-Process postgres -ErrorAction SilentlyContinue | ForEach-Object { $_.TotalProcessorTime.TotalSeconds } | Measure-Object -Sum).Sum; '{0}|{1}|{2}' -f $s.TotalProcessorTime.TotalSeconds, $d, $s.WorkingSet64"`,
  ).toString().trim().split('|');
  return { server: Number(out[0]), db: Number(out[1] || 0), mem: Math.round(Number(out[2]) / 1e6) };
}
async function measured<T>(pid: number, name: string, fn: () => Promise<T>) {
  const c0 = cpu(pid), t0 = Date.now();
  const r = await fn();
  const c1 = cpu(pid), sec = (Date.now() - t0) / 1000;
  const usage = { seconds: Math.round(sec), serverCpu: +((c1.server - c0.server) / sec).toFixed(2), dbCpu: +((c1.db - c0.db) / sec).toFixed(2), serverMemMb: c1.mem };
  console.log(`  ⏱ ${name}: ${JSON.stringify(usage)}`);
  return { r, usage };
}

// ───── المنشأة والأجهزة ─────

interface Dev { id: string; branchId: string; headers: Record<string, string>; shiftId: string; queue: unknown[]; seq: number }
interface World { companyId: string; userId: string; ownerToken: string; products: { id: string; price: number }[]; devices: Dev[] }

/** منشأة حمل محفوظة من تشغيل سابق: رموز أجهزة جديدة، ووردية جديدة لكل جهاز */
async function reuse(): Promise<World | null> {
  const co = await prisma.company.findFirst({ where: { name: { startsWith: 'حمل load' } }, orderBy: { createdAt: 'desc' }, select: { id: true } });
  if (!co) return null;
  const user = await prisma.user.findFirstOrThrow({ where: { companyId: co.id, email: { endsWith: '@load.local' } } });
  const products = (await prisma.product.findMany({ where: { companyId: co.id, isActive: true, parentId: null }, select: { id: true, price: true } }));
  const devs = await prisma.device.findMany({ where: { branch: { companyId: co.id } }, select: { id: true, branchId: true } });
  const devices: Dev[] = [];
  for (const d of devs) {
    const token = randomUUID();
    await prisma.device.update({ where: { id: d.id }, data: { apiTokenHash: hashToken(token) } });
    devices.push({ id: d.id, branchId: d.branchId, headers: { 'x-device-id': d.id, authorization: `Bearer ${token}` }, shiftId: randomUUID(), queue: [], seq: 5000 });
  }
  console.log(`  منشأة سابقة: ${devices.length} فرع`);
  return { companyId: co.id, userId: user.id, products, devices, ownerToken: signJwt({ sub: user.id, companyId: co.id, permissions: ['*'], tv: user.tokenVersion }) };
}

async function setup(): Promise<World> {
  const tag = `load${Date.now().toString(36)}`;
  const company = await prisma.company.create({ data: { name: `حمل ${tag}`, vatNumber: '300000000000003', zatcaMode: 'OFF' } });
  const role = await prisma.role.create({ data: { companyId: company.id, name: 'مالك', permissions: ['*'] } });
  const user = await prisma.user.create({ data: { companyId: company.id, roleId: role.id, name: 'مالك الحمل', email: `${tag}@load.local`, passwordHash: hashPassword('Load#12345') } });
  const cat = await prisma.category.create({ data: { companyId: company.id, name: 'مشروبات' } });
  const products: { id: string; price: number }[] = [];
  for (let i = 0; i < 40; i++) {
    const price = 900 + 100 * (i % 25);
    const p = await prisma.product.create({ data: { companyId: company.id, categoryId: cat.id, name: `صنف ${i + 1}`, price } });
    products.push({ id: p.id, price });
  }
  const branches = Array.from({ length: BRANCHES }, (_, i) => ({ id: randomUUID(), companyId: company.id, name: `فرع ${i + 1}`, code: `L${i}${tag}`.slice(0, 20).toUpperCase() }));
  await prisma.branch.createMany({ data: branches });
  await prisma.userBranch.createMany({ data: branches.map((b) => ({ userId: user.id, branchId: b.id })) });
  const devices: Dev[] = [];
  const rows = branches.map((b) => {
    const token = randomUUID(), id = randomUUID();
    devices.push({ id, branchId: b.id, headers: { 'x-device-id': id, authorization: `Bearer ${token}` }, shiftId: randomUUID(), queue: [], seq: 0 });
    return { id, branchId: b.id, type: 'CASHIER' as const, name: 'كاشير 1', number: 1, apiTokenHash: hashToken(token) };
  });
  await prisma.device.createMany({ data: rows });
  return {
    companyId: company.id, userId: user.id, products, devices,
    ownerToken: signJwt({ sub: user.id, companyId: company.id, permissions: ['*'], tv: user.tokenVersion }),
  };
}

function order(w: World, d: Dev, at = new Date()) {
  const n = 1 + Math.floor(Math.random() * 3);
  const items = Array.from({ length: n }, () => {
    const p = w.products[Math.floor(Math.random() * w.products.length)];
    const qty = Math.random() < 0.8 ? 1 : 2;
    const gross = p.price * qty;
    return { id: uuid7(), productId: p.id, nameSnapshot: 'صنف', quantity: qty, unitPrice: p.price, taxRateBp: 1500, lineTotal: Math.round(gross / 1.15), gross };
  });
  const gross = items.reduce((s, i) => s + i.gross, 0);
  const subtotal = items.reduce((s, i) => s + i.lineTotal, 0);
  const iso = at.toISOString();
  return {
    id: uuid7(), shiftId: d.shiftId, userId: w.userId, orderNumber: ++d.seq, type: 'TAKEAWAY', status: 'PAID',
    subtotal, discount: 0, vatAmount: gross - subtotal, total: gross, createdAt: iso, paidAt: iso,
    items: items.map(({ gross: _g, ...i }) => i),
    payments: [{ id: uuid7(), method: Math.random() < 0.7 ? 'CARD' : 'CASH', amount: gross, createdAt: iso }],
  };
}

/** يفتح وردية لكل جهاز (أول دفع من كل جهاز) */
async function openShifts(w: World) {
  const st = new Stats();
  const at = new Date(Date.now() - 60_000).toISOString();
  await pool(w.devices, 50, (d) => call('POST', '/sync/push', { shifts: [{ id: d.shiftId, userId: w.userId, openedAt: at, openingCash: 0 }], orders: [] }, d.headers, st));
  return st.summary();
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<unknown>) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

// ───── ح-01: ذروة البيع ─────

/**
 * كل جهاز يدفع كل [interval] (مع إزاحة عشوائية) ما تراكم عنده، بحد 100 كما في التطبيق.
 * الطلبات تتولّد بمعدل [rate] طلب/ث موزعة على الأجهزة عشوائيًا. يُقاس زمن كل دفع وزمن وصول كل طلب.
 */
async function runDevices(w: World, opts: { rate: number; seconds: number; interval?: number; devices?: Dev[]; menuEvery?: number }) {
  const devices = opts.devices ?? w.devices;
  const interval = (opts.interval ?? 15) * 1000;
  const push = new Stats(), menu = new Stats(), delivered = new Stats();
  const born = new Map<string, number>();
  let stop = false, made = 0;
  const end = Date.now() + opts.seconds * 1000;
  const gen = (async () => {
    const t0 = Date.now();
    while (Date.now() < end) {
      const due = Math.floor(((Date.now() - t0) / 1000) * opts.rate);
      while (made < due) {
        const d = devices[Math.floor(Math.random() * devices.length)];
        const o = order(w, d);
        born.set(o.id, Date.now());
        d.queue.push(o);
        made++;
      }
      await sleep(20);
    }
  })();
  const loops = devices.map(async (d) => {
    await sleep(Math.random() * interval);
    let nextMenu = Date.now() + Math.random() * (opts.menuEvery ?? 300) * 1000;
    while (!stop) {
      const batch = d.queue.splice(0, 100);
      const r = await call('POST', '/sync/push', { shifts: [], orders: batch, pendingTotal: batch.length + d.queue.length }, d.headers, push, appTimeout(batch.length));
      if (r.status >= 300) d.queue.unshift(...batch);
      else for (const o of batch as { id: string }[]) delivered.add(Date.now() - (born.get(o.id) ?? Date.now()), 200);
      if (Date.now() > nextMenu) {
        await call('GET', '/sync/menu', undefined, d.headers, menu);
        nextMenu = Date.now() + (opts.menuEvery ?? 300) * 1000;
      }
      await sleep(interval);
    }
  });
  await gen;
  // مهلة لتصريف آخر الطلبات
  const drainUntil = Date.now() + interval * 3;
  while (devices.some((d) => d.queue.length) && Date.now() < drainUntil) await sleep(200);
  stop = true;
  await Promise.all(loops);
  const left = devices.reduce((s, d) => s + d.queue.length, 0);
  return { ordersMade: made, ordersLeft: left, push: push.summary(), orderDelivery: delivered.summary(), menu: menu.summary() };
}

// ───── ح-02: عودة فروع من انقطاع ─────

async function outage(w: World, pid: number) {
  const down = w.devices.slice(0, Math.min(100, w.devices.length));
  const rest = w.devices.slice(down.length);
  const perBranch = 300; // نحو 4 ساعات بيع
  const at0 = Date.now() - 4 * 3600_000;
  for (const d of down) {
    for (let i = 0; i < perBranch; i++) d.queue.push(order(w, d, new Date(at0 + (i * 4 * 3600_000) / perBranch)));
  }
  const total = down.length * perBranch;
  const t0 = Date.now();
  const st = new Stats();
  // الفروع العائدة: دفعة كل 15 ث بحد 100 — مع ذروة البيع في بقية الفروع
  const live = runDevices(w, { rate: 10, seconds: 120, devices: rest.length ? rest : undefined });
  let drained = 0;
  await Promise.all(down.map(async (d) => {
    await sleep(Math.random() * 3000);
    while (d.queue.length) {
      const batch = d.queue.splice(0, 100);
      const r = await call('POST', '/sync/push', { shifts: [], orders: batch, pendingTotal: batch.length + d.queue.length }, d.headers, st, appTimeout(batch.length));
      if (r.status >= 300) d.queue.unshift(...batch);
      else drained += batch.length;
      if (d.queue.length) await sleep(15_000);
    }
  }));
  const drainSeconds = Math.round((Date.now() - t0) / 1000);
  const liveRes = await live;
  return { branches: down.length, backlogOrders: total, delivered: drained, drainSeconds, backlogPush: st.summary(), otherBranchesDuring: liveRes };
}

// ───── ح-04: نشر تغيير المنيو ─────

async function menuBurst(w: World) {
  await prisma.product.update({ where: { id: w.products[0].id }, data: { price: { increment: 100 } } });
  const st = new Stats();
  const t0 = Date.now();
  let bytes = 0;
  await Promise.all(w.devices.map(async (d) => {
    const r = await call('GET', '/sync/menu', undefined, d.headers, st);
    bytes = r.bytes;
  }));
  return { allDevicesAtOnceSeconds: +((Date.now() - t0) / 1000).toFixed(1), menuKb: Math.round(bytes / 1024), pull: st.summary() };
}

// ───── ح-03 و ح-06: شهر من البيانات والتقارير ─────

async function history(w: World) {
  const t0 = Date.now();
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const prods = w.products.map((p) => p.id);
  const prices = w.products.map((p) => p.price);
  let orders = 0;
  for (let day = DAYS; day >= 1; day--) {
    const date = new Date(today.getTime() - day * 86400_000);
    const ds = date.toISOString().slice(0, 10);
    // على دفعات من الفروع (ذاكرة أقل لكل أمر)
    for (let i = 0; i < w.devices.length; i += 50) {
      const devs = w.devices.slice(i, i + 50);
      const vals = Prisma.join(devs.map((d) => Prisma.sql`(${d.branchId}::uuid, ${d.id}::uuid)`));
      await prisma.$executeRaw`
        WITH dv(b, dev) AS (VALUES ${vals}),
        g AS (
          SELECT gen_random_uuid() AS id, dv.b, dv.dev, n,
            (${prods}::uuid[])[k] AS pid, (${prices}::int[])[k] AS price,
            ${ds}::timestamp + interval '6 hours' + (n * interval '1 second' * (64800.0 / ${PER_DAY}::int)) AS ts
          FROM dv, generate_series(1, ${PER_DAY}::int) n, LATERAL (SELECT 1 + floor(random() * ${prods.length}::int + n * 0)::int AS k) r
        ),
        o AS (
          INSERT INTO "Order" (id, "companyId", "branchId", "deviceId", "userId", "orderNumber", type, status, subtotal, discount, "vatAmount", total,
            "createdAt", "paidAt", "syncedAt", "businessDate", "postedAt")
          SELECT id, ${w.companyId}::uuid, b, dev, ${w.userId}::uuid, n, 'TAKEAWAY', 'PAID', round(price / 1.15)::int, 0, price - round(price / 1.15)::int, price,
            ts, ts, ts, ${ds}::date, ts
          FROM g RETURNING id
        ),
        it AS (
          INSERT INTO "OrderItem" (id, "orderId", "productId", "nameSnapshot", quantity, "unitPrice", "taxRateBp", "lineTotal")
          SELECT gen_random_uuid(), g.id, g.pid, 'صنف', 1, g.price, 1500, round(g.price / 1.15)::int FROM g JOIN o ON o.id = g.id
        )
        INSERT INTO "Payment" (id, "orderId", method, amount, "createdAt")
        SELECT gen_random_uuid(), g.id, (CASE WHEN random() < 0.7 THEN 'CARD' ELSE 'CASH' END)::"PaymentMethod", g.price, g.ts FROM g JOIN o ON o.id = g.id`;
      orders += devs.length * PER_DAY;
    }
    await prisma.businessDay.createMany({
      data: w.devices.map((d) => ({ companyId: w.companyId, branchId: d.branchId, date, status: 'CLOSED', closedAt: new Date(date.getTime() + 86400_000) })),
      skipDuplicates: true,
    });
    process.stdout.write(`\r  بيانات: يوم ${DAYS - day + 1}/${DAYS} — ${orders.toLocaleString()} طلب`);
  }
  console.log('');
  const insertSeconds = Math.round((Date.now() - t0) / 1000);
  const r0 = Date.now();
  let rolled = 0, n;
  while ((n = await rollupPending(prisma, 5000)) > 0) rolled += n;
  const rollupSeconds = Math.round((Date.now() - r0) / 1000);
  const size = await prisma.$queryRaw<{ db: bigint; orders: bigint }[]>`SELECT pg_database_size(current_database()) AS db, pg_total_relation_size('"Order"') AS orders`;
  return { orders, days: DAYS, perBranchPerDay: PER_DAY, insertSeconds, rolledDays: rolled, rollupSeconds, dbMb: Number(size[0].db) / 1e6 | 0, orderTableMb: Number(size[0].orders) / 1e6 | 0 };
}

async function reports(w: World) {
  const H = { authorization: `Bearer ${w.ownerToken}` };
  const today = new Date();
  const from = new Date(today.getTime() - DAYS * 86400_000).toISOString().slice(0, 10);
  const to = today.toISOString().slice(0, 10);
  const out: Record<string, unknown> = {};
  // التقارير الأكثر استخدامًا، لكل الفروع لشهر — بعضها والفروع تبيع (ذروة) في الوقت نفسه
  const ids = ['01', '02', '03', '04', '10', '11', '13', '14', '05'];
  for (const id of ids) {
    const r = await call('GET', `/admin/report-center/${id}?from=${from}&to=${to}`, undefined, H);
    const rows = Array.isArray(r.j?.rows) ? r.j.rows.length : undefined;
    out[id] = { seconds: +(r.ms / 1000).toFixed(2), status: r.status, rows, kb: Math.round(r.bytes / 1024), ...(r.status >= 300 ? { error: String(r.j?.message ?? '').slice(0, 120) } : {}) };
    console.log(`  تقرير ${id}: ${JSON.stringify(out[id])}`);
  }
  return out;
}

async function reportsUnderLoad(w: World) {
  const H = { authorization: `Bearer ${w.ownerToken}` };
  const from = new Date(Date.now() - DAYS * 86400_000).toISOString().slice(0, 10);
  const to = new Date().toISOString().slice(0, 10);
  const live = runDevices(w, { rate: 10, seconds: 90 });
  await sleep(15_000);
  const rep = new Stats();
  // 5 مديرين يفتحون تقارير شهرية معًا، مرتين
  for (let k = 0; k < 2; k++) {
    await Promise.all(['01', '02', '13', '03', '10'].map((id) => call('GET', `/admin/report-center/${id}?from=${from}&to=${to}`, undefined, H, rep)));
  }
  return { reports: rep.summary(), salesDuring: await live };
}

// ───── التشغيل ─────

async function main() {
  console.log(`اختبار الحمل: ${BRANCHES} فرع، الخادم على ${CORES || 'كل'} نواة، المراحل ${PHASES.join('،')}`);
  const server: ChildProcess = spawn(process.execPath, [join(__dirname, '..', '..', 'dist', 'main.js')], {
    cwd: join(__dirname, '..', '..'), env: { ...process.env, PORT: String(PORT), NODE_ENV: 'development' }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  server.stdout?.on('data', (b) => { if (/error/i.test(String(b))) process.stderr.write(b); });
  let up = false;
  server.on('exit', () => { if (!up) { console.error('الخادم توقف قبل أن يبدأ'); process.exit(1); } });
  for (let i = 0; i < 120 && !up; i++) {
    up = (await call('GET', '/health', undefined, {})).status === 200;
    if (!up) await sleep(500);
  }
  if (!up) throw new Error('الخادم لم يبدأ');
  if (CORES > 0 && win) execSync(`powershell -NoProfile -Command "(Get-Process -Id ${server.pid}).ProcessorAffinity = ${(1 << CORES) - 1}"`);
  const pid = server.pid!;
  let w: World | undefined;
  try {
    // بقايا تشغيل سابق انقطع قبل أن يحذف منشأته
    if (!REUSE) for (const c of await prisma.company.findMany({ where: { name: { startsWith: 'حمل load' } }, select: { id: true, name: true } })) {
      console.log(`  حذف بقايا ${c.name}…`);
      await purgeCompany(prisma as never, c.id);
    }
    const s0 = Date.now();
    w = (REUSE ? await reuse() : null) ?? await setup();
    results.setup = { seconds: Math.round((Date.now() - s0) / 1000), openShifts: await openShifts(w) };
    console.log('  التجهيز:', JSON.stringify(results.setup));

    for (const phase of PHASES) {
      if (phase === 'peak') {
        // معدلات متصاعدة: 10 طلب/ث ≈ ذروة 500 فرع بـ72 طلبًا في الساعة لكل فرع
        const peak: Record<string, unknown> = {};
        for (const rate of [10, 25, 50, 100]) {
          console.log(`ح-01 ذروة ${rate} طلب/ث…`);
          const { r, usage } = await measured(pid, `ذروة ${rate}`, () => runDevices(w!, { rate, seconds: SECS }));
          peak[`${rate}/s`] = { ...r, usage };
          console.log('  ', JSON.stringify({ push: r.push, delivery: r.orderDelivery, left: r.ordersLeft }));
          if (r.push.p95 > 5000 || r.push.errors > r.push.n * 0.05) break;
        }
        // ضغط مضاعف: الأجهزة تدفع كل 3 ث (مثل تطبيق يدفع بعد كل بيع)
        console.log('ح-01 كل جهاز يدفع بعد كل بيع تقريبًا (كل 3 ث)، 25 طلب/ث…');
        const { r, usage } = await measured(pid, 'دفع متكرر', () => runDevices(w!, { rate: 25, seconds: SECS, interval: 3 }));
        peak['25/s every 3s'] = { ...r, usage };
        console.log('  ', JSON.stringify({ push: r.push, delivery: r.orderDelivery }));
        results.peak = peak;
      }
      if (phase === 'outage') {
        console.log('ح-02 عودة 100 فرع من انقطاع 4 ساعات…');
        const { r, usage } = await measured(pid, 'انقطاع', () => outage(w!, pid));
        results.outage = { ...r, usage };
        console.log('  ', JSON.stringify({ drainSeconds: r.drainSeconds, delivered: r.delivered, backlog: r.backlogPush, others: r.otherBranchesDuring.push }));
      }
      if (phase === 'menu') {
        console.log('ح-04 كل الأجهزة تسحب المنيو معًا بعد تعديل…');
        results.menu = await menuBurst(w);
        console.log('  ', JSON.stringify(results.menu));
      }
      if (phase === 'history') {
        console.log(`ح-03/ح-06 بيانات ${DAYS} يومًا × ${PER_DAY} طلب لكل فرع…`);
        results.history = await history(w);
        console.log('  ', JSON.stringify(results.history));
      }
      if (phase === 'report') {
        console.log('ح-03 تقارير شهر لكل الفروع…');
        results.reports = await reports(w);
        console.log('ح-03 تقارير والفروع تبيع…');
        const { r, usage } = await measured(pid, 'تقارير مع بيع', () => reportsUnderLoad(w!));
        results.reportsUnderLoad = { ...r, usage };
        console.log('  ', JSON.stringify({ reports: r.reports, push: r.salesDuring.push }));
      }
    }
  } finally {
    const file = join(__dirname, `results-${Date.now()}.json`);
    writeFileSync(file, JSON.stringify(results, null, 2));
    console.log(`النتائج: ${file}`);
    if (w && !KEEP) {
      console.log('حذف منشأة الحمل…');
      await purgeCompany(prisma as never, w.companyId).catch((e) => console.error('purge', e.message));
    }
    server.kill();
    await prisma.$disconnect();
  }
}

main().then(() => process.exit(0), (e) => {
  console.error(e);
  process.exit(1);
});
