/**
 * التجزئة: البيع بالقياس (الوزن والحجم والطول) وقراءة الباركود وملصقات الموازين.
 * دوال نقية بلا قاعدة بيانات، ونسختها في الكاشير: cashier_app/lib/retail/measure.dart
 * حالات الاختبار المشتركة: shared/retail-vectors.json (أي تغيير في القاعدة يُختبر في الطرفين).
 *
 * المال أعداد صحيحة بالهللة. سطر القياس كميته 1، وسعره (unitPrice) سعر الجزء المقيس شاملًا الضريبة،
 * والقياس بالألف (جرام أو مل أو مم) في measureMilli، وسعر الوحدة الكاملة (الكيلو) في measureUnitPrice.
 */

/** وحدات البيع بالقياس: السعر لكل وحدة كاملة، والقياس يُحفظ بأجزائها من الألف */
export const MEASURE_UNITS = ['KG', 'L', 'M'] as const;
export type MeasureUnit = (typeof MEASURE_UNITS)[number];

/** رمز الوحدة في الفاتورة الإلكترونية (UN/ECE Rec 20): السطر العادي PCE كما هو */
export const UBL_UNIT: Record<MeasureUnit, string> = { KG: 'KGM', L: 'LTR', M: 'MTR' };

/** كمية سطر الفاتورة ووحدته: سطر القياس بالكيلو/اللتر/المتر، والعادي بعدد الحبات */
export function ublQuantity(i: { quantity: number; measureMilli?: number | null; measureUnit?: string | null }): { quantity: number; unitCode?: string } {
  if (i.measureMilli != null && i.measureUnit != null && i.measureUnit in UBL_UNIT) {
    return { quantity: i.measureMilli / 1000, unitCode: UBL_UNIT[i.measureUnit as MeasureUnit] };
  }
  return { quantity: i.quantity };
}

/** أكبر قياس في سطر واحد: 999.999 وحدة (أي ميزان تجزئة دون ذلك بكثير) */
export const MAX_MEASURE_MILLI = 999_999;

/** سعر الجزء المقيس: سعر الوحدة × القياس ÷ 1000، مقرّبًا لأقرب هللة (النصف لأعلى) كما تطبع الموازين */
export function measuredPrice(unitPrice: number, milli: number): number {
  return Math.floor((unitPrice * milli + 500) / 1000);
}

/** رقم التحقق لـ EAN-8 وEAN-13 وUPC-A: من اليمين الأوزان 3 ثم 1 بالتناوب */
export function eanCheckDigit(data: string): number {
  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    const d = data.charCodeAt(data.length - 1 - i) - 48;
    sum += i % 2 === 0 ? d * 3 : d;
  }
  return (10 - (sum % 10)) % 10;
}

/**
 * ينظّف ما أرسله القارئ ويتحقق منه: أرقام فقط، بطول 8 أو 12 أو 13، ورقم تحقق صحيح.
 * UPC-A (12) يُكمَّل بصفر في أوله ليطابق نفس الصنف المسجّل بـ EAN-13. يعيد null لغير الصالح.
 */
export function normalizeBarcode(raw: string): string | null {
  const s = raw.trim();
  if (!/^\d+$/.test(s)) return null;
  if (s.length !== 8 && s.length !== 12 && s.length !== 13) return null;
  if (eanCheckDigit(s.slice(0, -1)) !== s.charCodeAt(s.length - 1) - 48) return null;
  return s.length === 12 ? '0' + s : s;
}

/** صيغة ملصق ميزان (لكل منشأة، تُضبط من اللوحة): GS1 يترك بنية البادئات 20-29 لكل سوق */
export interface LabelFormat {
  id: string;
  /** بادئة تميّز الملصق، مثل 2 أو 22 أو 226 */
  prefix: string;
  /** طول كود الصنف شاملًا البادئة (كما يطبعه الميزان ويُسجَّل في الصنف) */
  identityLength: number;
  valueKind: 'WEIGHT' | 'PRICE';
  valueLength: number;
  /** كسور القيمة: الوزن بالكيلو (حتى 3 = جرام)، والسعر (حتى 2 = هللة) */
  valueDecimals: number;
  /** خانة تحقق للسعر بعد كود الصنف (بعض الأسواق): تُتخطّى، ورقم تحقق الباركود كاملًا يحمي القراءة */
  priceCheckDigit: boolean;
}

export interface ScaleLabel {
  formatId: string;
  /** كود الصنف كما في الصنف (scaleCode) */
  identity: string;
  valueKind: 'WEIGHT' | 'PRICE';
  /** الوزن بالجرام (WEIGHT) */
  milli?: number;
  /** السعر بالهللة شامل الضريبة (PRICE) */
  price?: number;
}

