/**
 * موارد الخادم: توصيات بلغة غير فنية من ملخّصات كل 5 دقائق، والعيّنة والتقرير يعملان على قاعدة حقيقية.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { advise, Bucket } from '../src/platform/resources/advisor';
import { startApp, Ctx } from './helpers';
import { ResourcesService } from '../src/platform/resources/resources.service';

const base: Bucket = {
  at: new Date(), cpuAvg: 10, cpuMax: 20, memMaxMb: 150, memLimitMb: 512, loopP99Ms: 20, reqCount: 100, reqP95Ms: 80,
  err5xx: 0, dbMs: 3, dbConns: 5, dbMaxConns: 100, dbSizeMb: 200, zatcaPending: 0, postBacklog: 0, restarts: 0,
};
/** يوم من الملخّصات (288) بقيم ثابتة مع تعديل لجزء منها (الذروة) */
function day(patch: Partial<Bucket> = {}, peakShare = 0.2, start = Date.now() - 86400_000): Bucket[] {
  return Array.from({ length: 288 }, (_, i) => ({ ...base, at: new Date(start + i * 300_000), ...(i >= 288 * (1 - peakShare) ? patch : {}) }));
}
const keyLevel = (a: ReturnType<typeof advise>) => a.map((x) => `${x.key}:${x.level}`);

describe('توصيات موارد الخادم', () => {
  it('بيانات قليلة: تنبيه بأن التوصيات تحتاج يومًا', () => {
    const a = advise(day().slice(0, 4), [], null);
    assert.equal(a[0].key, 'ok');
    assert.ok(keyLevel(a).includes('data:info'));
  });

  it('خادم مرتاح: «الموارد كافية»', () => {
    assert.deepEqual(keyLevel(advise(day(), day(), 1024)), ['ok:ok']);
  });

  it('الذاكرة قرب الامتلاء في الذروة: زيادة الذاكرة، بالرقم المقترح', () => {
    const a = advise(day({ memMaxMb: 480 }), [], null);
    assert.equal(a[0].key, 'memory');
    assert.equal(a[0].level, 'act');
    assert.match(a[0].todo ?? '', /1 جيجابايت/);
    assert.match(a[0].why, /480 من 512/);
  });

  it('إعادات تشغيل متكررة مع ذاكرة مرتفعة: زيادة الذاكرة', () => {
    const d = day({ memMaxMb: 380 });
    d[10].restarts = 1;
    d[200].restarts = 1;
    assert.equal(advise(d, [], null).find((x) => x.key === 'memory')?.level, 'act');
  });

  it('المعالج مشغول في الذروة: زيادة المعالج، ومع البطء يُذكر السبب', () => {
    const a = advise(day({ cpuAvg: 92, cpuMax: 100, loopP99Ms: 300, reqP95Ms: 2500 }), [], null);
    assert.equal(a.find((x) => x.key === 'cpu')?.level, 'act');
    assert.match(a.find((x) => x.key === 'speed')?.why ?? '', /المعالج/);
  });

  it('مساحة قاعدة البيانات: تقدير الأيام المتبقية من معدل النمو', () => {
    const week = Array.from({ length: 7 * 288 }, (_, i) => ({ ...base, at: new Date(Date.now() - 7 * 86400_000 + i * 300_000), dbSizeMb: 700 + (i / 288) * 30 }));
    const d = week.slice(-288);
    const a = advise(d, week, 1024);
    const disk = a.find((x) => x.key === 'disk');
    assert.ok(disk, JSON.stringify(a));
    assert.match(disk!.why, /يكفي نحو \d+ يومًا/);
  });

  it('أسبوع هادئ جدًا: يمكن خفض الخطة', () => {
    const week = Array.from({ length: 4 * 288 }, (_, i) => ({ ...base, at: new Date(Date.now() - 4 * 86400_000 + i * 300_000), cpuMax: 8, memMaxMb: 120 }));
    const a = advise(week.slice(-288), week, null);
    assert.ok(keyLevel(a).includes('cost:info'), JSON.stringify(keyLevel(a)));
  });

  it('أعمال متأخرة تزيد منذ نصف ساعة', () => {
    const d = day();
    d.slice(-6).forEach((b, i) => { b.zatcaPending = 600 + i * 100; });
    assert.equal(advise(d, [], null).find((x) => x.key === 'queues')?.level, 'act');
  });
});

describe('جامع موارد الخادم', () => {
  let c: Ctx;
  before(async () => { c = await startApp(); });
  after(async () => { await c.close(); });

  it('العيّنة والتقرير', async () => {
    const r = c.app.get(ResourcesService);
    await fetch(`${c.base}/health`).catch(() => undefined);
    const s = await r.sample();
    assert.ok(s.memMb > 0 && s.cpu >= 0 && s.dbMs != null);
    const rep = await r.report('24h');
    assert.ok(rep.limits.cpuCores > 0 && rep.limits.memoryMb > 0);
    assert.ok(Array.isArray(rep.points) && rep.advice.length >= 1);
  });
});
