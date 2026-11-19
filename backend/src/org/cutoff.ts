import { PrismaService } from '../prisma/prisma.service';
import { DEFAULT_TZ } from './business-day';

/**
 * بداية يوم العمل لكل فرع: إعداد الفرع إن وُجد، وإلا إعداد المنشأة (4:00 ص افتراضيًا).
 * مخزّنة مؤقتًا دقيقة لكل منشأة، وتُمسح عند تعديل الفرع أو المنشأة.
 */
type Cutoffs = {
  company: number;
  of: (branchId: string) => number;
  /** المنطقة الزمنية لفرع (الرياض افتراضيًا) */
  tz: (branchId: string) => string;
};
const cache = new Map<string, { v: Cutoffs; at: number }>();
const TTL = 60_000;

export async function branchCutoffs(prisma: PrismaService, companyId: string): Promise<Cutoffs> {
  const hit = cache.get(companyId);
  if (hit && Date.now() - hit.at < TTL) return hit.v;
  const [co, branches] = await Promise.all([
    prisma.company.findUnique({ where: { id: companyId }, select: { dayCutoffMinutes: true } }),
    prisma.branch.findMany({
      where: { companyId, OR: [{ dayCutoffMinutes: { not: null } }, { timezone: { not: DEFAULT_TZ } }] },
      select: { id: true, dayCutoffMinutes: true, timezone: true },
    }),
  ]);
  const company = co?.dayCutoffMinutes ?? 240;
  const map = new Map(branches.filter((b) => b.dayCutoffMinutes != null).map((b) => [b.id, b.dayCutoffMinutes as number]));
  const zones = new Map(branches.map((b) => [b.id, b.timezone]));
  const v: Cutoffs = { company, of: (branchId) => map.get(branchId) ?? company, tz: (branchId) => zones.get(branchId) ?? DEFAULT_TZ };
  cache.set(companyId, { v, at: Date.now() });
  return v;
}

export function forgetCutoffs(companyId: string) {
  cache.delete(companyId);
}
