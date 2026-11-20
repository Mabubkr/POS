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
}

/** الفرع المملوك تحويل داخلي يذهب للمستودع مباشرة؛ الامتياز بيع يمر بالمبيعات والمالية */
export const DEFAULT_FLOW: SupplyFlow = {
  owned: { review: false, approve: false },
  franchise: { review: true, approve: true },
  coverDays: { owned: 2, franchise: 30 },
};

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
