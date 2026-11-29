/** التوريد للفروع: أنواع وتسميات مشتركة بين شاشة الطلبات والإعدادات */

export type SupplyStatus = 'DRAFT' | 'SUBMITTED' | 'REVIEWED' | 'APPROVED' | 'ISSUED' | 'RECEIVED' | 'REJECTED' | 'CANCELLED';
export type Waiting = 'REVIEW' | 'APPROVE' | 'ISSUE' | 'RECEIVE';

export const STATUS: Record<SupplyStatus, { label: string; cls: string }> = {
  DRAFT: { label: 'مسودة', cls: 'b-wait' },
  SUBMITTED: { label: 'بانتظار المراجعة', cls: 'b-wait' },
  REVIEWED: { label: 'بانتظار الاعتماد', cls: 'b-wait' },
  APPROVED: { label: 'بانتظار الصرف', cls: 'b-wait' },
  ISSUED: { label: 'بانتظار الاستلام', cls: 'b-info' },
  RECEIVED: { label: 'مستلم', cls: 'b-ok' },
  REJECTED: { label: 'مرفوض', cls: 'b-err' },
  CANCELLED: { label: 'ملغى', cls: '' },
};

/** صناديق العمل: من ينتظر الطلب عنده، وبأي صلاحية */
export const BOXES: { key: Waiting; label: string; perm: string; who: string }[] = [
  { key: 'REVIEW', label: 'المراجعة', perm: 'supply.review', who: 'المبيعات' },
  { key: 'APPROVE', label: 'الاعتماد', perm: 'supply.approve', who: 'المالية' },
  { key: 'ISSUE', label: 'الصرف', perm: 'supply.issue', who: 'المستودع' },
  { key: 'RECEIVE', label: 'الاستلام', perm: 'supply.receive', who: 'الفرع' },
];

export const LOCATION_TYPE: Record<string, string> = { STORE: 'فرع بيع', WAREHOUSE: 'مستودع', FACTORY: 'مصنع / محمصة' };
export const DELIVERY_MODE: Record<string, string> = { DELIVERY: 'توصيل بسيارة الشركة', PICKUP: 'الفرع يستلم من المستودع' };
export const SUPPLY_MODE: Record<string, string> = { WAREHOUSE: 'من المستودع', SUPPLIER: 'من المورّد مباشرة للفروع' };
export const FRANCHISE_POLICY: Record<string, string> = {
  MANDATORY: 'إلزامي من المنشأة',
  OPTIONAL: 'اختياري',
  EXEMPT: 'معفى (يشتريه الامتياز بنفسه)',
};

export interface SupplyRow {
  id: string; number: string; status: SupplyStatus; waitingFor: Waiting | null;
  branchId: string; sourceId: string; branchName: string; sourceName: string;
  franchiseeId: string | null; deliveryMode: string; urgent: boolean; via: string;
  lines: number; totalAmount: number; costValue: number; createdAt: string; submittedAt: string | null;
}

export interface SupplyLine {
  id: string; itemId: string; name: string; baseUnit: string; storageUnit: string | null; storageFactor: string; shelfLifeDays: number | null;
  suggestedQty: string | null; requestedQty: string; approvedQty: string | null; issuedQty: string | null; receivedQty: string | null;
  unitPrice: string | null; issuedValue: number; lineAmount: number; shortReason: string | null; expiryDate: string | null;
  receivedUnitPrice?: string | null; priceReason?: string | null;
  /** قائمة التجهيز بالأقرب انتهاءً (قبل الصرف) والدفعات المصروفة فعلًا */
  pickLots?: Lot[] | null; issueLots?: Lot[] | null;
}

export interface Lot { expiryDate: string | null; qty: string }

