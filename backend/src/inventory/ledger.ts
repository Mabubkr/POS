import { BadRequestException } from '@nestjs/common';
import { MovementType, Prisma } from '@prisma/client';
import { Applied, Level, adjustTo, issueAtAverage, issueAtCost, receive } from './costing';
import { Fx } from './fx';
import { businessDateOf } from '../org/business-day';
import { branchCutoffs } from '../org/cutoff';
import type { PrismaService } from '../prisma/prisma.service';

type Tx = Prisma.TransactionClient;

/**
 * تاريخ يوم العمل لقيد يحدث الآن (أو في وقت معيّن)، ببداية يوم الفرع ومنطقته من الإعدادات.
 * قيود الدفتر تُؤرَّخ بيوم العمل (منتصف ليل UTC) مثل المستندات، فيطابق ميزانُ المراجعة تقاريرَ المبيعات وإقفالَ اليوم.
 */
export async function businessDay(tx: Tx, companyId: string, branchId: string | null | undefined, at: Date = new Date()) {
  const c = await branchCutoffs(tx as unknown as PrismaService, companyId);
  return branchId ? businessDateOf(at, c.of(branchId), c.tz(branchId)) : businessDateOf(at, c.company);
}

/** دليل الحسابات المستخدم في قيود المخزون والمشتريات */
export const ACCOUNTS: Record<string, string> = {
  '1100': 'النقدية والبنوك',
  '1200': 'ذمم شركات الامتياز (توريد)',
  '1300': 'المخزون',
  '1310': 'مخزون بالطريق (تحويلات)',
  '1410': 'ضريبة القيمة المضافة — مدخلات',
  '2100': 'الموردون',
  '2150': 'بضاعة مستلمة بانتظار فاتورة المورد',
  '2200': 'ضريبة القيمة المضافة — مخرجات',
  '3900': 'أرصدة افتتاحية',
  '4200': 'إيرادات توريد الامتياز',
  '5100': 'تكلفة المبيعات',
  '5200': 'الهالك والتالف',
  '5250': 'عجز النقل والاستلام',
  '5300': 'فروق الجرد',
  '5400': 'فروق أسعار وتكلفة المخزون',
  '5500': 'تكاليف تصنيع محمّلة',
  '5900': 'فروق تقريب',
};

export interface MoveInput {
  companyId: string;
  branchId: string;
  itemId: string;
  type: MovementType;
  refType: string;
  refId: string;
  refLineId?: string;
  userId?: string | null;
  note?: string;
  /** انتهاء دفعة الوارد إن عُرف */
  expiryDate?: Date | null;
}

/** نتيجة الحركة بمبالغ صحيحة (هللة) جاهزة للقيد */
export interface Posted {
  /** التغير في قيمة المخزون (هللة، بإشارته) */
  inventory: number;
  /** مدين فروق التكلفة (سالب = دائن) */
  variance: number;
  /** الطرف المقابل للمستند = inventory + variance */
  counterpart: number;
  unitCost: Fx;
  quantity: Fx;
}

/**
 * يقفل رصيد الصنف في الفرع، يطبّق قاعدة التكلفة، يحفظ الرصيد الجديد ويسجّل الحركة.
 * [exactCounterpart]: مبلغ المستند الدقيق بالهللة (مثل تكلفة سطر الفاتورة) لتفادي فروق التقريب.
 */
export async function move(
  tx: Tx,
  m: MoveInput,
  op:
    | { kind: 'receive'; qty: Fx; unitCost: Fx; exactCounterpart?: number }
    | { kind: 'issueAvg'; qty: Fx }
    | { kind: 'issueCost'; qty: Fx; unitCost: Fx; exactCounterpart?: number }
    | { kind: 'adjustTo'; counted: Fx },
): Promise<Posted | null> {
  await tx.$executeRaw`
    INSERT INTO "StockLevel" ("itemId", "branchId", "quantity", "value", "lastCost", "updatedAt")
    VALUES (${m.itemId}::uuid, ${m.branchId}::uuid, 0, 0, 0, now())
    ON CONFLICT ("itemId", "branchId") DO NOTHING`;
  const [row] = await tx.$queryRaw<{ quantity: string; value: string; lastCost: string }[]>`
    SELECT "quantity"::text, "value"::text, "lastCost"::text FROM "StockLevel"
    WHERE "itemId" = ${m.itemId}::uuid AND "branchId" = ${m.branchId}::uuid FOR UPDATE`;
  const level: Level = { quantity: Fx.of(row.quantity), value: Fx.of(row.value), lastCost: Fx.of(row.lastCost) };

  let a: Applied | null;
  try {
    if (op.kind === 'receive') a = receive(level, op.qty, op.unitCost);
    else if (op.kind === 'issueAvg') a = issueAtAverage(level, op.qty);
    else if (op.kind === 'issueCost') a = issueAtCost(level, op.qty, op.unitCost);
    else a = adjustTo(level, op.counted);
  } catch (e) {
    throw new BadRequestException((e as Error).message);
  }
  if (!a) return null;

  // قيم المخزون والقيود بالهللة الصحيحة؛ المتوسط يبقى بدقة 6 خانات.
  // مع مبلغ مستند دقيق وبدون تسوية: يدخل المخزون بالمبلغ نفسه (لا فرق تقريب).
  const exact = 'exactCounterpart' in op ? op.exactCounterpart : undefined;
  const inventory = exact !== undefined && a.variance.isZero() ? exact : a.value.round();
  const counterpart = exact !== undefined ? exact : a.value.add(a.variance).round();
  const variance = counterpart - inventory;
  const valueAfter = level.value.add(inventory);
  const qtyAfter = a.after.quantity;

  await tx.stockLevel.update({
    where: { itemId_branchId: { itemId: m.itemId, branchId: m.branchId } },
    data: { quantity: qtyAfter.toFixed(4), value: valueAfter.toFixed(6), lastCost: a.after.lastCost.toFixed(6) },
  });
  await tx.stockMovement.create({
    data: {
      companyId: m.companyId,
      branchId: m.branchId,
      itemId: m.itemId,
      type: m.type,
      quantity: a.quantity.toFixed(4),
      unitCost: a.unitCost.toFixed(6),
      value: String(inventory),
      qtyAfter: qtyAfter.toFixed(4),
      valueAfter: valueAfter.toFixed(6),
      refType: m.refType,
      refId: m.refId,
      refLineId: m.refLineId,
      note: m.note,
      userId: m.userId ?? undefined,
      expiryDate: m.expiryDate ?? undefined,
    },
  });
  return { inventory, variance, counterpart, unitCost: a.unitCost, quantity: a.quantity };
}

