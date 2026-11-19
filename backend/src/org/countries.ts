/**
 * الدول المدعومة لفروع المنشأة: العملة والمنطقة الزمنية الافتراضيتان عند اختيار الدولة.
 * نسبة الضريبة لا تُفترض خارج السعودية: يُدخلها مدير المنشأة لكل فرع (تتغير الأنظمة، ولكل جهة تسجيلها).
 * الفوترة الإلكترونية لهيئة الزكاة (ZATCA) للسعودية فقط؛ غيرها فاتورة ضريبية عادية حتى تُضاف أنظمتها.
 */
export interface Country {
  code: string;
  nameAr: string;
  currency: string;
  /** رمز العملة على الإيصال والشاشات */
  symbolAr: string;
  symbolEn: string;
  /** المنازل العشرية للعرض (المبالغ تُخزَّن دائمًا بجزء من مئة) */
  decimals: number;
  timezone: string;
  /** نسبة الضريبة الافتراضية بنقاط الأساس، للسعودية فقط */
  defaultTaxBp?: number;
  zatca: boolean;
}

export const COUNTRIES: Country[] = [
  { code: 'SA', nameAr: 'السعودية', currency: 'SAR', symbolAr: 'ر.س', symbolEn: 'SAR', decimals: 2, timezone: 'Asia/Riyadh', defaultTaxBp: 1500, zatca: true },
  { code: 'AE', nameAr: 'الإمارات', currency: 'AED', symbolAr: 'د.إ', symbolEn: 'AED', decimals: 2, timezone: 'Asia/Dubai', zatca: false },
  { code: 'QA', nameAr: 'قطر', currency: 'QAR', symbolAr: 'ر.ق', symbolEn: 'QAR', decimals: 2, timezone: 'Asia/Qatar', zatca: false },
  { code: 'BH', nameAr: 'البحرين', currency: 'BHD', symbolAr: 'د.ب', symbolEn: 'BHD', decimals: 3, timezone: 'Asia/Bahrain', zatca: false },
  { code: 'KW', nameAr: 'الكويت', currency: 'KWD', symbolAr: 'د.ك', symbolEn: 'KWD', decimals: 3, timezone: 'Asia/Kuwait', zatca: false },
  { code: 'OM', nameAr: 'عُمان', currency: 'OMR', symbolAr: 'ر.ع', symbolEn: 'OMR', decimals: 3, timezone: 'Asia/Muscat', zatca: false },
  { code: 'JO', nameAr: 'الأردن', currency: 'JOD', symbolAr: 'د.أ', symbolEn: 'JOD', decimals: 3, timezone: 'Asia/Amman', zatca: false },
  { code: 'IQ', nameAr: 'العراق', currency: 'IQD', symbolAr: 'د.ع', symbolEn: 'IQD', decimals: 0, timezone: 'Asia/Baghdad', zatca: false },
  { code: 'US', nameAr: 'الولايات المتحدة', currency: 'USD', symbolAr: '$', symbolEn: 'USD', decimals: 2, timezone: 'America/New_York', zatca: false },
];

export const countryOf = (code: string | null | undefined) => COUNTRIES.find((c) => c.code === code) ?? COUNTRIES[0];

/** منطقة زمنية صالحة؟ (اسم IANA مثل America/Chicago) */
export function validTimezone(tz: string) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
