/**
 * توصيات موارد الخادم بلغة غير فنية: هل يحتاج الخادم معالجًا أو ذاكرة أو قاعدة بيانات أكبر؟
 * أو هل الموارد أكثر من الحاجة؟ تعتمد على عيّنات كل 5 دقائق (لا لحظة واحدة) حتى لا تُضلّلها ذروة عابرة.
 */
export interface Bucket {
  at: Date;
  cpuAvg: number; // نسبة من المعالج المتاح للخطة (0..100+)
  cpuMax: number;
  memMaxMb: number;
  memLimitMb: number;
  loopP99Ms: number;
  reqCount: number;
  reqP95Ms: number | null;
  err5xx: number;
  dbMs: number | null;
  dbConns: number | null;
  dbMaxConns: number | null;
  dbSizeMb: number | null;
  zatcaPending: number;
  postBacklog: number;
  restarts: number;
}

export type Level = 'ok' | 'info' | 'watch' | 'act';
export interface Advice {
  key: string;
  level: Level;
  resource: 'cpu' | 'memory' | 'database' | 'disk' | 'speed' | 'queues' | 'cost' | 'data';
  title: string;
  why: string;
  todo: string | null;
}

const pctile = (a: number[], p: number) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const avg = (a: number[]) => (a.length ? a.reduce((t, x) => t + x, 0) / a.length : 0);
const r0 = (n: number) => Math.round(n);

const HOW = 'من لوحة الاستضافة (في Render: الخدمة ← Settings ← Instance Type) أو اطلبه من مزوّد الاستضافة';