export interface SupplyRequest extends Omit<SupplyRow, 'lines'> {
  note: string | null; rejectReason: string | null; handedTo: string | null; invoiceNumber: string | null;
  taxRateBp: number; netAmount: number; vatAmount: number;
  stages: { review: boolean; approve: boolean };
  /** إعداد سعر الاستلام: هل يسجّل فرع الامتياز سعرًا بعد الخصم، ومتى يحتاج اعتمادًا */
  receivePrice?: { mode: 'OFF' | 'DIRECT' | 'APPROVAL'; tolerancePct: number };
  createdBy: string | null; reviewedBy: string | null; approvedBy: string | null; issuedBy: string | null; receivedBy: string | null;
  reviewedAt: string | null; approvedAt: string | null; issuedAt: string | null; receivedAt: string | null;
  lines: SupplyLine[];
  /** إشعارات دائنة على فاتورة التوريد (امتياز) */
  creditNotes?: CreditNote[];
}

export interface Suggestion {
  branchId: string; coverDays: number;
  items: {
    itemId: string; name: string; baseUnit: string; packUnit: string | null; packFactor: string; franchisePolicy: string;
    onHand: string; pending: string; dailyUse: string; minQty: string | null; maxQty: string | null; suggested: string;
  }[];
}

export interface SupplyFlow {
  owned: { review: boolean; approve: boolean };
  franchise: { review: boolean; approve: boolean };
  coverDays: { owned: number; franchise: number };
  /** سعر الاستلام من المورّد في الفرع: OFF ممنوع | DIRECT فوري | APPROVAL يحتاج اعتمادًا إلا ضمن نسبة التسامح */
  receivePrice: { mode: 'OFF' | 'DIRECT' | 'APPROVAL'; tolerancePct: number };
  /** المشتريات النقدية من الفرع: الحد بالهللة (ما دونه يدخل المخزون فورًا)، وهل صورة الإيصال شرط */
  pettyPurchase: { enabled: boolean; autoLimit: number; requireReceipt: boolean };
  /** نقص استلام الامتياز عن فاتورة التوريد: OFF ملاحظة فقط | AUTO إشعار دائن فوري | APPROVAL باعتماد المالية إلا ضمن النسبة */
  franchiseShort: { mode: 'OFF' | 'AUTO' | 'APPROVAL'; tolerancePct: number };
}

export interface CreditNote {
  id: string; number: string; source: 'SHORTAGE' | 'MANUAL'; status: 'PENDING' | 'APPROVED' | 'REJECTED'; reason: string;
  netAmount: number; vatAmount: number; totalAmount: number; createdAt: string; decisionNote: string | null;
  requestId?: string; branchName?: string; createdByName?: string | null; decidedByName?: string | null;
  request?: { number: string; invoiceNumber: string | null; totalAmount: number };
  lines?: { id?: string; lineId: string; name?: string; baseUnit?: string; quantity?: string; netAmount: number }[];
}

export const CREDIT_STATUS: Record<string, { label: string; cls: string }> = {
  PENDING: { label: 'بانتظار اعتماد المالية', cls: 'b-warn' },
  APPROVED: { label: 'مُرحَّل', cls: 'b-ok' },
  REJECTED: { label: 'مرفوض', cls: 'b-err' },
};

/** الكمية بوحدة التخزين إن وُجدت (3 كرتون + 200 مل)، وإلا بالوحدة الأساسية */
export function packLabel(qty: string | number | null, baseUnit: string, packUnit: string | null, factor: string | number) {
  if (qty == null || qty === '') return '—';
  const q = Number(qty), f = Number(factor) || 1;
  const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 3 });
  if (!packUnit || f <= 1) return `${fmt(q)} ${baseUnit}`;
  const packs = Math.floor(q / f + 1e-9), rest = +(q - packs * f).toFixed(4);
  if (!packs) return `${fmt(q)} ${baseUnit}`;
  return rest ? `${fmt(packs)} ${packUnit} + ${fmt(rest)} ${baseUnit}` : `${fmt(packs)} ${packUnit}`;
}
