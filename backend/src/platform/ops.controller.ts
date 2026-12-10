import {
  Body, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req, Res, UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { createGzip } from 'zlib';
import { PrismaService } from '../prisma/prisma.service';
import { verifyJwt } from '../auth/crypto';
import { CurrentDevice, DeviceAuthGuard, DeviceContext } from '../auth/device-auth.guard';
import { CurrentPlatform, PlatformCtx, PlatformGuard, PlatformRoles } from './platform.guard';
import { recordError } from './errors';

const started = Date.now();
const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000);

// حد بسيط في الذاكرة لتقارير الأخطاء من المتصفحات: 20 في الدقيقة لكل عنوان
const hits = new Map<string, { n: number; at: number }>();
function tooMany(ip: string) {
  const now = Date.now();
  const h = hits.get(ip) ?? { n: 0, at: now };
  if (now - h.at > 60_000) { h.n = 0; h.at = now; }
  h.n++;
  hits.set(ip, h);
  if (hits.size > 5000) hits.clear();
  return h.n > 20;
}
const clip = (v: unknown, n: number) => (v == null ? null : String(v).slice(0, n));

/** الجداول بالترتيب الذي تسمح به العلاقات (الأب قبل الابن) — للنسخ والاستعادة */
export async function tablesInOrder(prisma: PrismaService) {
  const tables = (await prisma.$queryRaw<{ t: string }[]>`
    SELECT table_name AS t FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations'`).map((r) => r.t);
  const fks = await prisma.$queryRaw<{ child: string; parent: string }[]>`
    SELECT tc.table_name AS child, ccu.table_name AS parent
    FROM information_schema.table_constraints tc
    JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
    WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public'`;
  const deps = new Map(tables.map((t) => [t, new Set(fks.filter((f) => f.child === t && f.parent !== t).map((f) => f.parent))]));
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (t: string, stack: Set<string>) => {
    if (seen.has(t) || stack.has(t)) return;
    stack.add(t);
    for (const p of deps.get(t) ?? []) if (deps.has(p)) visit(p, stack);
    stack.delete(t);
    seen.add(t);
    out.push(t);
  };
  for (const t of [...tables].sort()) visit(t, new Set());
  return out;
}

@Controller()
export class OpsController {
  constructor(private readonly prisma: PrismaService) {}

  // ───────────── صحة النظام ─────────────

