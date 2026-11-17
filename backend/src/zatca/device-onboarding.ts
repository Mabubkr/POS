import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createPublicKey, verify } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { csrInfo, parseCsr } from './csr';
import { Credentials, FatooraApi, FatooraError, describe } from './fatoora-api';
import { onboardingContext, Step } from './onboarding';
import { open, seal } from './secret-box';
import { certificateFromToken, certificateInfo } from './signer';
import { INITIAL_PIH } from './ubl';

/**
 * ربط الجهاز بالهيئة والمفتاح الخاص على جهاز الكاشير (معايير الأمان 1.2):
 *  1) start  : الخادم يعطي الجهاز بيانات طلب الشهادة وبيانات البائع للمستندات النموذجية.
 *  2) csr    : الجهاز يولّد مفتاحه ويرسل الطلب (CSR) مع OTP؛ الخادم يتحقق منه ويمرّره للهيئة،
 *              ويعيد شهادة الامتثال.
 *  3) finish : الجهاز يوقّع ثلاثة مستندات نموذجية بمفتاحه؛ الخادم يتحقق من التوقيع ويرسلها
 *              لفحص المطابقة، ثم يطلب شهادة الإنتاج ويعيدها.
 * الخادم لا يرى المفتاح الخاص أبدًا. ربط جديد لجهاز مربوط لا يمس شهادته الحالية حتى ينجح.
 */

const SAMPLE_TYPES = [
  ['INVOICE', 'فاتورة مبسّطة'],
  ['CREDIT_NOTE', 'إشعار دائن مبسّط'],
  ['DEBIT_NOTE', 'إشعار مدين مبسّط'],
] as const;

export interface DeviceSample {
  type: string;
  uuid: string;
  invoiceHash: string;
  xml: string;
}

/** بيانات الشهادة العامة التي يحتاجها الجهاز للتوقيع ورمز QR */
export function certificatePayload(certificateBase64: string) {
  const info = certificateInfo(certificateBase64);
  return {
    certificateBase64,
    issuer: info.issuer,
    serial: info.serial,
    publicKeyDer: Buffer.from(info.publicKeyDer).toString('base64'),
    certSignature: info.signature.toString('base64'),
    validTo: info.validTo.toISOString(),
  };
}

const message = (e: unknown) => (e instanceof FatooraError || e instanceof Error ? e.message : String(e));

export async function startDeviceOnboarding(prisma: PrismaService, companyId: string, deviceId: string) {
  const { env, csrInput, sampleSeller } = await onboardingContext(prisma, companyId, deviceId);
  return { env, csr: csrInput, seller: sampleSeller };
}

export async function submitDeviceCsr(prisma: PrismaService, companyId: string, deviceId: string, otp: string, csr: string) {
  const { device, env, csrInput } = await onboardingContext(prisma, companyId, deviceId);
  let parsed: ReturnType<typeof parseCsr>;
  try {
    parsed = parseCsr(csr);
  } catch (e) {
    throw new BadRequestException(message(e));
  }
  // الطلب يجب أن يحمل بيانات هذا الجهاز بالضبط (لا يطلب جهاز شهادة باسم غيره)
  if (!parsed.infoDer.equals(csrInfo(csrInput, parsed.spki))) {
    throw new BadRequestException('بيانات طلب الشهادة لا تطابق بيانات الجهاز — حدّث بيانات الكاشير وأعد المحاولة');
  }

  const wasActive = device.zatcaStatus === 'ACTIVE';
  const log: Step[] = [{
    step: 'طلب الشهادة (CSR) من الجهاز — المفتاح الخاص على الجهاز',
    ok: true,
    detail: `${env} | ${csrInput.organizationName} | ${csrInput.organizationUnit} | ${csrInput.commonName} | ${csrInput.location}`,
  }];
  const save = (data: Prisma.DeviceUpdateInput) => prisma.device.update({ where: { id: device.id }, data });
  try {
    const { body } = await new FatooraApi(env).complianceCsid(csr, otp);
    const certB64 = certificateFromToken(body.binarySecurityToken);
    const cert = certificatePayload(certB64);
    // بوابة المطورين تعيد شهادة تجريبية ثابتة لا تخص مفتاح الجهاز
    if (env !== 'SANDBOX' && cert.publicKeyDer !== parsed.spki.toString('base64')) {
      throw new Error('شهادة الامتثال الصادرة لا تطابق مفتاح الجهاز');
    }
    log.push({ step: 'شهادة الامتثال (Compliance CSID)', ok: true, detail: `requestID ${body.requestID}` });
    await save({
      // الجهاز المربوط يبقى مربوطًا بشهادته الحالية حتى ينجح الربط الجديد
      ...(wasActive ? {} : { zatcaStatus: 'COMPLIANCE', zatcaEnv: env }),
      zatcaComplianceToken: body.binarySecurityToken,
      zatcaComplianceSecret: seal(body.secret),
      zatcaComplianceRequestId: String(body.requestID),
      zatcaPendingKey: parsed.spki.toString('base64'),
      zatcaLog: log as unknown as Prisma.InputJsonValue,
    });
    return { status: 'COMPLIANCE' as const, certificate: cert, log };
  } catch (e) {
    const error = message(e);
    log.push({ step: 'توقف الربط', ok: false, detail: error });
    await save({ ...(wasActive ? {} : { zatcaStatus: 'FAILED' }), zatcaPendingKey: null, zatcaLog: log as unknown as Prisma.InputJsonValue });
    return { status: 'FAILED' as const, error, log };
  }
}

