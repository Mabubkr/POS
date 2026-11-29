import { SupplyStatus } from '@prisma/client';

/**
 * مراحل طلب التوريد لكل نوع ملكية، وأيام التغطية في الاقتراح.
 * المراجعة (المبيعات: الكميات والتسعير) والاعتماد (المالية) اختياريتان؛ الصرف والاستلام دائمًا.
 */
export interface SupplyFlow {
  owned: { review: boolean; approve: boolean };
  franchise: { review: boolean; approve: boolean };
  /** كم يومًا يغطي الطلب المقترح حين لا توجد مستويات توريد للفرع */
  coverDays: { owned: number; franchise: number };
  /**
   * سعر الاستلام من المورد في الفرع (أوامر الشراء):
   * OFF لا يُعدَّل (سعر الأمر دائمًا) | DIRECT يُعتمد فورًا | APPROVAL يحتاج اعتمادًا،
   * إلا إذا كان الفرق ضمن [tolerancePct] ٪ من سعر الأمر فيُعتمد فورًا (الطريقتان معًا).
   */
  receivePrice: { mode: ReceivePriceMode; tolerancePct: number };
  /**
   * المشتريات النقدية من الفرع (بقالة من الدرج):
   * [autoLimit] هللة: ما دونه يدخل المخزون فورًا وما فوقه ينتظر مراجعة المحاسب (صفر = كلها تُراجع).
   * [requireReceipt]: بلا صورة إيصال تنتظر المراجعة حتى تصل الصورة.
   */
  pettyPurchase: { enabled: boolean; autoLimit: number; requireReceipt: boolean };
  /**
   * نقص استلام فرع الامتياز عن فاتورة التوريد:
   * OFF يبقى النقص ملاحظة على الطلب والفاتورة كما هي | AUTO إشعار دائن فوري بقيمة النقص |
   * APPROVAL إشعار دائن بانتظار اعتماد المالية، إلا إذا كانت قيمته ضمن [tolerancePct] ٪ من الفاتورة فيُعتمد فورًا.
   */
  franchiseShort: { mode: FranchiseShortMode; tolerancePct: number };
}
export type FranchiseShortMode = 'OFF' | 'AUTO' | 'APPROVAL';
export type ReceivePriceMode = 'OFF' | 'DIRECT' | 'APPROVAL';

/** الفرع المملوك تحويل داخلي يذهب للمستودع مباشرة؛ الامتياز بيع يمر بالمبيعات والمالية */
export const DEFAULT_FLOW: SupplyFlow = {
  owned: { review: false, approve: false },
  franchise: { review: true, approve: true },
  coverDays: { owned: 2, franchise: 30 },
  receivePrice: { mode: 'APPROVAL', tolerancePct: 0 },
  pettyPurchase: { enabled: true, autoLimit: 20000, requireReceipt: false },
  franchiseShort: { mode: 'APPROVAL', tolerancePct: 0 },
};

/** إشعار دائن لنقص الامتياز: null = لا إشعار (OFF) */
export function shortDecision(f: SupplyFlow['franchiseShort'], invoiceNet: number, shortNet: number): 'APPROVED' | 'PENDING' | null {
  if (f.mode === 'OFF' || shortNet <= 0) return null;
  if (f.mode === 'AUTO') return 'APPROVED';
  if (invoiceNet > 0 && (shortNet / invoiceNet) * 100 <= f.tolerancePct + 1e-9) return 'APPROVED';
  return 'PENDING';
}

/** حالة المشتريات النقدية عند وصولها: تُعتمد فورًا أو تنتظر المراجعة ولماذا */
export function pettyDecision(p: SupplyFlow['pettyPurchase'], total: number, hasReceipt: boolean): { status: 'APPROVED' | 'PENDING'; reason: 'OVER_LIMIT' | 'NO_RECEIPT' | null } {
  if (total > p.autoLimit) return { status: 'PENDING', reason: 'OVER_LIMIT' };
  if (p.requireReceipt && !hasReceipt) return { status: 'PENDING', reason: 'NO_RECEIPT' };
  return { status: 'APPROVED', reason: null };
}

