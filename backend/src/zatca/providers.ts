import { Company, Device, Prisma, ZatcaDocument } from '@prisma/client';
import { ZatcaEnv } from './csr';
import { FatooraApi, FatooraError, SubmitResponse, describe } from './fatoora-api';
import { open } from './secret-box';
import { certificateFromToken, certificateVat, signDocument } from './signer';
import { UblDocument, localChecks } from './ubl';

export interface SubmitContext {
  doc: ZatcaDocument;
  ubl: UblDocument;
  device: Device;
  company: Company;
  /** الملف الموقّع المخزّن أو المُعاد بناؤه (ح5)؛ null لمستند لم يُوقّع بعد */
  xml: string | null;
}

export interface SubmitResult {
  status: 'REPORTED' | 'WARNING' | 'REJECTED';
  response: Prisma.InputJsonValue;
  /** المستند الموقّع ورمز QR الكامل (عند التوقيع) */
  xml?: string;
  qrCode?: string;
}

/** الجهاز غير جاهز (غير مربوط بعد): يبقى المستند معلّقًا دون استهلاك محاولات */
export class NotReadyError extends Error {}

export interface ZatcaProvider {
  submit(ctx: SubmitContext): Promise<SubmitResult>;
}

const messages = (r?: SubmitResponse) => ({
  errors: (r?.validationResults?.errorMessages ?? []).map((m) => `${m.code ?? ''}: ${m.message ?? ''}`),
  warnings: (r?.validationResults?.warningMessages ?? []).map((m) => `${m.code ?? ''}: ${m.message ?? ''}`.slice(0, 300)),
});

/** ح5: رد الهيئة الكامل (raw) يُحفظ للمرفوض فقط؛ المقبول يكفيه الحالة والتحذيرات */
function outcome(status: number, body: SubmitResponse | undefined, extra: Record<string, unknown>): Pick<SubmitResult, 'status' | 'response'> {
  const m = messages(body);
  const reported = body?.reportingStatus === 'REPORTED';
  const result: SubmitResult['status'] = !reported || status === 400 ? 'REJECTED' : status === 202 || m.warnings.length ? 'WARNING' : 'REPORTED';
  return {
    status: result,
    response: {
      ...extra, httpStatus: status, ...m,
      ...(result === 'REJECTED' ? { raw: JSON.parse(JSON.stringify(body ?? null)) } : {}),
    } as Prisma.InputJsonValue,
  };
}

// ───────────── 1) محاكاة: تحقق محلي فقط ─────────────
export class SimulationProvider implements ZatcaProvider {
  async submit({ ubl }: SubmitContext): Promise<SubmitResult> {
    const { errors, warnings } = localChecks(ubl);
    return {
      status: errors.length ? 'REJECTED' : warnings.length ? 'WARNING' : 'REPORTED',
      response: { simulated: true, errors, warnings },
    };
  }
}

// ───────────── 2) ربط مباشر مع منصة فاتورة ─────────────
export class DirectProvider implements ZatcaProvider {
  async submit(ctx: SubmitContext): Promise<SubmitResult> {
    const { doc, ubl: original, device } = ctx;
    let ubl = original;
    if (doc.signedOnDevice || device.zatcaKeyOnDevice) {
      return reportDeviceSigned(doc, device, ctx.xml);
    }
    if (device.zatcaStatus !== 'ACTIVE' || !device.zatcaToken || !device.zatcaSecret || !device.zatcaPrivateKey) {
      throw new NotReadyError(`الجهاز "${device.name}" غير مربوط بمنصة فاتورة بعد — اربطه من صفحة الفوترة الإلكترونية`);
    }
    if (device.zatcaCsidExpires && device.zatcaCsidExpires < new Date()) {
      throw new NotReadyError(`انتهت شهادة الجهاز "${device.name}" — أعد ربطه`);
    }
    const certificateBase64 = certificateFromToken(device.zatcaToken);
    const certVat = certificateVat(certificateBase64);
    let sandboxVat = false;
    if (certVat && certVat !== ubl.seller.vatNumber) {
      if (device.zatcaEnv === 'SANDBOX') {
        // بوابة المطورين تُصدر شهادة تجريبية برقم ضريبي ثابت؛ يجب أن تحمل الفاتورة نفس الرقم
        ubl = { ...ubl, seller: { ...ubl.seller, vatNumber: certVat } };
        sandboxVat = true;
      } else {
        throw new Error(`الرقم الضريبي للمنشأة (${ubl.seller.vatNumber}) يختلف عن رقم شهادة الجهاز (${certVat}) — صحّح الرقم وأعد ربط الجهاز`);
      }
    }
    const signed = signDocument(ubl, { privateKeyPem: open(device.zatcaPrivateKey), certificateBase64 });
    if (!sandboxVat && signed.invoiceHash !== doc.hash) {
      // لا يحدث إلا إذا تغيّرت بيانات الطلب بعد إصدار المستند
      throw new Error('تجزئة المستند لا تطابق التجزئة المسجّلة في السلسلة');
    }
    const api = new FatooraApi((device.zatcaEnv as ZatcaEnv) ?? 'SANDBOX');
    const { status, body } = await api.report(
      { binarySecurityToken: device.zatcaToken, secret: open(device.zatcaSecret) },
      { invoiceHash: signed.invoiceHash, uuid: doc.id, xml: signed.xml },
    );
    return {
      ...outcome(status, body, {
        env: device.zatcaEnv,
        ...(sandboxVat ? { note: `بوابة المطورين: استُخدم الرقم الضريبي للشهادة التجريبية ${certVat}` } : {}),
      }),
      xml: signed.xml,
      qrCode: signed.qr,
    };
  }
}