/** قيمة التوقيع داخل المستند */
const signatureOf = (xml: string) => /<ds:SignatureValue>([A-Za-z0-9+/=]+)<\/ds:SignatureValue>/.exec(xml)?.[1] ?? null;

export async function finishDeviceOnboarding(prisma: PrismaService, companyId: string, deviceId: string, samples: DeviceSample[]) {
  const { device, env } = await onboardingContext(prisma, companyId, deviceId);
  if (!device.zatcaPendingKey || !device.zatcaComplianceToken || !device.zatcaComplianceSecret || !device.zatcaComplianceRequestId) {
    throw new BadRequestException('انتهت محاولة الربط — ابدأ من جديد برمز OTP جديد');
  }
  if (samples.length !== SAMPLE_TYPES.length || samples.some((s, i) => s.type !== SAMPLE_TYPES[i][0])) {
    throw new BadRequestException('المستندات النموذجية غير مكتملة');
  }
  // نتحقق من توقيع الجهاز قبل إرسالها للهيئة: رسالة أوضح من رفض الهيئة
  const key = createPublicKey({ key: Buffer.from(device.zatcaPendingKey, 'base64'), format: 'der', type: 'spki' });
  for (const [i, s] of samples.entries()) {
    const sig = signatureOf(s.xml);
    const okHash = s.xml.includes(`<ds:DigestValue>${s.invoiceHash}</ds:DigestValue>`);
    if (!sig || !okHash || !verify('sha256', Buffer.from(s.invoiceHash, 'base64'), key, Buffer.from(sig, 'base64'))) {
      throw new BadRequestException(`توقيع ${SAMPLE_TYPES[i][1]} لا يطابق مفتاح الجهاز`);
    }
  }

  const wasActive = device.zatcaStatus === 'ACTIVE';
  const log: Step[] = [...((device.zatcaLog as Step[] | null) ?? []).filter((s) => s.ok)];
  const save = (data: Prisma.DeviceUpdateInput) => prisma.device.update({ where: { id: device.id }, data });
  const api = new FatooraApi(env);
  const creds: Credentials = { binarySecurityToken: device.zatcaComplianceToken, secret: open(device.zatcaComplianceSecret) };
  try {
    for (const [i, s] of samples.entries()) {
      const label = SAMPLE_TYPES[i][1];
      const { status, body } = await api.complianceInvoice(creds, { invoiceHash: s.invoiceHash, uuid: s.uuid, xml: s.xml });
      const ok = status !== 400 && body?.reportingStatus === 'REPORTED';
      const warnings = (body?.validationResults?.warningMessages ?? []).map((w) => w.message).filter(Boolean);
      log.push({ step: `فحص المطابقة: ${label} (موقّع على الجهاز)`, ok, detail: ok ? (warnings.length ? `تحذيرات: ${warnings.join(' | ')}` : undefined) : describe(body) });
      if (!ok) throw new Error(`رُفض ${label}: ${describe(body)}`);
    }

    const { body: production } = await api.productionCsid(creds, device.zatcaComplianceRequestId);
    const certB64 = certificateFromToken(production.binarySecurityToken);
    const cert = certificatePayload(certB64);
    if (env !== 'SANDBOX' && cert.publicKeyDer !== device.zatcaPendingKey) {
      throw new Error('شهادة الإنتاج الصادرة لا تطابق مفتاح الجهاز');
    }
    log.push({ step: 'شهادة الإنتاج (Production CSID)', ok: true, detail: `صالحة حتى ${cert.validTo.slice(0, 10)}` });
    const updated = await save({
      zatcaStatus: 'ACTIVE',
      zatcaEnv: env,
      zatcaToken: production.binarySecurityToken,
      zatcaSecret: seal(production.secret),
      zatcaCsidExpires: new Date(cert.validTo),
      zatcaOnboardedAt: new Date(),
      zatcaKeyOnDevice: true,
      zatcaDeviceKey: device.zatcaPendingKey,
      zatcaPendingKey: null,
      zatcaPrivateKey: null, // لا مفتاح عند الخادم بعد اليوم
      zatcaLog: log as unknown as Prisma.InputJsonValue,
    });
    // سلسلة الفواتير: الجهاز يكمل من آخر مستند صدر لهذا الجهاز (العدّاد ملكه من الآن)
    const chain = { icv: updated.invoiceCounter, pih: updated.lastInvoiceHash ?? INITIAL_PIH };
    return { status: 'ACTIVE' as const, certificate: cert, chain, log };
  } catch (e) {
    const error = message(e);
    log.push({ step: 'توقف الربط', ok: false, detail: error });
    await save({ ...(wasActive ? {} : { zatcaStatus: 'FAILED' }), zatcaPendingKey: null, zatcaLog: log as unknown as Prisma.InputJsonValue });
    return { status: 'FAILED' as const, error, log };
  }
}
