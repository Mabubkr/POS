import { Prisma } from '@prisma/client';
import { Fx } from '../inventory/fx';
import { JLine, businessDay, journal, move, nextNumber } from '../inventory/ledger';
import { flowOf, pettyDecision } from './flow';

type Tx = Prisma.TransactionClient;

/** ما يرسله الكاشير مع حركة النقد PETTY_PURCHASE */
export interface PettyInput {
  vendorName?: string | null;
  lines: { itemId: string; quantity: string; total: number }[];
}

export const PETTY_REASON = 'PETTY_PURCHASE';

/**
 * تُنشأ مع حركة النقد في المعاملة نفسها. النقد خرج من الدرج فعلًا، فالحركة تُقبل دائمًا،
 * والمشتريات تُعتمد فورًا (تدخل المخزون) أو تنتظر المحاسب حسب الإعداد، أو تنتظره لأن بياناتها لا تُقبل.
 */
export async function createPetty(
  tx: Tx,
  m: { id: string; companyId: string; branchId: string; shiftId: string; userId: string; amount: number; createdAt: Date; businessDate: Date },
  input: PettyInput | null | undefined,
) {
  const company = await tx.company.findUniqueOrThrow({ where: { id: m.companyId }, select: { supplyFlow: true } });
  const flow = flowOf(company.supplyFlow).pettyPurchase;
  const raw = input?.lines ?? [];
  const items = await tx.inventoryItem.findMany({
    where: { companyId: m.companyId, id: { in: raw.map((l) => l.itemId) } },
    select: { id: true },
  });
  const known = new Set(items.map((i) => i.id));
  const problems: string[] = [];
  const lines = raw.filter((l) => {
    if (!known.has(l.itemId)) { problems.push('صنف غير معروف'); return false; }
    let q: Fx;
    try { q = Fx.of(l.quantity); } catch { problems.push('كمية غير صالحة'); return false; }
    if (!q.isPos() || !(l.total > 0)) { problems.push('كمية أو مبلغ غير صالح'); return false; }
    return true;
  });
  if (!lines.length) problems.push('لا أصناف');
  const sum = lines.reduce((s, l) => s + l.total, 0);
  if (lines.length && sum !== m.amount) problems.push(`مجموع الأصناف ${sum / 100} لا يساوي المبلغ ${m.amount / 100}`);

  const d = problems.length ? { status: 'PENDING' as const, reason: 'INVALID' as const } : pettyDecision(flow, m.amount, false);
  const p = await tx.pettyPurchase.create({
    data: {
      id: m.id, companyId: m.companyId, branchId: m.branchId, shiftId: m.shiftId,
      number: await nextNumber(tx, m.companyId, 'PETTY_PURCHASE', 'PP'),
      vendorName: input?.vendorName?.trim() || null, total: m.amount,
      status: d.status, pendingReason: d.reason, problem: problems.length ? [...new Set(problems)].join('، ') : null,
      createdById: m.userId, createdAt: m.createdAt, businessDate: m.businessDate,
      lines: { create: lines.map((l) => ({ itemId: l.itemId, quantity: Fx.of(l.quantity).toFixed(4), total: l.total })) },
    },
  });
  if (d.status === 'APPROVED') await postPetty(tx, p.id, null);
  return p;
}

/**
 * إدخال المشتريات المخزون بسعرها (يدخل متوسط التكلفة وتقرير المشتريات):
 * من المخزون ١٣٠٠ إلى النقدية ١١٠٠، والفرق بين مبلغ الإيصال وقيمة المخزون (عند رصيد سالب) إلى فروق التكلفة.
 */
export async function postPetty(tx: Tx, id: string, userId: string | null) {
  const p = await tx.pettyPurchase.findUniqueOrThrow({ where: { id }, include: { lines: { include: { item: { select: { shelfLifeDays: true } } } } } });
  if (p.postedAt) return;
  const now = new Date();
  const jl: JLine[] = [];
  for (const l of p.lines) {
    const qty = Fx.of(l.quantity);
    const shelf = l.item.shelfLifeDays;
    const posted = (await move(
      tx,
      {
        companyId: p.companyId, branchId: p.branchId, itemId: l.itemId, type: 'PURCHASE', refType: 'PETTY_PURCHASE', refId: p.id, refLineId: l.id,
        userId: userId ?? p.createdById, note: p.vendorName ?? undefined, expiryDate: shelf ? new Date(now.getTime() + shelf * 86400_000) : null,
      },
      { kind: 'receive', qty, unitCost: Fx.of(l.total).div(qty), exactCounterpart: l.total },
    ))!;
    jl.push({ account: '1300', amount: posted.inventory, branchId: p.branchId, itemId: l.itemId });
    jl.push({ account: '5400', amount: posted.variance, branchId: p.branchId });
  }
  jl.push({ account: '1100', amount: -p.lines.reduce((s, l) => s + l.total, 0), branchId: p.branchId });
  await journal(tx, { companyId: p.companyId, branchId: p.branchId, date: await businessDay(tx, p.companyId, p.branchId, now), refType: 'PETTY_PURCHASE', refId: p.id, memo: `مشتريات نقدية ${p.number}${p.vendorName ? ` — ${p.vendorName}` : ''}`, lines: jl });
  await tx.pettyPurchase.update({ where: { id }, data: { postedAt: now } });
}
