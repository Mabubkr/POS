import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { hostname } from 'os';
import { readFileSync } from 'fs';
import { IntervalHistogram, monitorEventLoopDelay } from 'perf_hooks';
import { PrismaService } from '../../prisma/prisma.service';
import { advise, avg, Bucket, pctile } from './advisor';
import { takeHttpStats } from './http-stats';
import { cpuLimit, dbSizeLimitMb, memoryLimitMb } from './limits';

/**
 * موارد الخادم: عيّنة كل 15 ثانية (المعالج، الذاكرة، تأخر المعالجة، الطلبات، قاعدة البيانات) في الذاكرة
 * لآخر ساعتين، وملخّص كل 5 دقائق في قاعدة البيانات لـ 35 يومًا (ServerMetric) — للرسوم والتوصيات.
 * الكلفة: استعلام بسيط كل 15 ثانية واستعلامان كل 5 دقائق.
 */
interface Sample {
  at: Date;
  cpu: number; // % من المعالج المتاح للخطة
  memMb: number;
  heapMb: number;
  loopP99Ms: number;
  reqCount: number;
  reqP95Ms: number | null;
  err5xx: number;
  dbMs: number | null;
}

const SAMPLE_MS = 15_000;
const BUCKET_EVERY = 20; // 20 × 15 ثانية = 5 دقائق
const RING = 480; // ساعتان
const KEEP_DAYS = 35;

