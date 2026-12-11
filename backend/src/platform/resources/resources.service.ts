import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { cpus, hostname } from 'os';
import { readFileSync } from 'fs';
import { IntervalHistogram, monitorEventLoopDelay } from 'perf_hooks';
import { PrismaService } from '../../prisma/prisma.service';
import { advise, Advice, avg, Bucket, pctile } from './advisor';
import { takeHttpStats, takeRouteStats } from './http-stats';
import { withPool } from '../../prisma/prisma.service';
import { mergeRoutes, SLOW_MS } from './route-stats';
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
  /** اتصالات قاعدة البيانات لحظة العيّنة: الكل، نشط، خامل، خامل داخل معاملة، أطول استعلام جارٍ (م.ث) */
  conns: number | null;
  active: number | null;
  idle: number | null;
  idleTx: number | null;
  longestMs: number | null;
}

const SAMPLE_MS = 15_000;
const BUCKET_EVERY = 20; // 20 × 15 ثانية = 5 دقائق
const RING = 480; // ساعتان
const KEEP_DAYS = 35;

/** حجم تجمّع اتصالات Prisma: connection_limit من رابط القاعدة، وإلا الافتراضي (أنوية × 2 + 1) */
export function poolSize(url = process.env.DATABASE_URL ?? ''): { size: number; source: 'url' | 'default' } {
  const m = /[?&]connection_limit=(\d+)/.exec(withPool(url) ?? '');
  const explicit = /[?&]connection_limit=\d+/.test(url) || Number(process.env.DB_POOL_SIZE) > 0;
  if (m && Number(m[1]) > 0) return { size: Number(m[1]), source: explicit ? 'url' : 'default' };
  return { size: cpus().length * 2 + 1, source: 'default' };
}

