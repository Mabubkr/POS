/**
 * بيانات عرض للشاشات الكبيرة: منشأة بـ500 فرع وألف جهاز كاشير بحالات متنوعة، لتجربة واجهات
 * المزامنة والإقفال والفوترة الإلكترونية ومستحقات الامتياز واختيار الفرع بالبحث — محليًا فقط.
 *
 *   npx ts-node --transpile-only scripts/seed-scale.ts           (500 فرع)
 *   BRANCHES=800 npx ts-node --transpile-only scripts/seed-scale.ts
 *   PURGE=<companyId> npx ts-node --transpile-only scripts/seed-scale.ts   (حذف منشأة العرض)
 *
 * يطبع بريد المالك وكلمة مروره للدخول من لوحة التحكم.
 */
import { randomUUID } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { PrismaClient } from '@prisma/client';
import { hashPassword } from '../src/auth/crypto';
import { purgeCompany } from '../src/platform/company-data';

const envFile = join(__dirname, '..', '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}
if (/render\.com|amazonaws|neon\.tech|supabase/i.test(process.env.DATABASE_URL ?? '')) {
  console.error('قاعدة بيانات بعيدة — هذا السكربت للتجربة المحلية فقط');
  process.exit(1);
}

const prisma = new PrismaClient();
const N = Number(process.env.BRANCHES ?? 500);
const CITIES = ['الرياض', 'جدة', 'مكة', 'المدينة', 'الدمام', 'الخبر', 'بريدة', 'عنيزة', 'أبها', 'تبوك', 'حائل', 'الطائف'];
const DIST = ['العليا', 'النخيل', 'الملقا', 'الروضة', 'السلامة', 'الشاطئ', 'الفيصلية', 'الريان', 'النرجس', 'الياسمين'];
const pick = <T>(a: T[], i: number) => a[i % a.length];

async function main() {
  if (process.env.PURGE) {
    await purgeCompany(prisma as never, process.env.PURGE);
    console.log('حُذفت منشأة العرض', process.env.PURGE);
    return;
  }
  const tag = Date.now().toString(36);
  const company = await prisma.company.create({ data: { name: `عرض ${N} فرع`, vatNumber: '300000000000003', zatcaMode: 'DIRECT', zatcaEnv: 'SANDBOX' } });
  const role = await prisma.role.create({ data: { companyId: company.id, name: 'مالك', permissions: ['*'] } });
  const email = `scale.${tag}@demo.local`, password = 'Scale#12345';
  const owner = await prisma.user.create({ data: { companyId: company.id, roleId: role.id, name: 'مدير العرض', email, passwordHash: hashPassword(password) } });

  // مناطق: منطقة لكل مدينة
  const regions = CITIES.map((c, i) => ({ id: randomUUID(), companyId: company.id, code: `R${i + 1}`, name: c, level: 'CITY' }));
  await prisma.region.createMany({ data: regions });
  // شركات امتياز: 12 شركة بنسب مختلفة
  const frs = Array.from({ length: 12 }, (_, i) => ({
    id: randomUUID(), companyId: company.id, code: `FR${String(i + 1).padStart(2, '0')}`, name: `امتياز ${['الأفق', 'الريادة', 'الوجهة', 'النخبة', 'الصفوة', 'المدار', 'الواحة', 'السنابل', 'الأصيل', 'البيان', 'الندى', 'الفنار'][i]}`,
    royaltyBp: 400 + (i % 4) * 100, marketingBp: 200 + (i % 3) * 50, marketingThreshold: i % 2 ? 5_000_000 : null,
  }));
  await prisma.franchisee.createMany({ data: frs });

  const branches = Array.from({ length: N }, (_, i) => {
    const franchise = i % 4 === 3;
    return {
      id: randomUUID(), companyId: company.id, name: `${pick(CITIES, i)} - ${pick(DIST, Math.floor(i / CITIES.length))} ${Math.floor(i / (CITIES.length * DIST.length)) + 1}`,
      code: `BR-${String(i + 1).padStart(4, '0')}`, city: pick(CITIES, i), district: pick(DIST, Math.floor(i / CITIES.length)),
      regionId: regions[i % regions.length].id, ownership: franchise ? 'FRANCHISE' : 'OWNED', franchiseeId: franchise ? frs[i % frs.length].id : null,
    };
  });
  await prisma.branch.createMany({ data: branches });
  // سجل الملكية: أساس حساب مستحقات الامتياز
  await prisma.branchOwnership.createMany({
    data: branches.map((b) => ({ companyId: company.id, branchId: b.id, ownership: b.ownership, franchiseeId: b.franchiseeId, fromDate: new Date('2025-01-01T00:00:00Z') })),
  });
  await prisma.userBranch.createMany({ data: branches.map((b) => ({ userId: owner.id, branchId: b.id })) });

  // جهازان لكل فرع بحالات مزامنة وربط متنوعة
  const now = Date.now();
  const devices = branches.flatMap((b, i) => [0, 1].map((k) => {
    const n = i * 2 + k;
    const state = n % 37 === 0 ? 'PENDING' : n % 23 === 0 ? 'SILENT' : n % 101 === 0 ? 'NEVER' : 'OK';
    const linked = n % 29 !== 0;
    const expDays = n % 53 === 0 ? 12 : n % 89 === 0 ? -3 : 300 + (n % 60);
    return {
      id: randomUUID(), branchId: b.id, type: 'CASHIER' as const, name: `كاشير ${k + 1}`, apiTokenHash: `seed-${randomUUID()}`,
      createdAt: new Date(now - 120 * 86400_000),
      lastSyncAt: state === 'NEVER' ? null : state === 'SILENT' ? new Date(now - (3 + (n % 40)) * 3600_000) : new Date(now - (n % 20) * 60_000),
      lastSeenAt: new Date(now - (n % 20) * 60_000),
      pendingCount: state === 'PENDING' ? 1 + (n % 9) : 0,
      oldestPendingAt: state === 'PENDING' ? new Date(now - (n % 5 + 1) * 86400_000) : null,
      zatcaStatus: linked ? 'ACTIVE' as const : n % 2 ? 'NONE' as const : 'FAILED' as const,
      zatcaEnv: linked ? 'SANDBOX' : null,
      zatcaCsidExpires: linked ? new Date(now + expDays * 86400_000) : null,
      invoiceCounter: 1000 + n,
    };
  }));
  for (let i = 0; i < devices.length; i += 500) await prisma.device.createMany({ data: devices.slice(i, i + 500) });

  // إقفال الشهر الماضي لثلثي الفروع
  const d = new Date(now + 3 * 3600_000);
  const lm = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  const month = lm.toISOString().slice(0, 7);
  const start = new Date(`${month}-01T00:00:00+03:00`);
  const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - 3 * 3600_000);
  await prisma.periodClose.createMany({
    data: branches.filter((_, i) => i % 3 !== 0).map((b, i) => ({
      companyId: company.id, branchId: b.id, month, periodStart: start, periodEnd: end, closedById: owner.id, forced: i % 40 === 0,
      snapshot: { orders: 2000 + i, total: 9_000_000 + i * 1000, subtotal: 7_800_000, vat: 1_170_000, discount: 0, voidedOrders: 3, voidedTotal: 4500, byMethod: {} },
    })),
  });
  console.log(JSON.stringify({ companyId: company.id, email, password, branches: N, devices: devices.length, closedMonth: month }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
