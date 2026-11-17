import { cpus, totalmem } from 'os';
import { readFileSync } from 'fs';

/**
 * حدود الخادم الفعلية (ما تسمح به خطة الاستضافة، لا عتاد الجهاز المضيف):
 * من cgroup في الحاويات (Render وغيرها)، أو من متغيرات البيئة إن ضُبطت، وإلا عتاد الجهاز.
 */
const read = (p: string) => {
  try {
    return readFileSync(p, 'utf8').trim();
  } catch {
    return null;
  }
};

export function cpuLimit(): { cores: number; source: string } {
  const env = Number(process.env.SERVER_CPU_CORES);
  if (env > 0) return { cores: env, source: 'env' };
  const v2 = read('/sys/fs/cgroup/cpu.max'); // "100000 100000" أو "max 100000"
  if (v2) {
    const [q, p] = v2.split(/\s+/);
    if (q !== 'max' && Number(q) > 0 && Number(p) > 0) return { cores: Number(q) / Number(p), source: 'cgroup' };
  }
  const q1 = Number(read('/sys/fs/cgroup/cpu/cpu.cfs_quota_us'));
  const p1 = Number(read('/sys/fs/cgroup/cpu/cpu.cfs_period_us'));
  if (q1 > 0 && p1 > 0) return { cores: q1 / p1, source: 'cgroup' };
  return { cores: cpus().length || 1, source: 'host' };
}

export function memoryLimitMb(): { mb: number; source: string } {
  const env = Number(process.env.SERVER_MEMORY_MB);
  if (env > 0) return { mb: env, source: 'env' };
  const v2 = read('/sys/fs/cgroup/memory.max');
  if (v2 && v2 !== 'max' && Number(v2) > 0 && Number(v2) < 2 ** 50) return { mb: Math.round(Number(v2) / 1048576), source: 'cgroup' };
  const v1 = Number(read('/sys/fs/cgroup/memory/memory.limit_in_bytes'));
  if (v1 > 0 && v1 < 2 ** 50) return { mb: Math.round(v1 / 1048576), source: 'cgroup' };
  return { mb: Math.round(totalmem() / 1048576), source: 'host' };
}

/** حد حجم قاعدة البيانات في الخطة (Render المجانية 1 جيجا) — يُضبط بـ DB_SIZE_LIMIT_MB */
export const dbSizeLimitMb = () => Number(process.env.DB_SIZE_LIMIT_MB) || null;
