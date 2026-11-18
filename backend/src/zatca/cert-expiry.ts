/**
 * م8 — تنبيه انتهاء شهادة جهاز الفوترة قبل حدوثه:
 * الجهاز الذي تنتهي شهادته يتوقف إرسال فواتيره للهيئة (تبقى معلّقة)، فننبّه قبل 30 يومًا،
 * ونرفع الإنذار قبل 7 أيام وعند الانتهاء. إعادة الربط برمز OTP جديد تُصدر شهادة جديدة.
 */
export const CERT_WARN_DAYS = 30;
export const CERT_URGENT_DAYS = 7;
const DAY = 86400_000;

export type CertLevel = 'expired' | 'urgent' | 'soon';

export interface CertExpiry {
  level: CertLevel;
  /** الأيام المتبقية (0 أو أقل = منتهية) */
  days: number;
  text: string;
}

/** حالة شهادة جهاز مربوط؛ null إن كانت بعيدة الانتهاء أو الجهاز غير مربوط */
export function certExpiry(d: { zatcaStatus: string; zatcaCsidExpires: Date | null; zatcaKeyOnDevice?: boolean }, now = Date.now()): CertExpiry | null {
  if (d.zatcaStatus !== 'ACTIVE' || !d.zatcaCsidExpires) return null;
  const days = Math.ceil((+d.zatcaCsidExpires - now) / DAY);
  if (days > CERT_WARN_DAYS) return null;
  const how = d.zatcaKeyOnDevice
    ? 'أعد ربطه من جهاز الكاشير نفسه (الربط مع هيئة الزكاة) برمز OTP جديد من بوابة فاتورة'
    : 'أعد ربطه من صفحة الفوترة الإلكترونية برمز OTP جديد من بوابة فاتورة';
  if (days <= 0) {
    return { level: 'expired', days, text: `انتهت شهادة الجهاز — فواتيره لا تُرسل للهيئة وتبقى معلّقة حتى يُعاد ربطه. ${how}.` };
  }
  const when = days === 1 ? 'غدًا' : days === 2 ? 'خلال يومين' : days <= 10 ? `خلال ${days} أيام` : `خلال ${days} يومًا`;
  return {
    level: days <= CERT_URGENT_DAYS ? 'urgent' : 'soon',
    days,
    text: `تنتهي شهادة الجهاز ${when}، وبعدها تتوقف فواتيره عن الوصول للهيئة. ${how}.`,
  };
}
