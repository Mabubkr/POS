import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** أنواع قوائم الأسباب. أول نوع: نقص أو رفض صنف عند الاستلام (من المستودع أو المورد) */
export const REASON_KINDS = {
  RECEIPT_SHORT: 'النقص والرفض عند الاستلام',
  ORDER_RETURN: 'مرتجع فاتورة',
  ORDER_VOID: 'إلغاء فاتورة',
} as const;
export type ReasonKind = keyof typeof REASON_KINDS;

/** القائمة الافتراضية لكل منشأة (تُنشأ أول مرة وتُحرّر من الإعدادات) */
const DEFAULTS: Record<ReasonKind, { code: string; label: string; requiresNote?: boolean }[]> = {
  RECEIPT_SHORT: [
    { code: 'DAMAGED', label: 'تالف أو مكسور' },
    { code: 'EXPIRED', label: 'منتهي الصلاحية أو قريب الانتهاء' },
    { code: 'SPEC', label: 'مخالف للمواصفات' },
    { code: 'SHORT_SUPPLY', label: 'نقص من المورّد / لم يصل ضمن الشحنة' },
    { code: 'TEMPERATURE', label: 'حرارة تخزين أو نقل غير مناسبة' },
    { code: 'OTHER', label: 'أخرى', requiresNote: true },
  ],
  // تطابق القوائم الثابتة السابقة في الكاشير، فتبقى السجلات القديمة مقروءة بنصها
  ORDER_RETURN: [
    { code: 'CUSTOMER_REQUEST', label: 'طلب العميل' },
    { code: 'QUALITY', label: 'مشكلة في الجودة' },
    { code: 'WRONG_ITEM', label: 'صنف خاطئ' },
    { code: 'DELAY', label: 'تأخر الطلب' },
    { code: 'OTHER', label: 'أخرى', requiresNote: true },
  ],
  ORDER_VOID: [
    { code: 'ENTRY_ERROR', label: 'خطأ في الإدخال' },
    { code: 'CUSTOMER_REQUEST', label: 'طلب العميل' },
    { code: 'DELAY', label: 'تأخر الطلب' },
    { code: 'QUALITY', label: 'مشكلة في الجودة' },
    { code: 'OTHER', label: 'أخرى', requiresNote: true },
  ],
};

type Db = PrismaService | Prisma.TransactionClient;

/** قائمة الأسباب للمنشأة، مع إنشاء الافتراضية عند أول استخدام */
export async function reasonsOf(db: Db, companyId: string, kind: ReasonKind, includeInactive = false) {
  const exists = await db.reasonCode.count({ where: { companyId, kind } });
  if (!exists) {
    await db.reasonCode.createMany({
      data: DEFAULTS[kind].map((d, i) => ({ companyId, kind, code: d.code, label: d.label, requiresNote: !!d.requiresNote, sortOrder: (i + 1) * 10 })),
      skipDuplicates: true,
    });
  }
  return db.reasonCode.findMany({
    where: { companyId, kind, ...(includeInactive ? {} : { isActive: true }) },
    orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
    select: { id: true, code: true, label: true, requiresNote: true, sortOrder: true, isActive: true },
  });
}

/**
 * يحوّل ما أرسله العميل إلى { code, text } للحفظ:
 * - بكود من القائمة: النص = اسم السبب (+ الملاحظة)، والملاحظة إلزامية لـ«أخرى».
 * - نص فقط (عملاء قديمة/غير متصلة): يُطابق باسم سبب في القائمة إن وُجد، وإلا يُحفظ نصًا بكود OTHER.
 */
export async function resolveReason(db: Db, companyId: string, kind: ReasonKind, code: string | undefined | null, note: string | undefined | null) {
  const text = note?.trim() || '';
  const list = await reasonsOf(db, companyId, kind, true);
  if (code) {
    const r = list.find((x) => x.code === code);
    if (!r || !r.isActive) throw new BadRequestException('سبب غير موجود في القائمة أو موقوف — حدّث القائمة من الإعدادات');
    if (r.requiresNote && !text) throw new BadRequestException(`اكتب توضيحًا للسبب «${r.label}»`);
    return { code: r.code, text: text && text !== r.label ? `${r.label} — ${text}` : r.label };
  }
  if (!text) return null;
  const byLabel = list.find((x) => x.label === text);
  return { code: byLabel?.code ?? 'OTHER', text };
}
