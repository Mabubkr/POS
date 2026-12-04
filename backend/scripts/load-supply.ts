/**
 * اختبار ضغط دورة التوريد لمئات الفروع (بداية الشهر): كل الفروع تطلب في الوقت نفسه، ثم يصرف المستودع
 * (فواتير الامتياز بقيودها)، ثم رحلة توزيع للفروع المملوكة، ثم يستلم كل فرع، ثم تقارير التوريد.
 * يقيس زمن كل مرحلة ونسب p50/p95 ويتأكد من صحة الأرصدة والقيود في النهاية.
 *
 *   (خادم محلي يعمل على 3200)  npx ts-node --transpile-only scripts/load-supply.ts
 *   OWNED=60 FRANCHISE=440 LINES=15 BASE=http://127.0.0.1:3200/api/v1 npx ts-node --transpile-only scripts/load-supply.ts
 * يُحذف ما أنشأه في النهاية (KEEP=1 للإبقاء). الهيئة غير مفعّلة هنا: زمن تصديق فواتير الامتياز خارجي ويُضاف فوق الأرقام.
 */
import { randomUUID } from 'crypto';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { PrismaClient } from '@prisma/client';
import { signJwt } from '../src/auth/crypto';
import { purgeCompany } from '../src/platform/company-data';