/** [day] آخر 24 ساعة، [week] آخر 7 أيام */
export function advise(day: Bucket[], week: Bucket[], dbSizeLimitMb: number | null): Advice[] {
  const out: Advice[] = [];
  if (day.length < 12) {
    out.push({
      key: 'data', level: 'info', resource: 'data', title: 'البيانات ما زالت قليلة',
      why: `القياس بدأ منذ ${day.length * 5} دقيقة. التوصيات تصبح موثوقة بعد يوم عمل كامل على الأقل، لأنها تعتمد على أوقات الذروة.`,
      todo: null,
    });
    if (!day.length) return out;
  }

  // ───── الذاكرة ─────
  const limit = day[day.length - 1].memLimitMb;
  const memP95 = pctile(day.map((b) => b.memMaxMb), 95);
  const memPct = limit ? (memP95 / limit) * 100 : 0;
  const restarts = day.reduce((t, b) => t + b.restarts, 0);
  if (memPct >= 90 || (restarts >= 2 && memPct >= 70)) {
    out.push({
      key: 'memory', level: 'act', resource: 'memory', title: 'الذاكرة (RAM) شبه ممتلئة — يُنصح بزيادتها',
      why: `في أوقات الذروة يستهلك الخادم نحو ${r0(memP95)} من ${limit} ميجابايت (${r0(memPct)}%).${restarts ? ` وأُعيد تشغيله ${restarts} مرة خلال 24 ساعة.` : ''} عند امتلائها يتوقف الخادم ويعيد التشغيل، فتتأخر مزامنة الكاشير ولوحة التحكم دقائق.`,
      todo: `ارفع الذاكرة إلى ${limit < 1024 ? '1 جيجابايت' : `${Math.ceil((limit * 2) / 1024)} جيجابايت`} على الأقل ${HOW}.`,
    });
  } else if (memPct >= 75) {
    out.push({
      key: 'memory', level: 'watch', resource: 'memory', title: 'الذاكرة (RAM) تقترب من حدها',
      why: `الذروة نحو ${r0(memP95)} من ${limit} ميجابايت (${r0(memPct)}%). لا مشكلة الآن، لكن زيادة الفروع أو الأجهزة قد تملؤها.`,
      todo: 'راقبها، وخطّط لزيادتها قبل إضافة فروع كثيرة.',
    });
  }

  // ───── المعالج ─────
  const cpuP95 = pctile(day.map((b) => b.cpuAvg), 95);
  const busiest = Math.max(...day.map((b) => b.cpuAvg));
  const lag = pctile(day.map((b) => b.loopP99Ms), 95);
  if (cpuP95 >= 85 || (cpuP95 >= 70 && lag >= 200)) {
    out.push({
      key: 'cpu', level: 'act', resource: 'cpu', title: 'المعالج (CPU) مشغول معظم الوقت — يُنصح بزيادته',
      why: `في أوقات الذروة يعمل المعالج بنحو ${r0(cpuP95)}% من طاقته المتاحة${lag >= 200 ? `، وتتأخر الطلبات داخله حتى ${r0(lag)} مللي ثانية` : ''}. هذا يبطئ المزامنة والتقارير ولوحة التحكم.`,
      todo: `ارفع المعالج (خطة بعدد أنوية أكبر) ${HOW}.`,
    });
  } else if (cpuP95 >= 60) {
    out.push({
      key: 'cpu', level: 'watch', resource: 'cpu', title: 'المعالج (CPU) مرتفع في الذروة',
      why: `يصل إلى نحو ${r0(cpuP95)}% في أوقات الذروة (أعلى قراءة ${r0(busiest)}%). ما زال كافيًا الآن.`,
      todo: 'راقبه، وخطّط لزيادته قبل إضافة فروع كثيرة.',
    });
  }

  // ───── سرعة الاستجابة ─────
  const p95s = day.filter((b) => b.reqCount >= 20 && b.reqP95Ms != null).map((b) => b.reqP95Ms!);
  const slow = pctile(p95s, 90);
  if (p95s.length >= 6 && slow >= 1500) {
    const cause = cpuP95 >= 70 ? 'المعالج' : day.some((b) => (b.dbMs ?? 0) >= 100) ? 'قاعدة البيانات' : 'ضغط الطلبات';
    out.push({
      key: 'speed', level: slow >= 3000 ? 'act' : 'watch', resource: 'speed', title: 'الاستجابة بطيئة في بعض الأوقات',
      why: `أبطأ 5% من الطلبات تستغرق نحو ${(slow / 1000).toFixed(1)} ثانية في أوقات الذروة. السبب الأرجح: ${cause}.`,
      todo: cause === 'المعالج' ? 'زيادة المعالج تحل غالبًا هذه المشكلة.' : cause === 'قاعدة البيانات' ? 'راجع توصية قاعدة البيانات.' : 'راقبها؛ إن استمرت فزِد المعالج.',
    });
  }

  // ───── قاعدة البيانات ─────
  const dbMs = day.filter((b) => b.dbMs != null).map((b) => b.dbMs!);
  const dbP95 = pctile(dbMs, 95);
  const conns = day.filter((b) => b.dbConns != null && b.dbMaxConns).map((b) => (b.dbConns! / b.dbMaxConns!) * 100);
  const connP95 = pctile(conns, 95);
  if (dbP95 >= 200 || connP95 >= 85) {
    out.push({
      key: 'database', level: 'act', resource: 'database', title: 'قاعدة البيانات تحت ضغط — يُنصح بترقيتها',
      why: connP95 >= 85
        ? `الاتصالات المفتوحة تصل إلى ${r0(connP95)}% من الحد المسموح، وعند امتلائها تفشل طلبات.`
        : `الاستعلام البسيط يستغرق ${r0(dbP95)} مللي ثانية في الذروة (المعتاد أقل من 20).`,
      todo: 'ارفع خطة قاعدة البيانات (معالج وذاكرة واتصالات أكثر) من لوحة الاستضافة.',
    });
  } else if (dbP95 >= 50) {
    out.push({
      key: 'database', level: 'watch', resource: 'database', title: 'قاعدة البيانات أبطأ من المعتاد في الذروة',
      why: `الاستعلام البسيط يستغرق ${r0(dbP95)} مللي ثانية في الذروة (المعتاد أقل من 20).`,
      todo: 'راقبها؛ إن زادت فارفع خطة قاعدة البيانات.',
    });
  }

  // ───── مساحة قاعدة البيانات ─────
  const size = day[day.length - 1].dbSizeMb;
  if (size != null && dbSizeLimitMb) {
    const used = (size / dbSizeLimitMb) * 100;
    const old = week.find((b) => b.dbSizeMb != null);
    const days = old ? Math.max(1, (+day[day.length - 1].at - +old.at) / 86400_000) : 0;
    const perDay = old && days >= 1 ? (size - old.dbSizeMb!) / days : 0;
    const left = perDay > 0 ? Math.floor((dbSizeLimitMb - size) / perDay) : null;
    if (used >= 85 || (left != null && left <= 14)) {
      out.push({
        key: 'disk', level: 'act', resource: 'disk', title: 'مساحة قاعدة البيانات توشك على الامتلاء',
        why: `المستخدم ${r0(size)} من ${dbSizeLimitMb} ميجابايت (${r0(used)}%)${left != null ? `، ويكفي نحو ${left} يومًا بمعدل النمو الحالي` : ''}. عند امتلائها تتوقف المزامنة.`,
        todo: 'ارفع مساحة قاعدة البيانات من لوحة الاستضافة.',
      });
    } else if (used >= 70 || (left != null && left <= 45)) {
      out.push({
        key: 'disk', level: 'watch', resource: 'disk', title: 'مساحة قاعدة البيانات تتناقص',
        why: `المستخدم ${r0(used)}%${left != null ? `، ويكفي نحو ${left} يومًا بمعدل النمو الحالي` : ''}.`,
        todo: 'خطّط لزيادة المساحة خلال الشهر القادم.',
      });
    }
  }

  // ───── الطوابير (الهيئة وما بعد المزامنة) ─────
  const recent = day.slice(-6); // آخر نصف ساعة
  if (recent.length >= 6 && recent.every((b) => b.postBacklog > 50 || b.zatcaPending > 500)) {
    const growing = recent[recent.length - 1].zatcaPending + recent[recent.length - 1].postBacklog > recent[0].zatcaPending + recent[0].postBacklog;
    out.push({
      key: 'queues', level: growing ? 'act' : 'watch', resource: 'queues', title: 'أعمال متأخرة في الخلفية',
      why: `منذ نصف ساعة ينتظر ${recent[recent.length - 1].zatcaPending} مستندًا للهيئة و${recent[recent.length - 1].postBacklog} طلبًا للمعالجة${growing ? '، والعدد يزيد' : ''}.`,
      todo: cpuP95 >= 70 ? 'المعالج مشغول: زِده.' : 'راجع تبويب «الأخطاء» ومنصة فاتورة؛ إن لم يظهر سبب فزِد المعالج.',
    });
  }

  // ───── الموارد أكثر من الحاجة (توفير) ─────
  const weekDays = week.length ? (+week[week.length - 1].at - +week[0].at) / 86400_000 : 0;
  if (weekDays >= 3 && !out.some((a) => a.level === 'act' || a.level === 'watch')) {
    const wCpu = Math.max(...week.map((b) => b.cpuMax));
    const wMem = Math.max(...week.map((b) => (b.memLimitMb ? (b.memMaxMb / b.memLimitMb) * 100 : 100)));
    if (wCpu < 20 && wMem < 40) {
      out.push({
        key: 'cost', level: 'info', resource: 'cost', title: 'الموارد أكبر من الحاجة حاليًا',
        why: `خلال ${Math.round(weekDays)} أيام لم يتجاوز المعالج ${r0(wCpu)}% ولا الذاكرة ${r0(wMem)}%.`,
        todo: 'يمكن خفض الخطة لتوفير التكلفة، مع إبقاء هامش لنمو الفروع.',
      });
    }
  }

  if (!out.some((a) => a.level !== 'info')) {
    out.unshift({ key: 'ok', level: 'ok', resource: 'data', title: 'موارد الخادم كافية', why: 'المعالج والذاكرة وقاعدة البيانات ضمن الحدود المريحة في أوقات الذروة.', todo: null });
  }
  const rank: Record<Level, number> = { act: 0, watch: 1, ok: 2, info: 3 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

export { pctile, avg };