/**
 * تسوية قيمة بلا كمية (مثل اعتماد سعر استلام لاحقًا): يُضاف المبلغ لقيمة الرصيد المتبقي فيتغير متوسط التكلفة.
 * إن لم يبقَ رصيد (أو كان التخفيض أكبر من قيمته) يذهب الباقي لفروق التكلفة بدل قيمة مخزون بلا كمية.
 */
export async function revalue(tx: Tx, m: MoveInput, amount: number): Promise<{ inventory: number; variance: number }> {
  await tx.$executeRaw`
    INSERT INTO "StockLevel" ("itemId", "branchId", "quantity", "value", "lastCost", "updatedAt")
    VALUES (${m.itemId}::uuid, ${m.branchId}::uuid, 0, 0, 0, now())
    ON CONFLICT ("itemId", "branchId") DO NOTHING`;
  const [row] = await tx.$queryRaw<{ quantity: string; value: string }[]>`
    SELECT "quantity"::text, "value"::text FROM "StockLevel"
    WHERE "itemId" = ${m.itemId}::uuid AND "branchId" = ${m.branchId}::uuid FOR UPDATE`;
  const qty = Fx.of(row.quantity);
  const value = Fx.of(row.value);
  let inventory = 0;
  if (qty.isPos()) inventory = Math.max(amount, -Math.floor(Number(value.toFixed(6))));
  const variance = amount - inventory;
  if (inventory !== 0) {
    const valueAfter = value.add(inventory);
    await tx.stockLevel.update({
      where: { itemId_branchId: { itemId: m.itemId, branchId: m.branchId } },
      data: { value: valueAfter.toFixed(6) },
    });
    await tx.stockMovement.create({
      data: {
        companyId: m.companyId, branchId: m.branchId, itemId: m.itemId, type: m.type,
        quantity: '0', unitCost: '0', value: String(inventory), qtyAfter: qty.toFixed(4), valueAfter: valueAfter.toFixed(6),
        refType: m.refType, refId: m.refId, refLineId: m.refLineId, note: m.note, userId: m.userId ?? undefined,
      },
    });
  }
  return { inventory, variance };
}

export interface JLine {
  account: string;
  amount: number; // موجب = مدين، سالب = دائن (هللة)
  branchId?: string;
  supplierId?: string;
  franchiseeId?: string;
  itemId?: string;
}

/** قيد يومية متوازن: يجمع الأسطر المتشابهة ويرفض أي عدم توازن */
export async function journal(
  tx: Tx,
  e: { companyId: string; branchId?: string; date: Date; refType: string; refId: string; memo: string; lines: JLine[] },
) {
  const merged = new Map<string, JLine>();
  for (const l of e.lines) {
    if (!l.amount) continue;
    const key = [l.account, l.branchId ?? '', l.supplierId ?? '', l.franchiseeId ?? '', l.itemId ?? ''].join('|');
    const cur = merged.get(key);
    merged.set(key, cur ? { ...cur, amount: cur.amount + l.amount } : { ...l });
  }
  const lines = [...merged.values()].filter((l) => l.amount !== 0);
  const balance = lines.reduce((s, l) => s + l.amount, 0);
  if (balance !== 0) throw new Error(`قيد غير متوازن (${balance} هللة) في ${e.refType}`);
  if (!lines.length) return null;
  return tx.journalEntry.create({
    data: {
      companyId: e.companyId,
      branchId: e.branchId,
      date: e.date,
      refType: e.refType,
      refId: e.refId,
      memo: e.memo,
      lines: {
        create: lines.map((l) => ({
          account: l.account,
          debit: String(Math.max(l.amount, 0)),
          credit: String(Math.max(-l.amount, 0)),
          branchId: l.branchId,
          supplierId: l.supplierId,
          franchiseeId: l.franchiseeId,
          itemId: l.itemId,
        })),
      },
    },
  });
}

/** رقم المستند التالي للمنشأة: PI-000001 */
export async function nextNumber(tx: Tx, companyId: string, docType: string, prefix: string) {
  const [r] = await tx.$queryRaw<{ n: number }[]>`
    INSERT INTO "DocSequence" ("companyId", "docType", "next") VALUES (${companyId}::uuid, ${docType}, 2)
    ON CONFLICT ("companyId", "docType") DO UPDATE SET "next" = "DocSequence"."next" + 1
    RETURNING "next" - 1 AS n`;
  return `${prefix}-${String(r.n).padStart(6, '0')}`;
}