const readNum = (p: string) => {
  try {
    const v = Number(readFileSync(p, 'utf8').trim());
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
};

/** توصيات الاتصالات بقاعدة البيانات (تُضاف لتوصيات الموارد) */
export function dbAdvice(db: { max: number | null; pool: number; peak: number | null; idleTxBuckets: number; buckets: number; cacheHit: number | null; deadlocks: number; longestMs: number | null }): Advice[] {
  const out: Advice[] = [];
  if (db.max && db.peak != null) {
    const pct = (db.peak / db.max) * 100;
    if (pct >= 85) out.push({ key: 'db-conns', level: 'act', resource: 'database', title: 'اتصالات قاعدة البيانات قاربت الحد', why: `أعلى عدد اتصالات ${db.peak} من ${db.max} المسموح (${Math.round(pct)}%). عند الامتلاء ترفض القاعدة اتصالات جديدة ويتوقف الكاشير عن المزامنة.`, todo: 'ارفع خطة قاعدة البيانات، أو قلّل connection_limit في رابط القاعدة إن كان عدد نسخ الخادم أكثر من واحدة.' });
    else if (pct >= 60) out.push({ key: 'db-conns', level: 'watch', resource: 'database', title: 'اتصالات قاعدة البيانات مرتفعة', why: `أعلى عدد اتصالات ${db.peak} من ${db.max} المسموح (${Math.round(pct)}%).`, todo: 'راقبها؛ إن زادت مع نمو الفروع فكّر في رفع الخطة.' });
  }
  if (db.buckets >= 6 && db.idleTxBuckets / db.buckets >= 0.3) {
    out.push({ key: 'db-idle-tx', level: 'watch', resource: 'database', title: 'اتصالات معلّقة داخل معاملة', why: `ظهرت اتصالات «خاملة داخل معاملة» في ${Math.round((db.idleTxBuckets / db.buckets) * 100)}% من الفترات. هذه تحجز اتصالًا وأقفالًا دون عمل.`, todo: 'يُراجع المطوّر المعاملات الطويلة أو غير المنتهية.' });
  }
  if (db.cacheHit != null && db.cacheHit < 95 && db.buckets >= 6) {
    out.push({ key: 'db-cache', level: 'info', resource: 'database', title: 'نسبة الكاش في القاعدة منخفضة', why: `أدنى نسبة قراءة من الذاكرة ${db.cacheHit}% (الطبيعي فوق 99%). القاعدة تقرأ من القرص كثيرًا فتبطؤ.`, todo: 'قد تحتاج ذاكرة أكبر للقاعدة أو فهارس أفضل للاستعلامات الثقيلة.' });
  }
  if (db.deadlocks > 0) {
    out.push({ key: 'db-deadlocks', level: 'watch', resource: 'database', title: 'تعارضات أقفال في القاعدة', why: `حدثت ${db.deadlocks} حالة deadlock في هذه الفترة؛ تُلغى إحدى العمليتين وتُعاد.`, todo: 'يُراجع المطوّر ترتيب الأقفال في العمليات المتزامنة.' });
  }
  if (db.longestMs != null && db.longestMs >= 30_000) {
    out.push({ key: 'db-long-query', level: 'watch', resource: 'database', title: 'استعلام طويل جدًا', why: `رُصد استعلام جارٍ أكثر من ${Math.round(db.longestMs / 1000)} ثانية.`, todo: 'تحقق من التقارير الكبيرة أو الاستيراد الجماعي وقت الذروة.' });
  }
  return out;
}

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
  /** عدّادات pg_stat_database التراكمية عند آخر ملخّص (لحساب فرق الفترة) */
  private prevPg: { hit: number; read: number; deadlocks: number } | null = null;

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
    let conns: number | null = null, active: number | null = null, idle: number | null = null, idleTx: number | null = null, longestMs: number | null = null;
    try {
      const [c] = await this.prisma.$queryRaw<{ total: number; active: number; idle: number; idle_tx: number; longest: number }[]>`
        SELECT COUNT(*)::int AS total,
               (COUNT(*) FILTER (WHERE state = 'active'))::int AS active,
               (COUNT(*) FILTER (WHERE state = 'idle'))::int AS idle,
               (COUNT(*) FILTER (WHERE state LIKE 'idle in transaction%'))::int AS idle_tx,
               COALESCE(MAX(EXTRACT(EPOCH FROM (now() - query_start)) * 1000) FILTER (WHERE state = 'active' AND pid <> pg_backend_pid()), 0)::int AS longest
        FROM pg_stat_activity WHERE datname = current_database()`;
      if (c) ({ total: conns, active, idle, idle_tx: idleTx, longest: longestMs } = c);
    } catch {
      /* صلاحية العرض ناقصة: نكتفي بالقياس الأساسي */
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
      conns, active, idle, idleTx, longestMs,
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
    // فرق عدّادات القاعدة منذ الملخّص السابق: نسبة الكاش (قراءات من الذاكرة ÷ الكل) والتعارضات
    const [pg] = await this.prisma.$queryRaw<{ hit: bigint; read: bigint; deadlocks: bigint }[]>`
      SELECT blks_hit AS hit, blks_read AS read, deadlocks FROM pg_stat_database WHERE datname = current_database()`.catch(() => [undefined]);
    let cacheHit: number | null = null;
    let deadlocks: number | null = null;
    if (pg) {
      const cur = { hit: Number(pg.hit), read: Number(pg.read), deadlocks: Number(pg.deadlocks) };
      const p = this.prevPg;
      const dh = p ? cur.hit - p.hit : cur.hit;
      const dr = p ? cur.read - p.read : cur.read;
      if (dh >= 0 && dr >= 0 && dh + dr > 0) cacheHit = Math.round((dh / (dh + dr)) * 1000) / 10;
      deadlocks = p && cur.deadlocks >= p.deadlocks ? cur.deadlocks - p.deadlocks : 0;
      this.prevPg = cur;
    }
    const nums = (f: (b: Sample) => number | null) => batch.flatMap((b) => (f(b) != null ? [f(b) as number] : []));
    const maxOf = (a: number[]) => (a.length ? Math.max(...a) : null);
    const lastOf = (a: number[]) => (a.length ? a[a.length - 1] : null);
    const all = batch.flatMap((b) => (b.reqP95Ms != null ? [b.reqP95Ms] : []));
    const routeRows = takeRouteStats(40);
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
        dbConns: db?.conns ?? lastOf(nums((b) => b.conns)),
        dbPeakConns: maxOf(nums((b) => b.conns)),
        dbActive: maxOf(nums((b) => b.active)),
        dbIdle: lastOf(nums((b) => b.idle)),
        dbIdleTx: maxOf(nums((b) => b.idleTx)),
        dbLongestMs: maxOf(nums((b) => b.longestMs)),
        dbCacheHit: cacheHit,
        dbDeadlocks: deadlocks,
        dbMaxConns: db?.max ?? null,
        dbSizeMb: db ? Math.round((Number(db.size) / 1048576) * 10) / 10 : null,
        zatcaPending: q?.zatca ?? 0,
        postBacklog: q?.post ?? 0,
        restarts: this.firstBucket ? 1 : 0,
      },
    });
    this.firstBucket = false;
    if (routeRows.length) {
      const at = new Date();
      await this.prisma.routeMetric.createMany({ data: routeRows.map((r) => ({ instance: this.instance, at, ...r })) });
    }
    // تنظيف يومي تقريبًا (مرة كل 288 ملخصًا)
    if (Math.random() < 1 / 288) {
      const old = { at: { lt: new Date(Date.now() - KEEP_DAYS * 86400_000) } };
      await this.prisma.serverMetric.deleteMany({ where: old });
      await this.prisma.routeMetric.deleteMany({ where: old });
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

    let points: { at: Date; cpu: number; cpuMax: number; memMb: number; reqP95Ms: number | null; reqCount: number; dbMs: number | null; loopP99Ms: number; dbConns: number | null; dbActive: number | null }[];
    if (range === '1h') {
      points = this.ring.filter((s) => +s.at >= Date.now() - 3600_000).map((s) => ({
        at: s.at, cpu: s.cpu, cpuMax: s.cpu, memMb: s.memMb, reqP95Ms: s.reqP95Ms, reqCount: s.reqCount, dbMs: s.dbMs, loopP99Ms: s.loopP99Ms, dbConns: s.conns, dbActive: s.active,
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
        dbConns: g.some((r) => (r.dbPeakConns ?? r.dbConns) != null) ? Math.max(...g.map((r) => r.dbPeakConns ?? r.dbConns ?? 0)) : null,
        dbActive: g.some((r) => r.dbActive != null) ? Math.max(...g.map((r) => r.dbActive ?? 0)) : null,
      }));
    }
    const last = this.ring[this.ring.length - 1] ?? null;
    const lastDb = dayRows[dayRows.length - 1] ?? null;

    // مدى الفترة المختارة لأبطأ الشاشات وإحصاءات القاعدة
    const since = new Date(Date.now() - (range === '1h' ? 3600_000 : range === '24h' ? 86400_000 : range === '7d' ? 7 * 86400_000 : 30 * 86400_000));
    const grouped = await this.prisma.routeMetric.groupBy({
      by: ['method', 'route'],
      where: { at: { gte: since } },
      _sum: { count: true, sumMs: true, slow: true, err5xx: true },
      _max: { p95Ms: true, maxMs: true },
    });
    const routes = mergeRoutes(grouped.map((g) => ({
      method: g.method, route: g.route, count: g._sum.count ?? 0, sumMs: g._sum.sumMs ?? 0, slow: g._sum.slow ?? 0,
      err5xx: g._sum.err5xx ?? 0, p95Ms: g._max.p95Ms ?? 0, maxMs: g._max.maxMs ?? 0,
    }))).slice(0, 30);
    const dbRows = range === '1h' ? dayRows.filter((r) => +r.at >= +since) : range === '24h' ? dayRows : range === '7d' ? weekRows
      : await this.prisma.serverMetric.findMany({ where: { at: { gte: since } }, orderBy: { at: 'asc' }, select: { dbConns: true, dbPeakConns: true, dbCacheHit: true, dbDeadlocks: true, dbLongestMs: true, dbIdleTx: true } });
    const peakConns = dbRows.length ? Math.max(0, ...dbRows.map((r) => r.dbPeakConns ?? r.dbConns ?? 0)) : null;
    const connVals = dbRows.flatMap((r) => (r.dbConns != null ? [r.dbConns] : []));
    const hits = dbRows.flatMap((r) => (r.dbCacheHit != null ? [r.dbCacheHit] : []));
    const pool = poolSize();
    const db = {
      now: last && last.conns != null ? { total: last.conns, active: last.active, idle: last.idle, idleTx: last.idleTx, longestMs: last.longestMs } : null,
      max: lastDb?.dbMaxConns ?? null,
      pool: pool.size,
      poolSource: pool.source,
      peak: peakConns,
      avg: connVals.length ? Math.round(avg(connVals) * 10) / 10 : null,
      cacheHit: hits.length ? Math.round(Math.min(...hits) * 10) / 10 : null,
      cacheHitAvg: hits.length ? Math.round(avg(hits) * 10) / 10 : null,
      deadlocks: dbRows.reduce((t, r) => t + (r.dbDeadlocks ?? 0), 0),
      longestMs: dbRows.length ? Math.max(0, ...dbRows.map((r) => r.dbLongestMs ?? 0)) : null,
      idleTxBuckets: dbRows.filter((r) => (r.dbIdleTx ?? 0) > 0).length,
      buckets: dbRows.length,
    };
    const extra = dbAdvice(db);
    return {
      range,
      instance: this.instance,
      limits: { cpuCores: cpu.cores, cpuSource: cpu.source, memoryMb: mem.mb, memorySource: mem.source, dbSizeMb: dbSizeLimitMb(), dbMaxConns: lastDb?.dbMaxConns ?? null },
      now: last && {
        at: last.at, cpu: last.cpu, memMb: last.memMb, reqP95Ms: last.reqP95Ms, dbMs: last.dbMs,
        dbSizeMb: lastDb?.dbSizeMb ?? null, dbConns: lastDb?.dbConns ?? null, zatcaPending: lastDb?.zatcaPending ?? 0, postBacklog: lastDb?.postBacklog ?? 0,
      },
      points,
      advice: [...extra, ...advice],
      db,
      routes,
      slowMs: SLOW_MS,
    };
  }
}
