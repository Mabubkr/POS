// أنواع وأدوات وحدة المخزون في لوحة التحكم

/** أنواع أصناف المخزون وبادئات أكوادها (وثيقة هيكل النظام 3.1) */
export type ItemType = 'RAW' | 'PACKAGING' | 'PREPARED' | 'RESALE';
export const ITEM_TYPES: Record<ItemType, { label: string; prefix: string; hint: string }> = {
  RAW: { label: 'مادة خام', prefix: 'RM', hint: 'تُشترى وتدخل في الوصفات' },
  PACKAGING: { label: 'تغليف', prefix: 'PK', hint: 'أكواب وأغطية وأكياس' },
  PREPARED: { label: 'نصف مُصنّع', prefix: 'SF', hint: 'يُحضّر في الفرع أو المطبخ المركزي' },
  RESALE: { label: 'جاهز للبيع', prefix: 'RD', hint: 'يُشترى ويُباع كما هو (مياه، معجنات جاهزة)' },
};

export interface InvItem {
  id: string;
  name: string;
  nameEn: string | null;
  sku: string | null;
  type: ItemType;
  group: string | null;
  categoryId: string | null;
  category: string | null;
  baseUnit: string;
  purchaseUnit: string | null;
  purchaseFactor: string;
  storageUnit: string | null;
  storageFactor: string;
  /** وزن الوحدة الأساسية بالكيلو (للأصناف المعدودة) */
  unitWeightKg?: string | null;
  sapCode: string | null;
  supplyMode?: 'WAREHOUSE' | 'SUPPLIER';
  franchisePolicy?: 'MANDATORY' | 'OPTIONAL' | 'EXEMPT';
  shelfLifeDays?: number | null;
  reorderLevel: string | null;
  isActive: boolean;
  totalQty: string;
  totalValue: number;
  avgCost: string; // هللة لكل وحدة أساسية
  levels: { branchId: string; quantity: string; value: number }[];
  productionRecipe: { outputQty: string; lines: { itemId: string; quantity: string }[] } | null;
}

export interface InvCategory { id: string; name: string; sortOrder: number; isActive: boolean; itemCount: number; parentId: string | null; level: number; path: string }

export interface Supplier {
  id: string;
  name: string;
  vatNumber: string | null;
  crNumber: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  paymentTermsDays: number;
  isActive: boolean;
  balance: number | null;
}

export interface InvoiceLine {
  id: string;
  itemId: string;
  quantity: string;
  unit: string;
  factor: string;
  baseQty: string;
  unitPrice: string;
  lineDiscount: number;
  taxRateBp: number;
  lineNet: number;
  allocDiscount: number;
  allocCharges: number;
  vatAmount: number;
  landedCost: number;
  unitCost: string;
  returnedBaseQty: string;
}

export interface PurchaseInvoice {
  id: string;
  number: string;
  supplierInvoiceNo: string | null;
  branchId: string;
  supplierId: string;
  supplier: { name: string };
  date: string;
  status: 'DRAFT' | 'POSTED' | 'CANCELLED';
  discount: number;
  otherCharges: number;
  chargesVat: number;
  subtotal: number;
  vatAmount: number;
  total: number;
  notes: string | null;
  lines?: InvoiceLine[];
  returns?: { id: string; number: string; status: string; total: number; date: string }[];
  _count?: { lines: number; returns: number };
}

export const STATUS_LABEL: Record<string, string> = { DRAFT: 'مسودة', POSTED: 'مرحّل', CANCELLED: 'ملغى' };

/** "22.50" ريال → "2250" هللة كنص دقيق (بدون أخطاء الكسور، ويحتفظ بخانات إضافية) */
export function sarToHalalas(s: string): string {
  const t = s.trim().replace(/,/g, '');
  if (!/^\d*\.?\d*$/.test(t) || t === '' || t === '.') return '0';
  const [i, f = ''] = t.split('.');
  const frac = (f + '00').slice(0, 2);
  const extra = f.slice(2);
  const out = `${(i || '0').replace(/^0+(?=\d)/, '')}${frac}`.replace(/^0+(?=\d)/, '');
  return extra ? `${out}.${extra}` : out;
}

export const halalasToSar = (h: string | number, digits = 2) => (Number(h) / 100).toFixed(digits);

/** الجرام والمل تُعرض تكلفتهما للكيلو واللتر: «1.22 ر.س/كجم» أوضح من «0.001219 ر.س/جم» */
const PER_1000: Record<string, string> = { جم: 'كجم', مل: 'لتر' };

/** تكلفة وحدة أساسية بالهللة → نص بالريال لكل وحدة (الصغيرة كالجرام تُعرض لكل كيلو) */
export function unitCostLabel(h: string | number, unit: string) {
  const big = PER_1000[unit];
  const sar = (Number(h) / 100) * (big ? 1000 : 1);
  const digits = sar >= 1 ? 2 : sar >= 0.01 ? 4 : 6;
  return `${sar.toFixed(digits)}\u00a0ر.س/${big ?? unit}`;
}

export const qtyLabel = (q: string | number, unit: string) =>
  `${Number(q).toLocaleString('en-US', { maximumFractionDigits: 3 })}\u00a0${unit}`;

export const today = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
