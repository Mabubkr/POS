import { ZatcaEnv } from './csr';

/**
 * عميل واجهة "فاتورة" (ZATCA E-Invoicing Gateway).
 * SANDBOX = بوابة المطورين (للتجربة، تقبل OTP مثل 123345)
 * SIMULATION = بيئة المحاكاة (OTP حقيقي من بوابة فاتورة - المحاكاة)
 * PRODUCTION = التشغيل الفعلي
 */
const BASE: Record<ZatcaEnv, string> = {
  SANDBOX: 'https://gw-fatoora.zatca.gov.sa/e-invoicing/developer-portal',
  SIMULATION: 'https://gw-fatoora.zatca.gov.sa/e-invoicing/simulation',
  PRODUCTION: 'https://gw-fatoora.zatca.gov.sa/e-invoicing/core',
};

export interface Credentials {
  binarySecurityToken: string;
  secret: string;
}

export interface CsidResponse extends Credentials {
  requestID: number | string;
  dispositionMessage?: string;
}

export interface ValidationResults {
  status?: string;
  infoMessages?: { code?: string; message?: string }[] | null;
  warningMessages?: { code?: string; message?: string }[] | null;
  errorMessages?: { code?: string; message?: string }[] | null;
}

export interface SubmitResponse {
  reportingStatus?: string; // REPORTED | NOT_REPORTED
  clearanceStatus?: string;
  validationResults?: ValidationResults;
}

export class FatooraError extends Error {
  constructor(public status: number, public body: unknown, message: string) {
    super(message);
  }
}

/** رسالة مقروءة من رد ZATCA */
export function describe(body: unknown): string {
  const b = body as { validationResults?: ValidationResults; message?: string; errors?: { message?: string }[] } | null;
  const errs = b?.validationResults?.errorMessages ?? [];
  if (errs.length) return errs.map((e) => `${e.code ?? ''} ${e.message ?? ''}`.trim()).join(' | ');
  if (b?.errors?.length) return b.errors.map((e) => e.message).join(' | ');
  if (b?.message) return b.message;
  return typeof body === 'string' ? body.slice(0, 500) : JSON.stringify(body).slice(0, 500);
}

export class FatooraApi {
  constructor(private readonly env: ZatcaEnv) {}

  private async call<T>(path: string, init: { body: unknown; otp?: string; auth?: Credentials; headers?: Record<string, string> }) {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Accept-Language': 'en',
      'Accept-Version': 'V2',
      ...init.headers,
    };
    if (init.otp) headers.OTP = init.otp;
    if (init.auth) {
      headers.Authorization =
        'Basic ' + Buffer.from(`${init.auth.binarySecurityToken}:${init.auth.secret}`).toString('base64');
    }
    let res: Response;
    try {
      // ZATCA_BASE_URL للاختبار فقط (خادم محاكاة محلي)
      res = await fetch(`${process.env.ZATCA_BASE_URL ?? BASE[this.env]}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(init.body),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (e) {
      throw new FatooraError(0, null, `تعذّر الاتصال بمنصة فاتورة: ${(e as Error).message}`);
    }
    const text = await res.text();
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      /* نص غير JSON */
    }
    // 200 مقبول، 202 مقبول مع تحذيرات، 400 مرفوض (مع تفاصيل التحقق)
    if (res.status === 200 || res.status === 202) return { status: res.status, body: body as T };
    if (res.status === 400 && (body as SubmitResponse)?.validationResults) return { status: 400, body: body as T };
    throw new FatooraError(res.status, body, `ZATCA ${res.status}: ${describe(body)}`);
  }

  /** الخطوة 1: شهادة الامتثال (Compliance CSID) بإرسال CSR ورمز OTP */
  complianceCsid(csrForApi: string, otp: string) {
    return this.call<CsidResponse>('/compliance', { body: { csr: csrForApi }, otp });
  }

  /** الخطوة 2: فحوصات المطابقة — إرسال مستندات نموذجية موقّعة بشهادة الامتثال */
  complianceInvoice(auth: Credentials, doc: { invoiceHash: string; uuid: string; xml: string }) {
    return this.call<SubmitResponse>('/compliance/invoices', {
      auth,
      body: { invoiceHash: doc.invoiceHash, uuid: doc.uuid, invoice: Buffer.from(doc.xml, 'utf8').toString('base64') },
    });
  }

  /** الخطوة 3: شهادة الإنتاج (Production CSID) */
  productionCsid(auth: Credentials, complianceRequestId: string) {
    return this.call<CsidResponse>('/production/csids', {
      auth,
      body: { compliance_request_id: String(complianceRequestId) },
    });
  }

  /** الإبلاغ عن فاتورة مبسّطة (خلال 24 ساعة من إصدارها) */
  report(auth: Credentials, doc: { invoiceHash: string; uuid: string; xml: string }) {
    return this.call<SubmitResponse>('/invoices/reporting/single', {
      auth,
      headers: { 'Clearance-Status': '0' },
      body: { invoiceHash: doc.invoiceHash, uuid: doc.uuid, invoice: Buffer.from(doc.xml, 'utf8').toString('base64') },
    });
  }
}