  @UseGuards(PlatformGuard)
  @Get('platform/health')
  async health() {
    const t0 = Date.now();
    let dbOk = true;
    let dbMs: number | null = null;
    let dbSize: number | null = null;
    let dbVersion: string | null = null;
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      dbMs = Date.now() - t0;
      const [r] = await this.prisma.$queryRaw<{ size: bigint; v: string }[]>`SELECT pg_database_size(current_database()) AS size, current_setting('server_version') AS v`;
      dbSize = Number(r.size);
      dbVersion = r.v;
    } catch {
      dbOk = false;
    }
    const [companies, devices, orders24, pendingZatca, failedZatca, errors, lastBackup, migrations] = await Promise.all([
      this.prisma.company.groupBy({ by: ['status'], _count: true }),
      this.prisma.$queryRaw<{ total: number; online: number; silent: number; pending: number; oldest: Date | null }[]>`
        SELECT COUNT(*) FILTER (WHERE "apiTokenHash" IS NOT NULL)::int AS total,
          COUNT(*) FILTER (WHERE "lastSeenAt" > now() - interval '15 minutes')::int AS online,
          COUNT(*) FILTER (WHERE "apiTokenHash" IS NOT NULL AND ("lastSeenAt" IS NULL OR "lastSeenAt" < now() - interval '24 hours'))::int AS silent,
          COALESCE(SUM("pendingCount"), 0)::int AS pending, MIN("oldestPendingAt") AS oldest
        FROM "Device" WHERE type = 'CASHIER'`,
      this.prisma.order.count({ where: { createdAt: { gte: daysAgo(1) } } }),
      this.prisma.zatcaDocument.count({ where: { status: 'PENDING' } }),
      this.prisma.zatcaDocument.count({ where: { status: { in: ['REJECTED', 'FAILED'] }, createdAt: { gte: daysAgo(7) } } }),
      this.prisma.errorLog.groupBy({ by: ['source'], where: { resolvedAt: null, lastAt: { gte: daysAgo(7) } }, _count: true, _sum: { count: true } }),
      this.prisma.backupLog.findFirst({ orderBy: { createdAt: 'desc' } }),
      this.prisma.$queryRaw<{ name: string; at: Date }[]>`SELECT migration_name AS name, finished_at AS at FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1`.catch(() => []),
    ]);
    const mem = process.memoryUsage();
    const d = devices[0];
    const backupAgeDays = lastBackup ? Math.floor((Date.now() - +lastBackup.createdAt) / 86400_000) : null;
    // الحالة العامة: down عند تعطل القاعدة، warn عند وجود ما يحتاج متابعة
    const warnings: string[] = [];
    if (dbMs != null && dbMs > 500) warnings.push(`استجابة قاعدة البيانات بطيئة (${dbMs} مللي ثانية)`);
    if (!lastBackup) warnings.push('لم تؤخذ أي نسخة احتياطية من لوحة المنصة بعد');
    else if (backupAgeDays! > 7) warnings.push(`آخر نسخة احتياطية قبل ${backupAgeDays} يومًا`);
    if (d.silent) warnings.push(`${d.silent} جهاز كاشير لم يتصل منذ أكثر من يوم`);
    if (failedZatca) warnings.push(`${failedZatca} مستند ضريبي مرفوض أو متعثر خلال 7 أيام`);
    const unresolved = errors.reduce((s, e) => s + e._count, 0);
    if (unresolved) warnings.push(`${unresolved} خطأ مرصود لم يُعالج خلال 7 أيام`);
    return {
      status: !dbOk ? 'down' : warnings.length ? 'warn' : 'ok',
      warnings,
      server: {
        uptimeS: Math.round((Date.now() - started) / 1000), node: process.version, env: process.env.NODE_ENV ?? 'development',
        memoryMb: Math.round(mem.rss / 1048576), heapMb: Math.round(mem.heapUsed / 1048576),
        commit: process.env.RENDER_GIT_COMMIT?.slice(0, 7) ?? null, host: process.env.RENDER_EXTERNAL_HOSTNAME ?? null,
        migration: migrations[0]?.name ?? null,
      },
      db: { ok: dbOk, ms: dbMs, sizeMb: dbSize != null ? Math.round((dbSize / 1048576) * 10) / 10 : null, version: dbVersion },
      backup: {
        last: lastBackup ? { at: lastBackup.createdAt, bytes: lastBackup.bytes, rows: lastBackup.rows, by: lastBackup.byName } : null,
        ageDays: backupAgeDays,
        // يُضبط على الخادم بعد ترقية قاعدة البيانات لخطة تشمل نسخًا تلقائيًا
        managed: process.env.DB_MANAGED_BACKUPS === '1',
      },
      companies: Object.fromEntries(companies.map((c) => [c.status, c._count])),
      devices: d,
      orders24,
      zatca: { pending: pendingZatca, failed7: failedZatca },
      errors: Object.fromEntries(errors.map((e) => [e.source, { open: e._count, hits: e._sum.count ?? 0 }])),
    };
  }

  // ───────────── الأخطاء المرصودة ─────────────

  @UseGuards(PlatformGuard)
  @Get('platform/errors')
  async errors(@Query('source') source?: string, @Query('state') state = 'open', @Query('days') days = '30') {
    const list = await this.prisma.errorLog.findMany({
      where: {
        ...(source ? { source } : {}),
        ...(state === 'open' ? { resolvedAt: null } : state === 'resolved' ? { resolvedAt: { not: null } } : {}),
        lastAt: { gte: daysAgo(Math.min(Math.max(Number(days) || 30, 1), 365)) },
      },
      orderBy: { lastAt: 'desc' },
      take: 300,
    });
    const ids = [...new Set(list.map((e) => e.companyId).filter(Boolean))] as string[];
    const names = await this.prisma.company.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
    return list.map((e) => ({ ...e, company: names.find((n) => n.id === e.companyId)?.name ?? null }));
  }

  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER', 'MANAGER', 'SUPPORT')
  @Post('platform/errors/:id/resolve')
  @HttpCode(200)
  async resolve(@Param('id', ParseUUIDPipe) id: string) {
    const r = await this.prisma.errorLog.updateMany({ where: { id }, data: { resolvedAt: new Date() } });
    if (!r.count) throw new NotFoundException();
    return { ok: true };
  }

  /** أخطاء المتصفح (لوحة التحكم ولوحة المنصة). بلا تسجيل دخول، بحد للعدد */
  @Post('client-errors')
  @HttpCode(200)
  async clientError(@Req() req: Request, @Body() b: Record<string, unknown>) {
    if (tooMany(req.ip ?? '?')) return { ok: false };
    if (/bot\b|crawler|spider|headlesschrome|lighthouse/i.test(String(req.headers['user-agent'] ?? ''))) return { ok: true };
    const auth = String(req.headers['authorization'] ?? '');
    const claims = auth.startsWith('Bearer ') ? verifyJwt(auth.slice(7)) : null;
    const message = clip(b?.message, 400);
    if (!message) return { ok: false };
    await recordError(this.prisma, {
      source: claims?.scope === 'platform' || b?.app === 'platform' ? 'PLATFORM' : 'DASHBOARD',
      message,
      detail: [clip(b?.stack, 2500), clip(b?.source, 300), `UA: ${clip(req.headers['user-agent'], 200)}`].filter(Boolean).join('\n'),
      path: clip(b?.page, 200),
      companyId: claims && claims.scope !== 'platform' ? claims.companyId : null,
      version: clip(b?.version, 40),
    });
    return { ok: true };
  }

  /** أخطاء تطبيق الكاشير: يرسلها الجهاز مع المزامنة */
  @UseGuards(DeviceAuthGuard)
  @Post('sync/errors')
  @HttpCode(200)
  async deviceErrors(@CurrentDevice() device: DeviceContext, @Body() b: { errors?: { message?: string; detail?: string; screen?: string }[]; version?: string }) {
    const list = Array.isArray(b?.errors) ? b.errors.slice(0, 20) : [];
    for (const e of list) {
      if (!e?.message) continue;
      await recordError(this.prisma, {
        source: 'CASHIER', message: String(e.message).slice(0, 400), detail: clip(e.detail, 3000), path: clip(e.screen, 200),
        companyId: device.companyId, version: clip(b.version, 40),
      });
    }
    return { ok: true, received: list.length };
  }

  // ───────────── النسخ الاحتياطي ─────────────

  /**
   * نسخة احتياطية كاملة لكل الجداول (كل الشركات) كملف ‎.json.gz: سطر وصف ثم سطر لكل دفعة صفوف.
   * تُستعاد بـ  npx ts-node scripts/restore-backup.ts <الملف>  على قاعدة جديدة بنفس الإصدار.
   */
  @UseGuards(PlatformGuard)
  @PlatformRoles('OWNER')
  @Get('platform/backup')
  async backup(@CurrentPlatform() p: PlatformCtx, @Res() res: Response) {
    const tables = await tablesInOrder(this.prisma);
    const migrations = (await this.prisma.$queryRaw<{ name: string }[]>`SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name`).map((m) => m.name);
    const stamp = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 16).replace(/[-:T]/g, '');
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', `attachment; filename="pos-backup-${stamp}.json.gz"`);
    res.setHeader('Cache-Control', 'no-store');
    const gz = createGzip();
    gz.pipe(res);
    let bytes = 0;
    let rows = 0;
    const write = (o: unknown) => new Promise<void>((ok) => {
      const line = JSON.stringify(o) + '\n';
      bytes += Buffer.byteLength(line);
      if (gz.write(line)) ok(); else gz.once('drain', ok);
    });
    try {
      await write({ format: 'pos-backup', version: 1, createdAt: new Date().toISOString(), migrations, tables });
      for (const t of tables) {
        for (let offset = 0; ; offset += 500) {
          // row_to_json يحفظ الأنواع كما هي (التواريخ والمصفوفات والبيانات الثنائية) لتُعاد بنفس الشكل
          const chunk = await this.prisma.$queryRawUnsafe<{ r: unknown }[]>(`SELECT row_to_json(x) AS r FROM "${t}" x ORDER BY ctid LIMIT 500 OFFSET ${offset}`);
          if (!chunk.length) break;
          rows += chunk.length;
          await write({ table: t, rows: chunk.map((c) => c.r) });
          if (chunk.length < 500) break;
        }
      }
      await write({ end: true, rows });
      gz.end();
      await this.prisma.backupLog.create({ data: { kind: 'FULL', bytes, rows, byName: p.name } });
    } catch (e) {
      gz.destroy(e as Error);
      throw e;
    }
  }

  @UseGuards(PlatformGuard)
  @Get('platform/backups')
  async backups() {
    return this.prisma.backupLog.findMany({ orderBy: { createdAt: 'desc' }, take: 20 });
  }
}