/**
 * مستند وقّعه جهاز الكاشير بمفتاحه: الملف جاهز (جمّعه الخادم من توقيع الجهاز) — يُرسل كما هو.
 * مستند صدر عند الخادم ولم يوقّعه الجهاز بعد ينتظر توقيعه (يصله مع المنيو التالي).
 */
async function reportDeviceSigned(doc: ZatcaDocument, device: Device, xml: string | null): Promise<SubmitResult> {
  if (device.zatcaStatus !== 'ACTIVE' || !device.zatcaToken || !device.zatcaSecret) {
    throw new NotReadyError(`الجهاز "${device.name}" غير مربوط بمنصة فاتورة — أعد ربطه من الكاشير`);
  }
  if (!doc.signedOnDevice || !xml) {
    throw new NotReadyError(`بانتظار توقيع الجهاز "${device.name}" لهذا المستند (يتم تلقائيًا عند اتصاله)`);
  }
  if (device.zatcaCsidExpires && device.zatcaCsidExpires < new Date()) {
    throw new NotReadyError(`انتهت شهادة الجهاز "${device.name}" — أعد ربطه`);
  }
  const api = new FatooraApi((device.zatcaEnv as ZatcaEnv) ?? 'SANDBOX');
  const { status, body } = await api.report(
    { binarySecurityToken: device.zatcaToken, secret: open(device.zatcaSecret) },
    { invoiceHash: doc.hash, uuid: doc.id, xml },
  );
  return outcome(status, body, { env: device.zatcaEnv, signedOnDevice: true });
}

// ───────────── 3) مزوّد وسيط معتمد ─────────────
/**
 * موصّل عام: يرسل المستند (غير موقّع) إلى رابط المزوّد، ويتوقع رد JSON:
 *   { "status": "REPORTED" | "WARNING" | "REJECTED", "errors": [], "warnings": [],
 *     "signedXml": "<base64 اختياري>", "qrCode": "<اختياري>" }
 * عند اختيار المزوّد تُضاف طبقة تحويل لصيغة واجهته في دالة map أدناه فقط.
 */
export class HttpProviderAdapter implements ZatcaProvider {
  async submit({ doc, company, xml }: SubmitContext): Promise<SubmitResult> {
    if (!xml) throw new NotReadyError('ملف المستند غير جاهز بعد');
    if (!company.zatcaProviderUrl || !company.zatcaProviderKey) {
      throw new NotReadyError('بيانات المزوّد الوسيط غير مُدخلة (الرابط ومفتاح الواجهة)');
    }
    let res: Response;
    try {
      res = await fetch(company.zatcaProviderUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${open(company.zatcaProviderKey)}` },
        body: JSON.stringify({
          uuid: doc.id,
          number: doc.number,
          type: doc.type,
          icv: doc.icv,
          previousHash: doc.previousHash,
          invoiceHash: doc.hash,
          deviceId: doc.deviceId,
          branchId: doc.branchId,
          xml: Buffer.from(xml, 'utf8').toString('base64'),
        }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (e) {
      throw new Error(`تعذّر الاتصال بالمزوّد: ${(e as Error).message}`);
    }
    const text = await res.text();
    let body: { status?: string; errors?: string[]; warnings?: string[]; signedXml?: string; qrCode?: string } = {};
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error(`رد غير مفهوم من المزوّد (${res.status}): ${text.slice(0, 200)}`);
    }
    if (res.status >= 500) throw new Error(`خطأ لدى المزوّد ${res.status}: ${describe(body)}`);
    const status = body.status === 'REPORTED' || body.status === 'WARNING' ? body.status : 'REJECTED';
    return {
      status,
      response: { provider: true, httpStatus: res.status, errors: body.errors ?? [], warnings: body.warnings ?? [] },
      xml: body.signedXml ? Buffer.from(body.signedXml, 'base64').toString('utf8') : undefined,
      qrCode: body.qrCode,
    };
  }
}

export { FatooraError };