const readNum = (p: string) => {
  try {
    const v = Number(readFileSync(p, 'utf8').trim());
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
};

@Injectable()
export class ResourcesService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Resources');
  readonly instance = process.env.RENDER_INSTANCE_ID ?? hostname();
  private timer?: NodeJS.Timeout;
  private loop?: IntervalHistogram;
  private lastCpu = process.cpuUsage();
  private lastAt = process.hrtime.bigint();
  private ring: Sample[] = [];
  private sinceBucket: Sample[] = [];
  private firstBucket = true;

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    this.loop = monitorEventLoopDelay({ resolution: 20 });
    this.loop.enable();
    this.timer = setInterval(() => this.tick().catch((e) => this.log.warn((e as Error).message)), SAMPLE_MS);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.loop?.disable();
  }

  /** الذاكرة المستخدمة: ذاكرة الحاوية كلها إن عُرفت (ما تحاسب عليه الاستضافة)، وإلا ذاكرة العملية */
  private memUsedMb() {
    const c = readNum('/sys/fs/cgroup/memory.current') ?? readNum('/sys/fs/cgroup/memory/memory.usage_in_bytes');
    return Math.round((c ?? process.memoryUsage().rss) / 1048576);
  }

  async sample(): Promise<Sample> {
    const now = process.hrtime.bigint();
    const cpu = process.cpuUsage(this.lastCpu);
    const wallUs = Number(now - this.lastAt) / 1000;
    this.lastCpu = process.cpuUsage();
    this.lastAt = now;
    const cores = cpuLimit().cores;
    const http = takeHttpStats();
    let dbMs: number | null = null;
    try {
      const t0 = Date.now();
      await this.prisma.$queryRaw`SELECT 1`;
      dbMs = Date.now() - t0;
    } catch {
      dbMs = null;
    }
    const loopP99 = this.loop ? this.loop.percentile(99) / 1e6 : 0;
    this.loop?.reset();
    return {
      at: new Date(),
      cpu: wallUs > 0 ? Math.round((((cpu.user + cpu.system) / wallUs) * 100 * 10) / cores) / 10 : 0,
      memMb: this.memUsedMb(),
      heapMb: Math.round(process.memoryUsage().heapUsed / 1048576),
      loopP99Ms: Math.round(loopP99 * 10) / 10,
      reqCount: http.durations.length,
      reqP95Ms: http.durations.length ? Math.round(pctile(http.durations, 95)) : null,
      err5xx: http.errors5xx,
      dbMs,
    };
  }

  private async tick() {
    const s = await this.sample();
    this.ring.push(s);
    if (this.ring.length > RING) this.ring.shift();
    this.sinceBucket.push(s);
    if (this.sinceBucket.length >= BUCKET_EVERY) {
      const batch = this.sinceBucket;
      this.sinceBucket = [];
      await this.saveBucket(batch);
    }
  }

  private async saveBucket(batch: Sample[]) {
    const [db] = await this.prisma.$queryRaw<{ conns: number; max: number; size: bigint }[]>`
      SELECT (SELECT COUNT(*)::int FROM pg_stat_activity WHERE datname = current_database()) AS conns,
             current_setting('max_connections')::int AS max, pg_database_size(current_database()) AS size`.catch(() => [undefined]);
    const [q] = await this.prisma.$queryRaw<{ zatca: number; post: number }[]>`
      SELECT (SELECT COUNT(*)::int FROM "ZatcaDocument" WHERE status = 'PENDING') AS zatca,
             (SELECT COUNT(*)::int FROM "Order" WHERE "postedAt" IS NULL) AS post`.catch(() => [undefined]);
    const all = batch.flatMap((b) => (b.reqP95Ms != null ? [b.reqP95Ms] : []));
    await this.prisma.serverMetric.create({
      data: {
        instance: this.instance,
        at: new Date(),
        cpuAvg: Math.round(avg(batch.map((b) => b.cpu)) * 10) / 10,
        cpuMax: Math.max(...batch.map((b) => b.cpu)),
        memMaxMb: Math.max(...batch.map((b) => b.memMb)),
        memLimitMb: memoryLimitMb().mb,
        heapMb: Math.max(...batch.map((b) => b.heapMb)),
        loopP99Ms: Math.max(...batch.map((b) => b.loopP99Ms)),
        reqCount: batch.reduce((t, b) => t + b.reqCount, 0),
        reqP95Ms: all.length ? Math.max(...all) : null,
        err5xx: batch.reduce((t, b) => t + b.err5xx, 0),
        dbMs: pctile(batch.flatMap((b) => (b.dbMs != null ? [b.dbMs] : [])), 95) || null,
        dbConns: db?.conns ?? null,
        dbMaxConns: db?.max ?? null,
        dbSizeMb: db ? Math.round((Number(db.size) / 1048576) * 10) / 10 : null,
        zatcaPending: q?.zatca ?? 0,
        postBacklog: q?.post ?? 0,
        restarts: this.firstBucket ? 1 : 0,
      },
    });
    this.firstBucket = false;
    // تنظيف يومي تقريبًا (مرة كل 288 ملخصًا)
    if (Math.random() < 1 / 288) {
      await this.prisma.serverMetric.deleteMany({ where: { at: { lt: new Date(Date.now() - KEEP_DAYS * 86400_000) } } });
    }
  }

  private toBucket(r: Awaited<ReturnType<PrismaService['serverMetric']['findMany']>>[number]): Bucket {
    return { ...r, at: r.at };
  }

  /** الرسوم والحدود والتوصيات */
  async report(range: '1h' | '24h' | '7d' | '30d') {
    const cpu = cpuLimit();
    const mem = memoryLimitMb();
    const dayRows = await this.prisma.serverMetric.findMany({ where: { at: { gte: new Date(Date.now() - 86400_000) } }, orderBy: { at: 'asc' } });
    const weekRows = await this.prisma.serverMetric.findMany({ where: { at: { gte: new Date(Date.now() - 7 * 86400_000) } }, orderBy: { at: 'asc' } });
    const advice = advise(dayRows.map((r) => this.toBucket(r)), weekRows.map((r) => this.toBucket(r)), dbSizeLimitMb());

    let points: { at: Date; cpu: number; cpuMax: number; memMb: number; reqP95Ms: number | null; reqCount: number; dbMs: number | null; loopP99Ms: number }[];
    if (range === '1h') {
      points = this.ring.filter((s) => +s.at >= Date.now() - 3600_000).map((s) => ({
        at: s.at, cpu: s.cpu, cpuMax: s.cpu, memMb: s.memMb, reqP95Ms: s.reqP95Ms, reqCount: s.reqCount, dbMs: s.dbMs, loopP99Ms: s.loopP99Ms,
      }));
    } else {
      const ms = range === '24h' ? 86400_000 : range === '7d' ? 7 * 86400_000 : 30 * 86400_000;
      const rows = range === '24h' ? dayRows : range === '7d' ? weekRows
        : await this.prisma.serverMetric.findMany({ where: { at: { gte: new Date(Date.now() - ms) } }, orderBy: { at: 'asc' } });
      // 7 و30 يومًا: ساعة لكل نقطة (المتوسط، وأعلى قراءة)
      const step = range === '24h' ? 5 * 60_000 : 3600_000;
      const groups = new Map<number, typeof rows>();
      for (const r of rows) {
        const k = Math.floor(+r.at / step) * step;
        groups.set(k, [...(groups.get(k) ?? []), r]);
      }
      points = [...groups.entries()].map(([k, g]) => ({
        at: new Date(k),
        cpu: Math.round(avg(g.map((r) => r.cpuAvg)) * 10) / 10,
        cpuMax: Math.max(...g.map((r) => r.cpuMax)),
        memMb: Math.max(...g.map((r) => r.memMaxMb)),
        reqP95Ms: g.some((r) => r.reqP95Ms != null) ? Math.max(...g.map((r) => r.reqP95Ms ?? 0)) : null,
        reqCount: g.reduce((t, r) => t + r.reqCount, 0),
        dbMs: g.some((r) => r.dbMs != null) ? Math.max(...g.map((r) => r.dbMs ?? 0)) : null,
        loopP99Ms: Math.max(...g.map((r) => r.loopP99Ms)),
      }));
    }
    const last = this.ring[this.ring.length - 1] ?? null;
    const lastDb = dayRows[dayRows.length - 1] ?? null;
    return {
      range,
      instance: this.instance,
      limits: { cpuCores: cpu.cores, cpuSource: cpu.source, memoryMb: mem.mb, memorySource: mem.source, dbSizeMb: dbSizeLimitMb(), dbMaxConns: lastDb?.dbMaxConns ?? null },
      now: last && {
        at: last.at, cpu: last.cpu, memMb: last.memMb, reqP95Ms: last.reqP95Ms, dbMs: last.dbMs,
        dbSizeMb: lastDb?.dbSizeMb ?? null, dbConns: lastDb?.dbConns ?? null, zatcaPending: lastDb?.zatcaPending ?? 0, postBacklog: lastDb?.postBacklog ?? 0,
      },
      points,
      advice,
    };
  }
}
