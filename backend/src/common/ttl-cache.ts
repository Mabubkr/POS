/**
 * كاش قصير العمر لحسابات ثقيلة تقرؤها عدة طلبات متطابقة (تقرير المبيعات):
 *  • نتيجة حديثة (أقل من ttlMs) تُعاد دون لمس القاعدة؛
 *  • طلبان متطابقان في وقت واحد يشتركان في حساب واحد؛
 *  • الأخطاء لا تُخزَّن؛ وttlMs ≤ 0 يعني بلا كاش إطلاقًا (الاختبارات والتطوير).
 */
export function ttlCache<T>(max = 200) {
  const done = new Map<string, { at: number; v: T }>();
  const inflight = new Map<string, Promise<T>>();
  return (key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> => {
    if (!(ttlMs > 0)) return fn();
    const hit = done.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return Promise.resolve(hit.v);
    const running = inflight.get(key);
    if (running) return running;
    const p = fn()
      .then((v) => {
        done.delete(key);
        done.set(key, { at: Date.now(), v });
        while (done.size > max) done.delete(done.keys().next().value as string);
        return v;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  };
}

/** مدة الكاش بالمللي ثانية: REPORT_CACHE_MS إن ضُبط، وإلا 30 ثانية على الإنتاج فقط */
export function reportCacheMs(): number {
  const v = process.env.REPORT_CACHE_MS;
  if (v !== undefined && v !== '') return Math.max(0, Number(v) || 0);
  return process.env.NODE_ENV === 'production' ? 30_000 : 0;
}
