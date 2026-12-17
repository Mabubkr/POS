import { UblDocument, UblLine, UblSeller } from './ubl';

/**
 * المستندات التي يوقّعها جهاز الكاشير لحظة البيع (ح1-4): يرسل الجهاز بيانات المستند كما بناها،
 * وتجزئتها، وتوقيعه، ووقت التوقيع، ورمز QR المطبوع. الخادم يعيد بناء الشكل القانوني من البيانات
 * ويتحقق أن التجزئة والتوقيع والـ QR هي نفسها، ثم يجمّع الملف الموقّع ويرسله للهيئة.
 */
export interface DeviceDocInput {
  type: string;
  ubl: unknown;
  hash: string;
  signature: string;
  signingTime: string;
  qr?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const B64_HASH = /^[A-Za-z0-9+/]{43}=$/;

function fail(msg: string): never {
  throw new Error(`بيانات المستند من الجهاز غير صالحة: ${msg}`);
}
const str = (v: unknown, name: string, max: number): string => {
  if (typeof v !== 'string' || v.length > max) fail(name);
  return v;
};
const optStr = (v: unknown, name: string, max: number): string | null => (v == null ? null : str(v, name, max));
const int = (v: unknown, name: string, min = 0): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) fail(name);
  return v;
};

/** يقرأ بيانات المستند كما أرسلها الجهاز ويتحقق من شكلها (لا يثق بشيء) */
export function ublFromDevice(raw: unknown): UblDocument {
  if (!raw || typeof raw !== 'object') fail('ubl');
  const j = raw as Record<string, unknown>;
  const type = str(j.type, 'type', 20);
  if (!['INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE'].includes(type)) fail('type');
  const uuid = str(j.uuid, 'uuid', 36);
  if (!UUID.test(uuid)) fail('uuid');
  const issuedAt = new Date(str(j.issuedAt, 'issuedAt', 40));
  if (Number.isNaN(issuedAt.getTime())) fail('issuedAt');
  const previousHash = str(j.previousHash, 'previousHash', 100);
  if (!/^[A-Za-z0-9+/=]+$/.test(previousHash)) fail('previousHash');

  const s = j.seller as Record<string, unknown> | undefined;
  if (!s || typeof s !== 'object') fail('seller');
  const seller: UblSeller = {
    name: str(s.name, 'seller.name', 300),
    vatNumber: str(s.vatNumber, 'seller.vatNumber', 20),
    crNumber: optStr(s.crNumber, 'seller.crNumber', 40),
    street: optStr(s.street, 'seller.street', 300),
    buildingNumber: optStr(s.buildingNumber, 'seller.buildingNumber', 40),
    district: optStr(s.district, 'seller.district', 300),
    city: optStr(s.city, 'seller.city', 300),
    postalCode: optStr(s.postalCode, 'seller.postalCode', 40),
  };

  if (!Array.isArray(j.lines) || j.lines.length === 0 || j.lines.length > 500) fail('lines');
  const lines: UblLine[] = (j.lines as Record<string, unknown>[]).map((l, i) => {
    if (!l || typeof l !== 'object') fail(`lines[${i}]`);
    const q = l.quantity;
    if (typeof q !== 'number' || !(q > 0) || q > 1e6) fail(`lines[${i}].quantity`);
    // وحدة سطر القياس (التجزئة) من الجهاز؛ غيابها = PCE كما كان
    const u = l.unitCode;
    if (u !== undefined && u !== 'KGM' && u !== 'LTR' && u !== 'MTR') fail(`lines[${i}].unitCode`);
    return {
      name: str(l.name, `lines[${i}].name`, 500),
      quantity: q,
      ...(u ? { unitCode: u as string } : {}),
      net: int(l.net, `lines[${i}].net`),
      vat: int(l.vat, `lines[${i}].vat`),
      taxRateBp: int(l.taxRateBp, `lines[${i}].taxRateBp`),
    };
  });

  return {
    type: type as UblDocument['type'],
    number: str(j.number, 'number', 60),
    uuid,
    issuedAt,
    icv: int(j.icv, 'icv', 1),
    previousHash,
    seller,
    lines,
    discountNet: int(j.discountNet, 'discountNet'),
    subtotal: int(j.subtotal, 'subtotal'),
    vatAmount: int(j.vatAmount, 'vatAmount'),
    total: int(j.total, 'total'),
    paymentMeansCode: str(j.paymentMeansCode, 'paymentMeansCode', 5),
    billingReference: optStr(j.billingReference, 'billingReference', 60) ?? undefined,
    creditReason: optStr(j.creditReason, 'creditReason', 1000) ?? undefined,
  };
}

export const isB64Hash = (h: unknown): h is string => typeof h === 'string' && B64_HASH.test(h);
