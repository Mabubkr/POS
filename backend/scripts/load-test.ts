/**
 * اختبار حمل (ع5): N فرعًا بجهاز كاشير لكل فرع يضغطون خادمًا يعمل فعلًا، بمعدلات ذروة درايف ثرو.
 *
 *   حمل الذروة لكل فرع: 90 طلبًا في الساعة، ومزامنة كل 15 ثانية من كل جهاز، وسحب المنيو كل 5 دقائق.
 *   مراحل: 1× ثم 2× ثم 4× (كأن الفروع 500 ثم 1000 ثم 2000)، لكل مرحلة STAGE_S ثانية.
 *
 * يقيس من جهة العميل: النجاح وزمن الاستجابة (p50/p95/p99) لكل نوع، ومن جهة الخادم (لوحة موارد الخادم):
 * المعالج والذاكرة، وطابور ما بعد المزامنة وطابور الهيئة في نهاية كل مرحلة.
 *
 * التشغيل (خادم على المنفذ 3200 بنفس قاعدة البيانات):
 *   npx ts-node --transpile-only scripts/load-test.ts            (500 فرع)
 *   BRANCHES=100 STAGE_S=60 BASE=http://127.0.0.1:3200/api/v1 npx ts-node ...
 * يُنشئ منشأة اختبار ويحذفها في النهاية (KEEP=1 لإبقائها).
 */
import { randomUUID } from 'crypto';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { PrismaClient } from '@prisma/client';
import { hashToken } from '../src/auth/device-auth.guard';
import { signJwt } from '../src/auth/crypto';
import { purgeCompany } from '../src/platform/company-data';

// نفس متغيرات الخادم (.env): قاعدة البيانات وسر الرموز
const envFile = join(__dirname, '..', '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

const BASE = process.env.BASE ?? 'http://127.0.0.1:3200/api/v1';
const BRANCHES = Number(process.env.BRANCHES ?? 500);
const STAGE_S = Number(process.env.STAGE_S ?? 90);
const MULTS = (process.env.STAGES ?? '1,2,4').split(',').map(Number);
const ORDERS_PER_HOUR = 90;
const MAX_INFLIGHT = 3000;

const prisma = new PrismaClient();
type Kind = 'order' | 'sync' | 'menu';

interface Dev { id: string; branchId: string; token: string; shiftId: string; seq: number }

const pctl = (a: number[], p: number) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]);
};

async function setup() {
  const tag = `load-${Date.now().toString(36)}`;
  const company = await prisma.company.create({ data: { name: `اختبار حمل ${tag}`, vatNumber: '300000000000003', zatcaMode: 'SIMULATION' } });
  const role = await prisma.role.create({ data: { companyId: company.id, name: 'مالك', permissions: ['*'] } });
  const owner = await prisma.user.create({ data: { companyId: company.id, roleId: role.id, name: 'مالك الاختبار' } });
  const cat = await prisma.category.create({ data: { companyId: company.id, name: 'قهوة' } });
  const products = await Promise.all(
    Array.from({ length: 12 }, (_, i) => prisma.product.create({ data: { companyId: company.id, categoryId: cat.id, name: `صنف ${i + 1}`, price: 900 + i * 100 } })),
  );
  const branches = Array.from({ length: BRANCHES }, (_, i) => ({ id: randomUUID(), companyId: company.id, name: `فرع ${i + 1}`, code: `L${i + 1}` }));
  await prisma.branch.createMany({ data: branches });
  await prisma.userBranch.createMany({ data: branches.map((b) => ({ userId: owner.id, branchId: b.id })) });
  const devs: Dev[] = branches.map((b) => ({ id: randomUUID(), branchId: b.id, token: randomUUID(), shiftId: randomUUID(), seq: 0 }));
  await prisma.device.createMany({ data: devs.map((d, i) => ({ id: d.id, branchId: d.branchId, type: 'CASHIER' as const, name: `كاشير ${i + 1}`, apiTokenHash: hashToken(d.token) })) });
  // وردية مفتوحة لكل جهاز (كما يرسلها الكاشير)
  for (let i = 0; i < devs.length; i += 50) {
    await Promise.all(devs.slice(i, i + 50).map((d) => req(d, '/sync/push', { shifts: [{ id: d.shiftId, userId: owner.id, openedAt: new Date().toISOString(), openingCash: 0 }], orders: [] })));
  }
  return { company, owner, products, devs };
}

