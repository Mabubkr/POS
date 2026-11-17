import { sar } from './api';

export type PromoKind = 'PERCENT' | 'AMOUNT' | 'FIXED_PRICE' | 'BUY_GET';
export type PromoStatus = 'ACTIVE' | 'SCHEDULED' | 'ENDED' | 'PAUSED';

export interface Promotion {
  id: string;
  name: string;
  nameEn: string | null;
  description: string | null;
  kind: PromoKind;
  value: number;
  buyQty: number | null;
  getQty: number | null;
  productIds: string[];
  categoryIds: string[];
  sizeNames: string[];
  branchIds: string[];
  orderTypes: string[];
  startsAt: string | null;
  endsAt: string | null;
  days: number[];
  fromMinute: number | null;
  toMinute: number | null;
  maxUnits: number | null;
  isActive: boolean;
  status: PromoStatus;
  createdByName: string | null;
}

export interface PromoOptions {
  products: { id: string; name: string; categoryId: string; parentId: string | null; sizeName: string | null; price: number }[];
  categories: { id: string; name: string }[];
  branches: { id: string; name: string }[];
  sizes: string[];
}

export interface PromoStat { id: string; orders: number; uses: number; amount: number }

export const KINDS: { key: PromoKind; title: string; hint: string; icon: string }[] = [
  { key: 'PERCENT', title: 'نسبة خصم', hint: 'مثل 20% على القهوة الصغيرة', icon: '٪' },
  { key: 'AMOUNT', title: 'مبلغ خصم', hint: 'مثل خصم 3 ر.س على كل كوب', icon: '−' },
  { key: 'FIXED_PRICE', title: 'سعر ثابت', hint: 'مثل أي مشروب صغير بـ 10 ر.س', icon: '＝' },
  { key: 'BUY_GET', title: 'اشترِ واحصل', hint: 'اشترِ 2 والثالث مجانًا', icon: '+' },
];

export const DAY_NAMES = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
export const ORDER_TYPE_NAMES: Record<string, string> = { DRIVE_THRU: 'درايف ثرو', DINE_IN: 'محلي', TAKEAWAY: 'سفري', DELIVERY: 'توصيل' };
export const STATUS_LABEL: Record<PromoStatus, string> = { ACTIVE: 'ساري الآن', SCHEDULED: 'مجدول', ENDED: 'منتهي', PAUSED: 'موقوف' };
export const STATUS_CLASS: Record<PromoStatus, string> = { ACTIVE: 'b-ok', SCHEDULED: 'b-info', ENDED: 'b-wait', PAUSED: 'b-warn' };

