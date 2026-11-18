import { createHash } from 'crypto';
import { Prisma, PrismaClient, ZatcaDocument } from '@prisma/client';
import { ublFromDevice } from './device-documents';
import { assembleSigned, CertParts, certificateInfo } from './signer';
import { buildCanonicalXml, hashXml } from './ubl';

/**
 * ح5 — تخزين مستندات الهيئة:
 * المستند الذي وقّعه جهاز الكاشير لا يُخزَّن ملفه (≈ 7 ك.ب لكل فاتورة)، بل ما يكفي لإعادة بنائه
 * بايتًا ببايت: بيانات المستند كما بناها الجهاز (deviceUbl) + التوقيع + وقته + الشهادة (تُخزَّن مرة
 * لكل جهاز في ZatcaCertificate). الملف المُعاد بناؤه يُتحقق من تجزئته قبل استعماله، فإن اختلفت
 * لا يُرسل ولا يُنزّل (يظهر الخطأ صريحًا).
 */

type Db = PrismaClient | Prisma.TransactionClient;

/** أجزاء الشهادة اللازمة للتوقيع المجمّع ورمز QR */
export function certParts(certificateBase64: string): CertParts {
  const info = certificateInfo(certificateBase64);
  return {
    certificateBase64,
    issuer: info.issuer,
    serial: info.serial,
    publicKeyDer: Buffer.from(info.publicKeyDer),
    signature: info.signature,
  };
}

/** معرّف الشهادة في جدول الشهادات (يُضاف أول مرة فقط) */
export async function certificateRef(db: Db, companyId: string, deviceId: string, certificateBase64: string): Promise<string> {
  const fingerprint = createHash('sha256').update(Buffer.from(certificateBase64, 'base64')).digest('hex');
  const found = await db.zatcaCertificate.findUnique({ where: { fingerprint }, select: { id: true } });
  if (found) return found.id;
  const validTo = certificateInfo(certificateBase64).validTo;
  try {
    const row = await db.zatcaCertificate.create({
      data: { companyId, deviceId, fingerprint, certificate: certificateBase64, validTo },
      select: { id: true },
    });
    return row.id;
  } catch (e) {
    // سباق بين طلبين: الشهادة أُضيفت للتو
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      return (await db.zatcaCertificate.findUniqueOrThrow({ where: { fingerprint }, select: { id: true } })).id;
    }
    throw e;
  }
}

/** هل يمكن إعادة بناء الملف من بياناته (بلا ملف مخزّن)؟ */
export const rebuildable = (doc: Pick<ZatcaDocument, 'deviceUbl' | 'signature' | 'signingTime' | 'certificateId'>) =>
  !!(doc.deviceUbl && doc.signature && doc.signingTime && doc.certificateId);

/** الملف الموقّع للمستند: المخزّن إن وُجد، وإلا يُعاد بناؤه ويُتحقق من تجزئته */
export async function documentXml(db: Db, doc: ZatcaDocument): Promise<string> {
  if (doc.xml) return doc.xml;
  if (!rebuildable(doc)) throw new Error('ملف المستند غير متاح (لا ملف مخزّن ولا بيانات لإعادة بنائه)');
  const cert = await db.zatcaCertificate.findUniqueOrThrow({ where: { id: doc.certificateId! } });
  const ubl = ublFromDevice(doc.deviceUbl);
  if (hashXml(buildCanonicalXml(ubl)) !== doc.hash) {
    throw new Error('تعذّرت إعادة بناء ملف المستند: التجزئة لا تطابق المسجّلة');
  }
  return assembleSigned(ubl, doc.hash, doc.signature!, certParts(cert.certificate), doc.signingTime!).xml;
}