/** سبب رفض الصيغة، أو null إن كانت سليمة (يستخدمه الخادم قبل الحفظ) */
export function labelFormatError(f: Omit<LabelFormat, 'id'>): string | null {
  if (!/^\d{1,6}$/.test(f.prefix)) return 'البادئة أرقام من 1 إلى 6 خانات';
  if (!Number.isInteger(f.identityLength) || f.identityLength < f.prefix.length || f.identityLength > 10) {
    return 'كود الصنف يشمل البادئة ولا يزيد على 10 خانات';
  }
  if (f.valueKind !== 'WEIGHT' && f.valueKind !== 'PRICE') return 'نوع القيمة: وزن أو سعر';
  if (!Number.isInteger(f.valueLength) || f.valueLength < 3 || f.valueLength > 6) return 'طول القيمة من 3 إلى 6 خانات';
  const maxDec = f.valueKind === 'WEIGHT' ? 3 : 2;
  if (!Number.isInteger(f.valueDecimals) || f.valueDecimals < 0 || f.valueDecimals > maxDec) {
    return f.valueKind === 'WEIGHT' ? 'كسور الوزن من 0 إلى 3' : 'كسور السعر من 0 إلى 2';
  }
  if (f.identityLength + (f.priceCheckDigit ? 1 : 0) + f.valueLength + 1 !== 13) {
    return 'كود الصنف + القيمة + خانة التحقق يجب أن تساوي 13 خانة';
  }
  return null;
}

/**
 * يقرأ ملصق الميزان بالصيغ المفعّلة. البادئة الأطول تفوز (226 قبل 22) حتى تتعايش موازين مختلفة.
 * يعيد null إن لم يكن ملصق ميزان (فيُبحث عنه كباركود عادي).
 */
export function parseScaleLabel(code: string, formats: LabelFormat[]): ScaleLabel | null {
  if (code.length !== 13 || normalizeBarcode(code) !== code) return null;
  const f = formats
    .filter((x) => code.startsWith(x.prefix) && labelFormatError(x) === null)
    .sort((a, b) => b.prefix.length - a.prefix.length)[0];
  if (!f) return null;
  const start = f.identityLength + (f.priceCheckDigit ? 1 : 0);
  const value = Number(code.slice(start, start + f.valueLength));
  const identity = code.slice(0, f.identityLength);
  if (f.valueKind === 'WEIGHT') return { formatId: f.id, identity, valueKind: 'WEIGHT', milli: value * 10 ** (3 - f.valueDecimals) };
  return { formatId: f.id, identity, valueKind: 'PRICE', price: value * 10 ** (2 - f.valueDecimals) };
}

/** حقول القياس في سطر الطلب القادم من الجهاز */
export interface MeasuredLineInput {
  quantity: number;
  unitPrice: number;
  measureMilli?: number | null;
  measureUnit?: string | null;
  measureUnitPrice?: number | null;
  modifiers?: { price?: number }[] | null;
}

/**
 * سلامة سطر القياس قبل الحفظ. السطر العادي (بلا قياس) يمرّ كما هو دون أي فحص جديد.
 * سطر القياس يحمل الوزن وسعر الوحدة دائمًا (ملصق وزن أو وزن يدوي)، فسعره يُعاد حسابه ويُطابق.
 * ملصق السعر (PRICE) لا يُعرف وزنه بدقة: يُرسل سطرًا عاديًا كميته 1 بسعر الملصق (بلا حقول قياس).
 */
export function measuredLineError(i: MeasuredLineInput): string | null {
  const has = i.measureMilli != null || i.measureUnit != null || i.measureUnitPrice != null;
  if (!has) return null;
  if (i.measureMilli == null || i.measureUnit == null || i.measureUnitPrice == null) {
    return 'measured line needs measureMilli, measureUnit and measureUnitPrice';
  }
  if (!(MEASURE_UNITS as readonly string[]).includes(i.measureUnit)) return `unknown measure unit ${i.measureUnit}`;
  if (!Number.isInteger(i.measureMilli) || i.measureMilli < 1 || i.measureMilli > MAX_MEASURE_MILLI) {
    return `measure out of range: ${i.measureMilli}`;
  }
  if (i.quantity !== 1) return `measured line quantity must be 1, got ${i.quantity}`;
  if ((i.modifiers ?? []).some((m) => (m.price ?? 0) !== 0)) return 'measured line cannot carry priced modifiers';
  if (!Number.isInteger(i.measureUnitPrice) || i.measureUnitPrice < 0) return 'bad measureUnitPrice';
  const expected = measuredPrice(i.measureUnitPrice, i.measureMilli);
  if (i.unitPrice !== expected) return `measured price mismatch: ${i.measureUnitPrice} × ${i.measureMilli}/1000 = ${expected} != ${i.unitPrice}`;
  return null;
}