/** الدقائق من منتصف الليل ← «2:30 م» */
export function clock(m: number) {
  const h = Math.floor(m / 60), min = m % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${min ? ':' + String(min).padStart(2, '0') : ''} ${h < 12 ? 'ص' : 'م'}`;
}
export const timeInput = (m: number | null) => (m == null ? '' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
export const minutesOf = (t: string) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : null);

/** تاريخ محلي yyyy-mm-dd ↔ لحظة ISO (بداية اليوم / نهايته بتوقيت المتصفح) */
export const dateInput = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
export const startOfDay = (d: string) => (d ? new Date(`${d}T00:00:00`).toISOString() : null);
export const endOfDay = (d: string) => (d ? new Date(`${d}T23:59:59`).toISOString() : null);
const shortDate = (iso: string) => new Date(iso).toLocaleDateString('ar-SA-u-nu-latn', { day: 'numeric', month: 'short', year: 'numeric' });

export const isLeaf = (opt: PromoOptions, id: string) => !opt.products.some((p) => p.parentId === id);
export const productLabel = (p: PromoOptions['products'][number]) => (p.sizeName && !p.name.includes(p.sizeName) ? `${p.name} — ${p.sizeName}` : p.name);

/** الأصناف المباعة (لا الآباء ذوو المقاسات) التي ينطبق عليها العرض — نفس منطق الكاشير */
export function matched(p: Pick<Promotion, 'productIds' | 'categoryIds' | 'sizeNames'>, opt: PromoOptions) {
  return opt.products.filter((x) => {
    if (!isLeaf(opt, x.id)) return false;
    if (p.productIds.length && !p.productIds.includes(x.id) && !(x.parentId && p.productIds.includes(x.parentId))) return false;
    if (p.categoryIds.length && !p.categoryIds.includes(x.categoryId)) return false;
    if (p.sizeNames.length && !(x.sizeName && p.sizeNames.includes(x.sizeName.trim()))) return false;
    return true;
  });
}

/** السعر بعد العرض لوحدة واحدة (للأنواع غير BUY_GET) */
export function priceAfter(kind: PromoKind, value: number, price: number) {
  if (kind === 'PERCENT') return price - Math.round((price * value) / 100);
  if (kind === 'AMOUNT') return Math.max(0, price - value);
  if (kind === 'FIXED_PRICE') return Math.min(price, value);
  return price;
}

export function offerText(p: Pick<Promotion, 'kind' | 'value' | 'buyQty' | 'getQty'>) {
  switch (p.kind) {
    case 'PERCENT': return `خصم ${p.value}%`;
    case 'AMOUNT': return `خصم ${sar(p.value)}`;
    case 'FIXED_PRICE': return `بسعر ${sar(p.value)}`;
    default: return `اشترِ ${p.buyQty} واحصل على ${p.getQty} ${p.value >= 100 ? 'مجانًا' : `بخصم ${p.value}%`}`;
  }
}

export function targetText(p: Pick<Promotion, 'productIds' | 'categoryIds' | 'sizeNames'>, opt: PromoOptions) {
  const parts: string[] = [];
  const names = p.productIds.map((id) => opt.products.find((x) => x.id === id)?.name).filter(Boolean) as string[];
  if (names.length) parts.push(names.length > 2 ? `${names.slice(0, 2).join('، ')} و${names.length - 2} أخرى` : names.join(' و'));
  const cats = p.categoryIds.map((id) => opt.categories.find((x) => x.id === id)?.name).filter(Boolean) as string[];
  if (cats.length) parts.push(`فئة ${cats.join(' و')}`);
  let s = parts.length ? parts.join(' + ') : 'كل المنيو';
  if (p.sizeNames.length) s += ` — مقاس ${p.sizeNames.join(' و')} فقط`;
  return s;
}

/** شارات الشروط: الفترة والأيام والفروع والقنوات */
export function whenChips(p: Pick<Promotion, 'kind' | 'startsAt' | 'endsAt' | 'days' | 'fromMinute' | 'toMinute' | 'branchIds' | 'orderTypes' | 'maxUnits'>, opt: PromoOptions) {
  const out: string[] = [];
  if (p.startsAt && p.endsAt) out.push(`${shortDate(p.startsAt)} ← ${shortDate(p.endsAt)}`);
  else if (p.startsAt) out.push(`من ${shortDate(p.startsAt)}`);
  else if (p.endsAt) out.push(`حتى ${shortDate(p.endsAt)}`);
  if (p.days.length && p.days.length < 7) out.push(p.days.map((d) => DAY_NAMES[d]).join('، '));
  if (p.fromMinute != null && p.toMinute != null) out.push(`${clock(p.fromMinute)} – ${clock(p.toMinute)}`);
  if (p.branchIds.length) out.push(p.branchIds.length === 1 ? (opt.branches.find((b) => b.id === p.branchIds[0])?.name ?? 'فرع') : `${p.branchIds.length} فروع`);
  if (p.orderTypes.length) out.push(p.orderTypes.map((t) => ORDER_TYPE_NAMES[t] ?? t).join(' / '));
  if (p.maxUnits) out.push(`حتى ${p.maxUnits} ${p.kind === 'BUY_GET' ? 'مجموعات' : 'وحدات'} في الطلب`);
  return out;
}
