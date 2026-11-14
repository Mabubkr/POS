import { BadRequestException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * رقم الفاتورة المطبوع: يُولَّد على الجهاز وقت البيع (يعمل بلا إنترنت) من صيغة المنشأة.
 *   {REGION}  كود المنطقة   {BRANCH} كود الفرع   {DEVICE} رقم الجهاز في الفرع   {SEQ} تسلسل الجهاز
 * التسلسل لكل جهاز لا يُصفَّر ولا يتكرر؛ ومع كود الفرع ورقم الجهاز يصبح الرقم فريدًا على مستوى المنشأة
 * (شرط الهيئة: رقم فاتورة لا يتكرر). الرقم يُحفظ مع الطلب، فتغيير الصيغة أو نقل الفرع لمنطقة أخرى لا يمس الفواتير السابقة.
 */
export const DEFAULT_INVOICE_FORMAT = '{BRANCH}-{DEVICE}-{SEQ}';
export const SEQ_DIGITS = 7;

export function checkInvoiceFormat(raw: string) {
  const f = raw.trim().toUpperCase();
  if (f.length > 40) throw new BadRequestException('صيغة رقم الفاتورة طويلة');
  const rest = f.replace(/\{(REGION|BRANCH|DEVICE|SEQ)\}/g, '');
  if (/[{}]/.test(rest)) throw new BadRequestException('الرموز المسموحة: {REGION} {BRANCH} {DEVICE} {SEQ}');
  if (!/^[A-Z0-9\-/]*$/.test(rest)) throw new BadRequestException('الصيغة: حروف إنجليزية وأرقام وشرطات بين الرموز');
  for (const t of ['{BRANCH}', '{DEVICE}', '{SEQ}']) {
    if ((f.match(new RegExp(t.replace(/[{}]/g, '\\$&'), 'g')) ?? []).length !== 1) {
      throw new BadRequestException(`الصيغة يجب أن تحتوي ${t} مرة واحدة (حتى لا يتكرر رقم بين فرعين أو جهازين)`);
    }
  }
  return f;
}

/** الصيغة بعد تعويض كل شيء عدا التسلسل — تُرسل للجهاز */
export function invoiceTemplate(format: string, parts: { region: string | null; branch: string; device: number }) {
  return format
    .replace('{REGION}', parts.region ?? '')
    .replace('{BRANCH}', parts.branch)
    .replace('{DEVICE}', String(parts.device))
    .replace(/^-+|-+$/g, '')
    .replace(/--+/g, '-');
}

export const renderInvoice = (template: string, seq: number) => template.replace('{SEQ}', String(seq).padStart(SEQ_DIGITS, '0'));

/** كود الفرع في الرقم: الكود الثابت، أو بديل من المعرّف إن لم يُعيَّن */
export const branchToken = (b: { id: string; code: string | null }) => (b.code ?? `B${b.id.slice(0, 6)}`).toUpperCase();

export async function nextDeviceNumber(db: Db, branchId: string) {
  const r = await db.device.aggregate({ where: { branchId }, _max: { number: true } });
  return (r._max.number ?? 0) + 1;
}

/** رقم الجهاز في فرعه (يُعيَّن للأجهزة القديمة عند أول طلب) */
export async function deviceNumber(db: Db, deviceId: string, branchId: string) {
  const d = await db.device.findUniqueOrThrow({ where: { id: deviceId }, select: { number: true } });
  if (d.number != null) return d.number;
  const n = await nextDeviceNumber(db, branchId);
  await db.device.update({ where: { id: deviceId }, data: { number: n } });
  return n;
}