const headers = (d: Dev) => ({ 'content-type': 'application/json', 'x-device-id': d.id, authorization: `Bearer ${d.token}` });
async function req(d: Dev, path: string, body?: unknown) {
  const r = await fetch(BASE + path, { method: body ? 'POST' : 'GET', headers: headers(d), body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { ok: r.ok, status: r.status, text };
}

function order(d: Dev, ownerId: string, products: { id: string; price: number; name: string }[]) {
  const n = 1 + Math.floor(Math.random() * 3);
  const items = Array.from({ length: n }, () => {
    const p = products[Math.floor(Math.random() * products.length)];
    const q = 1 + Math.floor(Math.random() * 2);
    const gross = p.price * q;
    return { id: randomUUID(), productId: p.id, nameSnapshot: p.name, quantity: q, unitPrice: p.price, taxRateBp: 1500, lineTotal: Math.round(gross / 1.15), gross };
  });
  const total = items.reduce((t, i) => t + i.gross, 0);
  const subtotal = items.reduce((t, i) => t + i.lineTotal, 0);
  const at = new Date().toISOString();
  return {
    id: randomUUID(), shiftId: d.shiftId, userId: ownerId, orderNumber: ++d.seq, type: 'DRIVE_THRU', status: 'PAID',
    subtotal, discount: 0, vatAmount: total - subtotal, total, createdAt: at, paidAt: at,
    items: items.map(({ gross: _g, ...i }) => i),
    payments: [{ id: randomUUID(), method: 'CARD', amount: total, createdAt: at }],
  };
}

async function serverSnapshot(token: string | null) {
  const [q] = await prisma.$queryRaw<{ post: number; zatca: number }[]>`
    SELECT (SELECT COUNT(*)::int FROM "Order" WHERE "postedAt" IS NULL) AS post,
           (SELECT COUNT(*)::int FROM "ZatcaDocument" WHERE status = 'PENDING') AS zatca`;
  let res: { points: { cpu: number; memMb: number }[]; limits: { cpuCores: number; memoryMb: number } } | null = null;
  if (token) {
    const r = await fetch(`${BASE}/platform/resources?range=1h`, { headers: { authorization: `Bearer ${token}` } });
    if (r.ok) res = await r.json();
  }
  return { postBacklog: q.post, zatcaPending: q.zatca, resources: res };
}

async function stage(mult: number, ctx: Awaited<ReturnType<typeof setup>>, token: string | null) {
  const rates: Record<Kind, number> = {
    order: (BRANCHES * ORDERS_PER_HOUR * mult) / 3600,
    sync: (BRANCHES * mult) / 15,
    menu: (BRANCHES * mult) / 300,
  };
  const lat: Record<Kind, number[]> = { order: [], sync: [], menu: [] };
  const fail: Record<Kind, number> = { order: 0, sync: 0, menu: 0 };
  const sent: Record<Kind, number> = { order: 0, sync: 0, menu: 0 };
  const errors = new Map<string, number>();
  let inflight = 0;
  let dropped = 0;
  const acc: Record<Kind, number> = { order: 0, sync: 0, menu: 0 };
  const startCpuAt = Date.now();
  const tasks: Promise<void>[] = [];
  const fire = (k: Kind) => {
    if (inflight >= MAX_INFLIGHT) { dropped++; return; }
    const d = ctx.devs[Math.floor(Math.random() * ctx.devs.length)];
    const t0 = performance.now();
    inflight++;
    sent[k]++;
    const p = (k === 'menu' ? req(d, '/sync/menu')
      : req(d, '/sync/push', { shifts: [], orders: k === 'order' ? [order(d, ctx.owner.id, ctx.products)] : [] }))
      .then((r) => {
        lat[k].push(performance.now() - t0);
        const rejected = k === 'order' && r.ok && r.text.includes('"rejected"');
        if (!r.ok || rejected) {
          fail[k]++;
          const key = `${k} ${r.status} ${r.text.slice(0, 80)}`;
          errors.set(key, (errors.get(key) ?? 0) + 1);
        }
      })
      .catch((e) => { fail[k]++; const key = `${k} ${(e as Error).message}`; errors.set(key, (errors.get(key) ?? 0) + 1); })
      .finally(() => { inflight--; });
    tasks.push(p);
  };
  const tickMs = 50;
  const end = Date.now() + STAGE_S * 1000;
  while (Date.now() < end) {
    for (const k of Object.keys(rates) as Kind[]) {
      acc[k] += (rates[k] * tickMs) / 1000;
      while (acc[k] >= 1) { acc[k]--; fire(k); }
    }
    await new Promise((r) => setTimeout(r, tickMs));
  }
  await Promise.all(tasks);
  const wall = (Date.now() - startCpuAt) / 1000;
  // ننتظر قليلًا ثم نقرأ الطوابير: هل يلحق الخادم بالعمل الخلفي؟
  await new Promise((r) => setTimeout(r, 20_000));
  const snap = await serverSnapshot(token);
  const pts = snap.resources?.points.filter((p) => +new Date((p as unknown as { at: string }).at) >= startCpuAt) ?? [];
  const row = {
    stage: `${mult}×`, branches: BRANCHES * mult, seconds: Math.round(wall),
    ordersPerSec: +(sent.order / wall).toFixed(1), requestsPerSec: +((sent.order + sent.sync + sent.menu) / wall).toFixed(1),
    order: { sent: sent.order, failed: fail.order, p50: pctl(lat.order, 50), p95: pctl(lat.order, 95), p99: pctl(lat.order, 99) },
    sync: { sent: sent.sync, failed: fail.sync, p50: pctl(lat.sync, 50), p95: pctl(lat.sync, 95), p99: pctl(lat.sync, 99) },
    menu: { sent: sent.menu, failed: fail.menu, p50: pctl(lat.menu, 50), p95: pctl(lat.menu, 95), p99: pctl(lat.menu, 99) },
    dropped,
    server: {
      cpuAvg: pts.length ? Math.round(pts.reduce((t, p) => t + p.cpu, 0) / pts.length) : null,
      cpuMax: pts.length ? Math.round(Math.max(...pts.map((p) => p.cpu))) : null,
      memMaxMb: pts.length ? Math.max(...pts.map((p) => p.memMb)) : null,
      cpuCores: snap.resources?.limits.cpuCores ?? null,
      postBacklogAfter20s: snap.postBacklog,
      zatcaPendingAfter20s: snap.zatcaPending,
    },
    topErrors: [...errors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5),
  };
  console.log(JSON.stringify(row, null, 1));
  return row;
}

async function main() {
  const admin = await prisma.platformAdmin.findFirst({ where: { isActive: true } });
  const token = admin ? signJwt({ sub: admin.id, companyId: '', permissions: [], scope: 'platform', tv: admin.tokenVersion } as never) : null;
  console.log(`إعداد ${BRANCHES} فرعًا…`);
  const t0 = Date.now();
  const ctx = await setup();
  console.log(`جاهز خلال ${Math.round((Date.now() - t0) / 1000)} ث. المراحل: ${MULTS.join('، ')} × ${STAGE_S} ث`);
  const rows = [];
  try {
    for (const m of MULTS) rows.push(await stage(m, ctx, token));
  } finally {
    writeFileSync('load-test-result.json', JSON.stringify({ at: new Date(), base: BASE, branches: BRANCHES, stageSeconds: STAGE_S, rows }, null, 2));
    if (process.env.KEEP !== '1') {
      console.log('حذف منشأة الاختبار…');
      await purgeCompany(prisma as never, ctx.company.id);
    }
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