const envFile = join(__dirname, '..', '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}
if (/render\.com|amazonaws|neon\.tech|supabase/i.test(process.env.DATABASE_URL ?? '')) {
  console.error('قاعدة بيانات سحابية — يُشغَّل على قاعدة محلية فقط');
  process.exit(1);
}

const BASE = process.env.BASE ?? 'http://127.0.0.1:3200/api/v1';
const OWNED = Number(process.env.OWNED ?? 60);
const FRANCHISE = Number(process.env.FRANCHISE ?? 440);
const LINES = Number(process.env.LINES ?? 15);
const ITEMS = 40;
const prisma = new PrismaClient();
let H: Record<string, string> = {};

const pctl = (a: number[], p: number) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]);
};
async function api(method: string, path: string, body?: unknown) {
  const r = await fetch(BASE + path, { method, headers: { ...H, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${text.slice(0, 160)}`);
  return text ? JSON.parse(text) : null;
}
/** يشغّل المهام بتوازٍ محدود ويقيس زمن كل مهمة */
async function phase<T>(name: string, list: T[], conc: number, fn: (x: T) => Promise<unknown>) {
  const lat: number[] = [];
  const errors = new Map<string, number>();
  let i = 0;
  const t0 = Date.now();
  await Promise.all(Array.from({ length: conc }, async () => {
    while (i < list.length) {
      const x = list[i++];
      const s = performance.now();
      try { await fn(x); } catch (e) { const k = (e as Error).message.slice(0, 120); errors.set(k, (errors.get(k) ?? 0) + 1); }
      lat.push(performance.now() - s);
    }
  }));
  const row = {
    phase: name, count: list.length, concurrency: conc, seconds: +((Date.now() - t0) / 1000).toFixed(1),
    perSec: +(list.length / ((Date.now() - t0) / 1000)).toFixed(1), p50: pctl(lat, 50), p95: pctl(lat, 95), max: pctl(lat, 100),
    failed: [...errors.values()].reduce((a, b) => a + b, 0), errors: [...errors].slice(0, 3),
  };
  console.log(`${row.phase.padEnd(28)} ${String(row.count).padStart(5)} طلب  ${String(row.seconds).padStart(6)}ث  p50=${row.p50}ms p95=${row.p95}ms max=${row.max}ms  فشل=${row.failed}`);
  for (const [e, n] of row.errors) console.log(`   ${n}× ${e}`);
  return row;
}

async function main() {
  const tag = Date.now().toString(36);
  console.log(`تجهيز: مستودع، ${OWNED} فرع مملوك، ${FRANCHISE} فرع امتياز، ${ITEMS} صنف، ${LINES} سطر لكل طلب`);
  const company = await prisma.company.create({ data: { name: `ضغط التوريد ${tag}`, vatNumber: '300000000000003', zatcaMode: 'OFF' } });
  const C = company.id;
  const role = await prisma.role.create({ data: { companyId: C, name: 'مالك', permissions: ['*'] } });
  const owner = await prisma.user.create({ data: { companyId: C, roleId: role.id, name: 'مالك الاختبار' } });
  H = { authorization: `Bearer ${signJwt({ sub: owner.id, companyId: C, permissions: ['*'], tv: owner.tokenVersion })}` };
  const results: unknown[] = [];
  try {
    const wh = await prisma.branch.create({ data: { companyId: C, name: 'المستودع الرئيسي', code: 'WH', locationType: 'WAREHOUSE' } });
    const frs = Array.from({ length: Math.ceil(FRANCHISE / 10) }, (_, i) => ({ id: randomUUID(), companyId: C, code: `F${i + 1}`, name: `امتياز ${i + 1}` }));
    await prisma.franchisee.createMany({ data: frs });
    const owned = Array.from({ length: OWNED }, (_, i) => ({ id: randomUUID(), companyId: C, name: `مملوك ${i + 1}`, code: `O${i + 1}`, supplySourceId: wh.id, deliveryMode: 'DELIVERY' }));
    const fran = Array.from({ length: FRANCHISE }, (_, i) => ({
      id: randomUUID(), companyId: C, name: `امتياز فرع ${i + 1}`, code: `FB${i + 1}`, supplySourceId: wh.id, deliveryMode: 'PICKUP',
      ownership: 'FRANCHISE', franchiseeId: frs[i % frs.length].id,
    }));
    await prisma.branch.createMany({ data: [...owned, ...fran] });
    const items = Array.from({ length: ITEMS }, (_, i) => ({ id: randomUUID(), companyId: C, name: `مادة ${i + 1}`, type: 'RAW' as const, baseUnit: 'حبة', unitWeightKg: '0.5' }));
    await prisma.inventoryItem.createMany({ data: items });
    const doc = await api('POST', '/admin/inventory/documents', {
      type: 'OPENING', branchId: wh.id, date: new Date().toISOString(), lines: items.map((it) => ({ itemId: it.id, quantity: '1000000', unitCost: '5' })),
    });
    await api('POST', `/admin/inventory/documents/${doc.id}/post`, {});
    await api('POST', '/admin/supply/price-lists', { name: 'عامة', validFrom: new Date().toISOString().slice(0, 10), prices: items.map((it) => ({ itemId: it.id, unitPrice: '7' })) });
    const flow = await api('GET', '/admin/supply/flow');
    await api('PUT', '/admin/supply/flow', { ...flow, franchise: { review: false, approve: false }, owned: { review: false, approve: false } });

    const all = [...owned, ...fran];
    const lines = (k: number) => Array.from({ length: LINES }, (_, j) => ({ itemId: items[(k + j) % ITEMS].id, quantity: String(10 + ((k + j) % 7)) }));
    const reqIds: string[] = [];
    console.log('\nالمراحل:');
    results.push(await phase('1) كل الفروع تطلب معًا', all.map((b, k) => ({ b, k })), 25, async ({ b, k }) => {
      const r = await api('POST', '/admin/supply/requests', { branchId: b.id, lines: lines(k), submit: true });
      reqIds.push(r.id);
    }));
    results.push(await phase('2) صندوق المفتوحة (عرض)', Array.from({ length: 10 }), 5, () => api('GET', '/admin/supply/requests?state=open')));
    const pickup = await prisma.supplyRequest.findMany({ where: { companyId: C, deliveryMode: 'PICKUP', status: 'APPROVED' }, select: { id: true } });
    results.push(await phase('3) صرف الامتياز بالفواتير', pickup, 8, (r) => api('POST', `/admin/supply/requests/${r.id}/issue`, { handedTo: 'سائق الامتياز' })));
    // رحلة توزيع للمملوكة: الخروج يصرفها كلها
    let trip: { id: string } | null = null;
    results.push(await phase('4) تخطيط رحلة (طلبات جاهزة)', [0], 1, async () => {
      const cand = await api('GET', `/admin/supply/trips/candidates/${wh.id}`);
      trip = await api('POST', '/admin/supply/trips', { date: new Date().toISOString().slice(0, 10), sourceId: wh.id, requestIds: cand.slice(0, 60).map((c: { id: string }) => c.id) });
    }));
    results.push(await phase('5) خروج الرحلة (صرف 60)', [0], 1, () => api('POST', `/admin/supply/trips/${trip!.id}/depart`, {})));
    const issued = await prisma.supplyRequest.findMany({ where: { companyId: C, status: 'ISSUED' }, select: { id: true } });
    results.push(await phase('6) استلام كل الفروع', issued, 25, (r) => api('POST', `/admin/supply/requests/${r.id}/receive`, { lines: [] })));
    const from = new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10), to = new Date().toISOString().slice(0, 10);
    results.push(await phase('7) تقرير التزام الامتياز', [0], 1, () => api('GET', `/admin/supply/compliance?from=${from}&to=${to}`)));
    results.push(await phase('8) المنتهية (أول صفحة)', Array.from({ length: 5 }), 5, () => api('GET', `/admin/supply/requests?state=done&from=${from}&to=${to}&limit=100`)));

    // ── التحقق: كل طلب استُلم، والمستودع نقص بالمصروف بالضبط، والقيود متوازنة ──
    const st = await prisma.supplyRequest.groupBy({ by: ['status'], where: { companyId: C }, _count: true });
    const issuedQty = await prisma.$queryRaw<{ q: string }[]>`SELECT COALESCE(SUM(l."issuedQty"), 0)::text AS q FROM "SupplyRequestLine" l JOIN "SupplyRequest" r ON r.id = l."requestId" WHERE r."companyId" = ${C}::uuid`;
    const whLeft = await prisma.$queryRaw<{ q: string }[]>`SELECT COALESCE(SUM(quantity), 0)::text AS q FROM "StockLevel" WHERE "branchId" = ${wh.id}::uuid`;
    const jr = await prisma.$queryRaw<{ d: string }[]>`SELECT COALESCE(SUM(l.debit - l.credit), 0)::text AS d FROM "JournalLine" l JOIN "JournalEntry" e ON e.id = l."entryId" WHERE e."companyId" = ${C}::uuid`;
    const checks = {
      statuses: Object.fromEntries(st.map((s) => [s.status, s._count])),
      warehouseOk: Number(whLeft[0].q) + Number(issuedQty[0].q) === ITEMS * 1_000_000,
      journalsBalanced: Number(jr[0].d) === 0,
      invoices: await prisma.supplyRequest.count({ where: { companyId: C, invoiceNumber: { not: null } } }),
    };
    console.log('\nالتحقق:', JSON.stringify(checks));
    const out = join(__dirname, `load-supply-${tag}.json`);
    writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), owned: OWNED, franchise: FRANCHISE, lines: LINES, results, checks }, null, 1));
    console.log(`النتائج: ${out}`);
  } finally {
    if (!process.env.KEEP) await purgeCompany(prisma as never, C).catch((e) => console.error('تنظيف:', (e as Error).message));
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
