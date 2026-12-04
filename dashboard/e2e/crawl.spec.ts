import { expect, Page, test } from '@playwright/test';
import { readdirSync, statSync } from 'fs';
import { join } from 'path';
import { E2E_PORT } from '../playwright.config';
import { account, login } from './helpers';

/**
 * مرور على كل شاشات اللوحة بثلاثة أدوار (المالك، مستخدم محصور في فرع، مستخدم شركة امتياز):
 * لا خطأ خادم (5xx)، ولا خطأ في الصفحة، ولا شاشة «حدث خطأ». الصلاحية الناقصة تظهر رسالة لا عطلًا.
 */
const SKIP = new Set(['/login', '/demo', '/driver', '/m', '/platform', '/platform/login', '/support-session', '/forgot-password', '/reset-password']);
function routes(dir = join(__dirname, '..', 'app'), base = ''): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (!statSync(p).isDirectory() || name.startsWith('[') || name.startsWith('(')) continue;
    const r = `${base}/${name}`;
    if (readdirSync(p).includes('page.tsx') && !SKIP.has(r)) out.push(r);
    out.push(...routes(p, r));
  }
  return out;
}
const ROUTES = ['/', ...routes()].sort();
const API = `http://127.0.0.1:${E2E_PORT}/api/v1`;

async function crawl(page: Page) {
  const problems: string[] = [];
  let at = '';
  page.on('pageerror', (e) => problems.push(`${at}: خطأ في الصفحة: ${e.message}`));
  page.on('response', (r) => {
    if (r.status() >= 500) problems.push(`${at}: ${r.status()} ${r.request().method()} ${r.url().replace(API, '')}`);
  });
  for (const r of ROUTES) {
    at = r;
    await page.goto(r);
    await page.waitForLoadState('networkidle');
    if (await page.getByText(/حدث خطأ غير متوقع|Application error/).count()) problems.push(`${r}: شاشة خطأ`);
  }
  return problems;
}

async function api(path: string, body: unknown, token: string) {
  const r = await fetch(`${API}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${path}: ${r.status} ${JSON.stringify(j)}`);
  return j;
}

/** مستخدم بنطاق محدد ودور بصلاحيات الفرع المعتادة */
async function scopedUser(kind: 'BRANCHES' | 'FRANCHISEE') {
  const a = account();
  const branches = (await api('/admin/branches', undefined, a.token)) as { id: string; franchiseeId: string | null; locationType?: string }[];
  let scope: Record<string, unknown>;
  let ids: string[];
  if (kind === 'FRANCHISEE') {
    let fr = ((await api('/admin/franchisees', undefined, a.token)) as { id: string }[])[0];
    if (!fr) fr = (await api('/admin/franchisees', { name: `امتياز ${a.tag}`, code: `F${a.tag}`.slice(0, 20) }, a.token)) as { id: string };
    ids = branches.filter((b) => b.franchiseeId === fr.id).map((b) => b.id);
    if (!ids.length) test.skip(true, 'لا فروع امتياز في البيانات النموذجية');
    scope = { dataScope: 'FRANCHISEE', scopeFranchiseeId: fr.id };
  } else {
    ids = [branches.find((b) => !b.franchiseeId && b.locationType !== 'WAREHOUSE')!.id];
    scope = { dataScope: 'BRANCHES' };
  }
  const perms = ['reports.view', 'insights.view', 'inventory.stock', 'inventory.purchases', 'inventory.reports', 'inventory.production',
    'supply.request', 'supply.receive', 'fleet.manage', 'shifts.recount', 'zatca.view', 'periods.close'];
  const role = (await api('/admin/roles', { name: `دور ${kind} ${a.tag}`, permissions: perms }, a.token)) as { id: string };
  const email = `${kind.toLowerCase()}.${a.tag}@test.local`;
  await api('/admin/users', {
    name: `مستخدم ${kind}`, email, passwordMode: 'SET', password: 'Crawl#2026x', mustChangePassword: false,
    roleId: role.id, branchIds: ids, isActive: true, ...scope,
  }, a.token);
  return { ...a, email, password: 'Crawl#2026x' };
}

/** باقة التجربة تسمح بعدد محدود من مستخدمي اللوحة: يُوقف مستخدم المرور بعده حتى لا يأخذ مكان اختبارات أخرى */
async function retire(email: string) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { PrismaClient } = require(join(__dirname, '..', '..', 'backend', 'node_modules', '@prisma/client'));
  const db = new PrismaClient();
  await db.user.updateMany({ where: { email }, data: { isActive: false } });
  await db.$disconnect();
}

test.describe('المرور على كل الشاشات', () => {
  test.setTimeout(600_000);

  test('المالك', async ({ page }) => {
    await login(page);
    expect(await crawl(page)).toEqual([]);
  });

  test('مستخدم محصور في فرع', async ({ page }) => {
    const u = await scopedUser('BRANCHES');
    try {
      await login(page, u);
      expect(await crawl(page)).toEqual([]);
    } finally {
      await retire(u.email);
    }
  });

  test('مستخدم شركة امتياز', async ({ page }) => {
    const u = await scopedUser('FRANCHISEE');
    try {
      await login(page, u);
      expect(await crawl(page)).toEqual([]);
    } finally {
      await retire(u.email);
    }
  });
});
