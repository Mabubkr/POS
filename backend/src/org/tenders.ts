import { Prisma, PrismaClient } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

/** طرق الدفع الافتراضية لمنشأة جديدة */
export const DEFAULT_TENDERS = [
  { code: 'CASH', name: 'نقدًا', nameEn: 'Cash', kind: 'CASH', sortOrder: 0 },
  { code: 'MADA', name: 'مدى', nameEn: 'mada', kind: 'CARD', sortOrder: 1 },
  { code: 'CARD', name: 'فيزا / ماستركارد', nameEn: 'Visa / Mastercard', kind: 'CARD', sortOrder: 2 },
  { code: 'ONLINE', name: 'مدفوع أونلاين', nameEn: 'Paid online', kind: 'ONLINE', sortOrder: 3 },
] as const;

/** يُنشئ الطرق الافتراضية لمنشأة لا طرق لها (منشأة جديدة أو بيانات تجريبية) */
export async function ensureTenders(db: Db, companyId: string) {
  if (await db.tender.count({ where: { companyId } })) return;
  await db.tender.createMany({ data: DEFAULT_TENDERS.map((t) => ({ ...t, companyId })), skipDuplicates: true });
}

export interface TenderTotal { tenderId: string | null; code: string; name: string; kind: string; count: number; total: number }

/** صافي المقبوضات لكل طريقة دفع (المدفوعة ناقص المرتجعة) — أساس ترحيل الحسابات الوسيطة في SAP */
export async function tenderTotals(db: Db, paid: Prisma.OrderWhereInput, refunded: Prisma.OrderWhereInput): Promise<TenderTotal[]> {
  const [p, r] = await Promise.all([
    db.payment.groupBy({ by: ['tenderId', 'method'], where: { order: paid }, _sum: { amount: true }, _count: true }),
    db.payment.groupBy({ by: ['tenderId', 'method'], where: { order: refunded }, _sum: { amount: true } }),
  ]);
  const ids = [...new Set([...p, ...r].map((x) => x.tenderId).filter((x): x is string => !!x))];
  const tenders = ids.length
    ? await db.tender.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, name: true, kind: true, sortOrder: true } })
    : [];
  const rows = new Map<string, TenderTotal & { sort: number }>();
  const add = (tenderId: string | null, method: string, amount: number, count: number) => {
    const t = tenderId ? tenders.find((x) => x.id === tenderId) : undefined;
    const key = tenderId ?? `-${method}`;
    const row = rows.get(key) ?? { tenderId, code: t?.code ?? method, name: t?.name ?? method, kind: t?.kind ?? method, count: 0, total: 0, sort: t?.sortOrder ?? 99 };
    row.total += amount;
    row.count += count;
    rows.set(key, row);
  };
  for (const x of p) add(x.tenderId, x.method, x._sum.amount ?? 0, x._count);
  for (const x of r) add(x.tenderId, x.method, -(x._sum.amount ?? 0), 0);
  return [...rows.values()].sort((a, b) => a.sort - b.sort || b.total - a.total).map(({ sort: _s, ...t }) => t);
}
