/**
 * فك ارتباط الجهاز من لوحة التحكم (المرحلة الثانية):
 * 1) المدير يطلب الفصل من اللوحة (صالح 30 دقيقة، يمكن إلغاؤه)، والكاشير يعرف مع أول مزامنة ولا يفتح وردية جديدة.
 * 2) بعد إغلاق الوردية ورفع كل شيء يطلب الكاشير رمزًا من 6 أرقام (صالح 10 دقائق) ويعرضه.
 * 3) المدير يكتب الرمز في اللوحة: يُتحقق منه ومن أن الجهاز متصل بلا معلّق ولا وردية مفتوحة، ثم يُلغى رمز الجهاز.
 *    الكاشير يُرفض بعدها بسبب DEVICE_UNLINKED فيمسح بيانات الفرع ويعود لشاشة الربط.
 */
import { createHash, randomInt } from 'crypto';

export const UNLINK_REQUEST_MS = 30 * 60_000;
export const UNLINK_CODE_MS = 10 * 60_000;
export const UNLINK_MAX_ATTEMPTS = 5;
/** الجهاز يُعدّ متصلًا إن زامن خلال هذه المدة (يدفع كل 15 ثانية) */
export const UNLINK_SEEN_MS = 2 * 60_000;

export const unlinkActive = (at: Date | null | undefined, now = Date.now()) => !!at && now - at.getTime() < UNLINK_REQUEST_MS;
export const codeActive = (at: Date | null | undefined, now = Date.now()) => !!at && now - at.getTime() < UNLINK_CODE_MS;

export const hashUnlinkCode = (deviceId: string, code: string) => createHash('sha256').update(`${deviceId}:${code}`).digest('hex');
export const newUnlinkCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

/** حقول تُصفَّر عند الإلغاء أو الإتمام أو إيقاف الجهاز */
export const CLEAR_UNLINK = { unlinkRequestedAt: null, unlinkRequestedBy: null, unlinkCodeHash: null, unlinkCodeAt: null, unlinkAttempts: 0 } as const;
