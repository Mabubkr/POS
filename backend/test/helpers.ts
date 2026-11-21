/**
 * أدوات اختبارات التكامل: تشغيل الخادم الحقيقي (نفس إعدادات الإنتاج) على منفذ عشوائي،
 * ومنشأة اختبار كاملة تُنشأ لكل ملف وتُحذف بعده (لا تمس بيانات المنشآت الأخرى).
 * يحتاج قاعدة بيانات (DATABASE_URL) مطبَّقًا عليها الترحيلات.
 */
import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PrismaService } from '../src/prisma/prisma.service';
import { hashPassword, hashPin, signJwt } from '../src/auth/crypto';
import { hashToken } from '../src/auth/device-auth.guard';
import { purgeCompany } from '../src/platform/company-data';

process.env.DEMO_PURGE_DAYS = '0';

export interface Ctx {
  app: NestExpressApplication;
  prisma: PrismaService;
  base: string;
  close: () => Promise<void>;
}

export async function startApp(): Promise<Ctx> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error'] });
  await configureApp(app, { serveDashboard: false });
  await app.listen(0, '127.0.0.1');
  const addr = app.getHttpServer().address() as { port: number };
  return { app, prisma: app.get(PrismaService), base: `http://127.0.0.1:${addr.port}/api/v1`, close: () => app.close() };
}

export interface Fixture {
  tag: string;
  companyId: string;
  ownerId: string;
  ownerEmail: string;
  ownerPassword: string;
  ownerToken: string;
  ownerRoleId: string;
  branchId: string;
  branch2Id: string;
  deviceId: string;
  deviceHeaders: Record<string, string>;
  categoryId: string;
  /** صنف بسيط بسعر 11.50 */
  productId: string;
  /** منتج أب بمقاسين: صغير 16.00 وكبير 24.00 */
  smallId: string;
  largeId: string;
}

/** منشأة كاملة للاختبار: مالك، فرعان، جهاز كاشير، منيو بمقاسات */
export async function seed(prisma: PrismaService): Promise<Fixture> {
  const tag = `t${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
  const company = await prisma.company.create({ data: { name: `اختبار ${tag}`, vatNumber: '300000000000003' } });
  const role = await prisma.role.create({ data: { companyId: company.id, name: 'مالك', permissions: ['*'] } });
  const ownerEmail = `owner.${tag}@test.local`, ownerPassword = 'Owner#123';
  const owner = await prisma.user.create({
    data: { companyId: company.id, roleId: role.id, name: `مالك ${tag}`, email: ownerEmail, passwordHash: hashPassword(ownerPassword) },
  });
  const branch = await prisma.branch.create({ data: { companyId: company.id, name: 'الفرع الأول', code: `B1${tag}`.slice(0, 20).toUpperCase() } });
  const branch2 = await prisma.branch.create({ data: { companyId: company.id, name: 'الفرع الثاني', code: `B2${tag}`.slice(0, 20).toUpperCase() } });
  await prisma.userBranch.create({ data: { userId: owner.id, branchId: branch.id } });
  const token = randomUUID();
  const device = await prisma.device.create({ data: { branchId: branch.id, type: 'CASHIER', name: 'كاشير 1', apiTokenHash: hashToken(token) } });
  const cat = await prisma.category.create({ data: { companyId: company.id, name: 'قهوة' } });
  const product = await prisma.product.create({ data: { companyId: company.id, categoryId: cat.id, name: 'إسبريسو', price: 1150 } });
  const parent = await prisma.product.create({ data: { companyId: company.id, categoryId: cat.id, name: 'لاتيه', price: 1600 } });
  const small = await prisma.product.create({ data: { companyId: company.id, categoryId: cat.id, name: 'لاتيه', price: 1600, parentId: parent.id, sizeName: 'صغير' } });
  const large = await prisma.product.create({ data: { companyId: company.id, categoryId: cat.id, name: 'لاتيه', price: 2400, parentId: parent.id, sizeName: 'كبير' } });
  return {
    tag,
    companyId: company.id,
    ownerId: owner.id,
    ownerEmail,
    ownerPassword,
    ownerRoleId: role.id,
    ownerToken: signJwt({ sub: owner.id, companyId: company.id, permissions: ['*'], tv: owner.tokenVersion }),
    branchId: branch.id,
    branch2Id: branch2.id,
    deviceId: device.id,
    deviceHeaders: { 'x-device-id': device.id, authorization: `Bearer ${token}` },
    categoryId: cat.id,
    productId: product.id,
    smallId: small.id,
    largeId: large.id,
  };
}

export async function cleanup(prisma: PrismaService, f: Fixture | undefined) {
  if (!f) return;
  await purgeCompany(prisma, f.companyId);
}

export function client(base: string) {
  return async function call<T = any>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const r = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let j: any = null;
    try { j = await r.json(); } catch { /* بلا جسم */ }
    return { s: r.status, j: j as T };
  };
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** ح-02: الدفعات الكبيرة (أكثر من 10 طلبات) تُعالج في الخلفية بعد الرد — الاختبار يُكمل طابور منشأته قبل الفحص */
export async function settle(c: Ctx, companyId: string) {
  const { OrderPostService } = await import('../src/sync/order-post.service');
  const post = c.app.get(OrderPostService);
  for (let i = 0; i < 100; i++) {
    if (!(await post.drain(true, companyId))) break;
  }
}

/** طلب مدفوع نقدًا بصنف واحد ومجاميع متسقة (السعر شامل الضريبة 15%) */
export function paidOrder(f: Fixture, shiftId: string, opts: { productId?: string; gross?: number; createdAt?: string; extra?: Record<string, unknown> } = {}) {
  const gross = opts.gross ?? 1150;
  const net = Math.round(gross / 1.15);
  const at = opts.createdAt ?? new Date().toISOString();
  return {
    id: randomUUID(), shiftId, userId: f.ownerId, orderNumber: Math.floor(Math.random() * 9000) + 1000, type: 'TAKEAWAY', status: 'PAID',
    subtotal: net, discount: 0, vatAmount: gross - net, total: gross, createdAt: at, paidAt: at,
    items: [{ id: randomUUID(), productId: opts.productId ?? f.productId, nameSnapshot: 'صنف', quantity: 1, unitPrice: gross, taxRateBp: 1500, lineTotal: net }],
    payments: [{ id: randomUUID(), method: 'CASH', amount: gross, createdAt: at }],
    ...(opts.extra ?? {}),
  };
}

/**
 * وقت «قبل مدة» لا يعبر بداية يوم العمل الحالي (4:00 ص بتوقيت الرياض = 01:00 UTC)،
 * وإلا وقعت الوردية في يوم والطلبات في اليوم التالي إذا شُغّلت الاختبارات بعد الرابعة فجرًا بقليل.
 */
export function sameBusinessDayAgo(ms: number) {
  const now = Date.now();
  const start = new Date(now);
  start.setUTCHours(1, 0, 0, 0);
  if (start.getTime() > now) start.setUTCDate(start.getUTCDate() - 1);
  return new Date(Math.max(now - ms, start.getTime() + 1000)).toISOString();
}

export function shift(f: Fixture, openedAt = new Date().toISOString()) {
  return { id: randomUUID(), userId: f.ownerId, openedAt, openingCash: 0 };
}