/** هل يُعتمد سعر الاستلام فورًا؟ null = التعديل غير مسموح */
export function receivePriceDecision(rp: SupplyFlow['receivePrice'], ordered: number, received: number): 'APPLIED' | 'PENDING' | null {
  if (rp.mode === 'OFF') return null;
  if (rp.mode === 'DIRECT') return 'APPLIED';
  if (ordered > 0 && (Math.abs(received - ordered) / ordered) * 100 <= rp.tolerancePct + 1e-9) return 'APPLIED';
  return 'PENDING';
}

export function flowOf(raw: unknown): SupplyFlow {
  const r = (raw ?? {}) as Partial<SupplyFlow>;
  const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
  const days = (v: unknown, d: number) => (typeof v === 'number' && v >= 1 && v <= 90 ? Math.round(v) : d);
  return {
    owned: { review: bool(r.owned?.review, DEFAULT_FLOW.owned.review), approve: bool(r.owned?.approve, DEFAULT_FLOW.owned.approve) },
    franchise: {
      review: bool(r.franchise?.review, DEFAULT_FLOW.franchise.review),
      approve: bool(r.franchise?.approve, DEFAULT_FLOW.franchise.approve),
    },
    coverDays: { owned: days(r.coverDays?.owned, DEFAULT_FLOW.coverDays.owned), franchise: days(r.coverDays?.franchise, DEFAULT_FLOW.coverDays.franchise) },
    receivePrice: {
      mode: (['OFF', 'DIRECT', 'APPROVAL'] as const).find((m) => m === r.receivePrice?.mode) ?? DEFAULT_FLOW.receivePrice.mode,
      tolerancePct: typeof r.receivePrice?.tolerancePct === 'number' && r.receivePrice.tolerancePct >= 0 && r.receivePrice.tolerancePct <= 100
        ? Math.round(r.receivePrice.tolerancePct * 10) / 10 : DEFAULT_FLOW.receivePrice.tolerancePct,
    },
    pettyPurchase: {
      enabled: bool(r.pettyPurchase?.enabled, DEFAULT_FLOW.pettyPurchase.enabled),
      autoLimit: typeof r.pettyPurchase?.autoLimit === 'number' && r.pettyPurchase.autoLimit >= 0 && r.pettyPurchase.autoLimit <= 100_000_00
        ? Math.round(r.pettyPurchase.autoLimit) : DEFAULT_FLOW.pettyPurchase.autoLimit,
      requireReceipt: bool(r.pettyPurchase?.requireReceipt, DEFAULT_FLOW.pettyPurchase.requireReceipt),
    },
    franchiseShort: {
      mode: (['OFF', 'AUTO', 'APPROVAL'] as const).find((m) => m === r.franchiseShort?.mode) ?? DEFAULT_FLOW.franchiseShort.mode,
      tolerancePct: typeof r.franchiseShort?.tolerancePct === 'number' && r.franchiseShort.tolerancePct >= 0 && r.franchiseShort.tolerancePct <= 100
        ? Math.round(r.franchiseShort.tolerancePct * 10) / 10 : DEFAULT_FLOW.franchiseShort.tolerancePct,
    },
  };
}

type Stages = { review: boolean; approve: boolean };

/** الحالة بعد الإرسال: أول مرحلة مفعّلة */
export const afterSubmit = (s: Stages): SupplyStatus => (s.review ? 'SUBMITTED' : s.approve ? 'REVIEWED' : 'APPROVED');
/** الحالة بعد المراجعة */
export const afterReview = (s: Stages): SupplyStatus => (s.approve ? 'REVIEWED' : 'APPROVED');

/** ما ينتظره الطلب في حالته (للصناديق والعرض) */
export function waitingFor(status: SupplyStatus): 'REVIEW' | 'APPROVE' | 'ISSUE' | 'RECEIVE' | null {
  return ({ SUBMITTED: 'REVIEW', REVIEWED: 'APPROVE', APPROVED: 'ISSUE', ISSUED: 'RECEIVE' } as const)[status as 'SUBMITTED'] ?? null;
}

export const OPEN: SupplyStatus[] = ['SUBMITTED', 'REVIEWED', 'APPROVED', 'ISSUED'];
