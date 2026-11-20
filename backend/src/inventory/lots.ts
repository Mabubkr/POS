import { Prisma, PrismaClient } from '@prisma/client';
import { Fx } from './fx';

type Db = PrismaClient | Prisma.TransactionClient;

/** حركات الوارد التي تكوّن دفعة (لا يُعدّ إلغاء الطلب ولا فرق الجرد دفعة جديدة) */
export const LOT_TYPES = ['OPENING', 'PURCHASE', 'PRODUCTION_IN', 'TRANSFER_IN', 'SUPPLY_RECEIPT'] as const;

export interface Lot {
  /** YYYY-MM-DD أو null إن لم تُعرف الصلاحية */
  expiryDate: string | null;
  qty: Fx;
  receivedAt: Date;
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/**
 * الدفعات الباقية في الموقع لكل صنف، دون تتبّع الدفعة في كل عملية بيع:
 * نأخذ الواردات الحديثة حتى تغطي الرصيد (ومعها هامش أقدم منها)، ونعدّ الفرق بين مجموعها
 * والرصيد قد خرج بالأقرب انتهاءً (FEFO)، فما يبقى هو الدفعات الموجودة.
 * انتهاء الدفعة من تاريخها المسجّل عند الاستلام، أو تاريخ الحركة + صلاحية الصنف.
 * الناتج مرتب بالأقرب انتهاءً، وما لا تُعرف صلاحيته في الآخر.
 */
export async function lotsOnHand(db: Db, companyId: string, branchId: string, itemIds?: string[]): Promise<Map<string, Lot[]>> {
  const levels = await db.stockLevel.findMany({
    where: { branchId, quantity: { gt: 0 }, ...(itemIds ? { itemId: { in: itemIds } } : {}) },
    select: { itemId: true, quantity: true, item: { select: { shelfLifeDays: true, companyId: true } } },
  });
  const out = new Map<string, Lot[]>();
  for (const lv of levels) {
    if (lv.item.companyId !== companyId) continue;
    const onHand = Fx.of(lv.quantity.toString());
    const reach = onHand.mul(3);
    const shelf = lv.item.shelfLifeDays;
    const lots: Lot[] = [];
    let total = Fx.ZERO;
    let cursor: Date | undefined;
    for (let page = 0; page < 4 && total.cmp(reach) < 0; page++) {
      const batch = await db.stockMovement.findMany({
        where: { branchId, itemId: lv.itemId, type: { in: [...LOT_TYPES] }, quantity: { gt: 0 }, ...(cursor ? { createdAt: { lt: cursor } } : {}) },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: { quantity: true, expiryDate: true, createdAt: true },
      });
      for (const m of batch) {
        const q = Fx.of(m.quantity.toString());
        const exp = m.expiryDate ?? (shelf ? new Date(m.createdAt.getTime() + shelf * 86400_000) : null);
        lots.push({ expiryDate: exp ? ymd(exp) : null, qty: q, receivedAt: m.createdAt });
        total = total.add(q);
        if (total.cmp(reach) >= 0) break;
      }
      if (batch.length < 50) break;
      cursor = batch[batch.length - 1].createdAt;
    }
    // رصيد لا تفسّره الواردات (جرد بالزيادة مثلًا): دفعة مجهولة الصلاحية
    if (total.cmp(onHand) < 0) {
      lots.push({ expiryDate: null, qty: onHand.sub(total), receivedAt: new Date(0) });
      total = onHand;
    }
    // ما خرج = مجموع الواردات − الرصيد، يُخصم من الأقرب انتهاءً
    let gone = total.sub(onHand);
    const left: Lot[] = [];
    for (const l of sortFefo(merge(lots))) {
      if (gone.isPos()) {
        const take = l.qty.cmp(gone) < 0 ? l.qty : gone;
        gone = gone.sub(take);
        const rest = l.qty.sub(take);
        if (rest.isPos()) left.push({ ...l, qty: rest });
      } else left.push(l);
    }
    out.set(lv.itemId, left);
  }
  return out;
}

/** يدمج الدفعات ذات تاريخ الانتهاء الواحد */
function merge(lots: Lot[]): Lot[] {
  const by = new Map<string, Lot>();
  for (const l of lots) {
    const k = l.expiryDate ?? '-';
    const o = by.get(k);
    if (o) {
      o.qty = o.qty.add(l.qty);
      if (l.receivedAt < o.receivedAt) o.receivedAt = l.receivedAt;
    } else by.set(k, { ...l });
  }
  return [...by.values()];
}

export function sortFefo(lots: Lot[]): Lot[] {
  return lots.sort((a, b) =>
    a.expiryDate === b.expiryDate ? a.receivedAt.getTime() - b.receivedAt.getTime()
      : a.expiryDate === null ? 1 : b.expiryDate === null ? -1 : a.expiryDate.localeCompare(b.expiryDate));
}

/** يوزّع كمية الصرف على الدفعات بالأقرب انتهاءً */
export function pickFefo(lots: Lot[], qty: Fx): { expiryDate: string | null; qty: string }[] {
  const picked: { expiryDate: string | null; qty: string }[] = [];
  let left = qty;
  for (const l of lots) {
    if (!left.isPos()) break;
    const take = l.qty.cmp(left) < 0 ? l.qty : left;
    picked.push({ expiryDate: l.expiryDate, qty: take.toFixed(4) });
    left = left.sub(take);
  }
  // صرف فوق الرصيد المعروف (رصيد سالب مسموح): بلا دفعة
  if (left.isPos()) picked.push({ expiryDate: null, qty: left.toFixed(4) });
  return picked;
}
