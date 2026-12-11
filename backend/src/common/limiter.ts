/** يسمح بعدد محدود من المهام المتزامنة فقط؛ الباقي ينتظر دوره (لا يحجز كل اتصالات القاعدة لطلب واحد) */
export function limiter(max: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async function run<T>(fn: () => Promise<T>): Promise<T> {
    if (running >= max) await new Promise<void>((r) => waiting.push(r));
    running++;
    try {
      return await fn();
    } finally {
      running--;
      waiting.shift()?.();
    }
  };
}
