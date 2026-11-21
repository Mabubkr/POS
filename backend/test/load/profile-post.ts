/**
 * تشخيص: زمن كل استعلام في معالجة ما بعد المزامنة (طابور الطلبات) لعدة طلبات منتظرة.
 *   node -r ts-node/register/transpile-only test/load/profile-post.ts [عدد]
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { OrderPostService } from '../../src/sync/order-post.service';

async function main() {
  process.env.NODE_ENV = 'test'; // بلا مؤقتات خلفية
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  const prisma = app.get(PrismaService);
  const post = app.get(OrderPostService);
  const ops: Record<string, { n: number; ms: number }> = {};
  (prisma as any).$use(async (params: any, next: any) => {
    const t = performance.now();
    const r = await next(params);
    const k = `${params.model ?? 'raw'}.${params.action}`;
    const o = (ops[k] ??= { n: 0, ms: 0 });
    o.n++; o.ms += performance.now() - t;
    return r;
  });
  const n = Number(process.argv[2] ?? 20);
  const ids = await prisma.$queryRaw<{ id: string }[]>`SELECT id::text FROM "Order" WHERE "postedAt" IS NULL ORDER BY "syncedAt" LIMIT ${n}`;
  const t0 = performance.now();
  for (const r of ids) await post.process(r.id, true, true);
  const total = performance.now() - t0;
  console.log(`طلبات: ${ids.length}، المتوسط ${(total / Math.max(1, ids.length)).toFixed(1)} مللي ثانية للطلب`);
  for (const [k, v] of Object.entries(ops).sort((a, b) => b[1].ms - a[1].ms)) {
    console.log(`${k.padEnd(36)} ${String(v.n).padStart(5)} × ${(v.ms / v.n).toFixed(1).padStart(7)} = ${(v.ms / Math.max(1, ids.length)).toFixed(1)} لكل طلب`);
  }
  await app.close();
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
