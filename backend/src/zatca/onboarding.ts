import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { CsrInput, ZatcaEnv, generateCsr } from './csr';
import { Credentials, FatooraApi, FatooraError, describe } from './fatoora-api';
import { open, seal } from './secret-box';
import { certificateFromToken, certificateInfo, signDocument } from './signer';
import { sellerOf } from '../org/seller';
import { INITIAL_PIH, UblDocument, UblSeller, hashXml, buildCanonicalXml } from './ubl';

export interface Step { step: string; ok: boolean; detail?: string }

/**
 * ربط جهاز كاشير بمنصة فاتورة (EGS Onboarding):
 * 1) مفتاح + CSR  2) شهادة الامتثال برمز OTP  3) فحوصات المطابقة (فاتورة، دائن، مدين)
 * 4) شهادة الإنتاج. بعدها تُوقَّع فواتير الجهاز وتُرسل تلقائيًا.
 */
/** بيانات الربط المشتركة: الجهاز، والبائع (المنشأة أو شركة الامتياز)، وحقول طلب الشهادة، وبائع المستندات النموذجية */
export async function onboardingContext(prisma: PrismaService, companyId: string, deviceId: string) {
  const device = await prisma.device.findFirst({
    where: { id: deviceId, branch: { companyId } },
    include: { branch: { include: { company: true, franchisee: true } } },
  });
  if (!device) throw new BadRequestException('الجهاز غير موجود');
  const company = device.branch.company;
  const branch = device.branch;
  // فرع الامتياز يُسجَّل لدى الهيئة برقم شركة الامتياز الضريبي (ورمز OTP من بوابتها)
  const seller = sellerOf(branch);
  if (branch.ownership === 'FRANCHISE' && !branch.franchisee) {
    throw new BadRequestException('اختر شركة الامتياز لهذا الفرع أولًا');
  }
  if (!seller.vatNumber || !/^3\d{13}3$/.test(seller.vatNumber)) {
    throw new BadRequestException(seller.franchiseeId
      ? `أدخل الرقم الضريبي الصحيح لشركة الامتياز «${seller.name}» أولًا`
      : 'أدخل الرقم الضريبي الصحيح للمنشأة أولًا');
  }
  const vatNumber = seller.vatNumber;
  const env = company.zatcaEnv as ZatcaEnv;
  const csrInput: CsrInput = {
    env,
    vatNumber,
    organizationName: seller.name,
    organizationUnit: branch.name,
    commonName: `POS-${device.id.slice(0, 8)}`,
    serialNumber: `1-POS|2-1.0|3-${device.id}`,
    invoiceTypes: '0100', // فواتير مبسّطة فقط (B2C)
    location: [branch.city, branch.district, branch.street].filter(Boolean).join(' ') || branch.name,
    industry: 'Restaurants',
  };
  const sampleSeller: UblSeller = {
    name: seller.name, vatNumber, crNumber: seller.crNumber,
    street: branch.street || 'Street', buildingNumber: branch.buildingNumber || '1234',
    district: branch.district || 'District', city: branch.city || 'Riyadh', postalCode: branch.postalCode || '12345',
  };
  return { device, env, vatNumber, csrInput, sampleSeller };
}

export async function onboardDevice(prisma: PrismaService, companyId: string, deviceId: string, otp: string) {
  const { device, env, csrInput, sampleSeller } = await onboardingContext(prisma, companyId, deviceId);
  if (!/^\d{6}$/.test(otp)) throw new BadRequestException('رمز OTP من 6 أرقام');

  const api = new FatooraApi(env);
  const log: Step[] = [];
  const save = (data: Prisma.DeviceUpdateInput) => prisma.device.update({ where: { id: device.id }, data });

  try {
    // 1) المفتاح وطلب الشهادة
    const csr = generateCsr(csrInput);
    log.push({ step: 'إنشاء المفتاح وطلب الشهادة (CSR)', ok: true });

    // 2) شهادة الامتثال
    const { body: compliance } = await api.complianceCsid(csr.csrForApi, otp);
    const complianceCreds: Credentials = { binarySecurityToken: compliance.binarySecurityToken, secret: compliance.secret };
    await save({
      zatcaStatus: 'COMPLIANCE',
      zatcaEnv: env,
      zatcaPrivateKey: seal(csr.privateKeyPem),
      zatcaComplianceToken: compliance.binarySecurityToken,
      zatcaComplianceSecret: seal(compliance.secret),
      zatcaComplianceRequestId: String(compliance.requestID),
    });
    log.push({ step: 'شهادة الامتثال (Compliance CSID)', ok: true, detail: `requestID ${compliance.requestID}` });

    // 3) فحوصات المطابقة: ثلاثة مستندات نموذجية بسلسلة مستقلة عن فواتير الجهاز
    const creds = { privateKeyPem: csr.privateKeyPem, certificateBase64: certificateFromToken(compliance.binarySecurityToken) };
    let pih = INITIAL_PIH;
    let firstNumber = '';
    const types = [['INVOICE', 'فاتورة مبسّطة'], ['CREDIT_NOTE', 'إشعار دائن مبسّط'], ['DEBIT_NOTE', 'إشعار مدين مبسّط']] as const;
    for (const [i, [type, label]] of types.entries()) {
      const number = `CMP-${i + 1}`;
      if (i === 0) firstNumber = number;
      const sample: UblDocument = {
        type, number, uuid: randomUUID(), issuedAt: new Date(), icv: i + 1, previousHash: pih, seller: sampleSeller,
        lines: [{ name: 'Compliance item', quantity: 1, net: 1000, vat: 150, taxRateBp: 1500 }],
        discountNet: 0, subtotal: 1000, vatAmount: 150, total: 1150, paymentMeansCode: '10',
        billingReference: type === 'INVOICE' ? undefined : firstNumber,
        creditReason: type === 'INVOICE' ? undefined : 'Compliance check',
      };
      const signed = signDocument(sample, creds);
      const { status, body } = await api.complianceInvoice(complianceCreds, {
        invoiceHash: signed.invoiceHash, uuid: sample.uuid, xml: signed.xml,
      });
      const ok = status !== 400 && body?.reportingStatus === 'REPORTED';
      const warnings = (body?.validationResults?.warningMessages ?? []).map((w) => w.message).filter(Boolean);
      log.push({
        step: `فحص المطابقة: ${label}`,
        ok,
        detail: ok ? (warnings.length ? `تحذيرات: ${warnings.join(' | ')}` : undefined) : describe(body),
      });
      if (!ok) throw new Error(`رُفض ${label}: ${describe(body)}`);
      pih = hashXml(buildCanonicalXml(sample));
    }

    // 4) شهادة الإنتاج
    const { body: production } = await api.productionCsid(complianceCreds, String(compliance.requestID));
    const certB64 = certificateFromToken(production.binarySecurityToken);
    const info = certificateInfo(certB64);
    await save({
      zatcaStatus: 'ACTIVE',
      zatcaToken: production.binarySecurityToken,
      zatcaSecret: seal(production.secret),
      zatcaCsidExpires: info.validTo,
      zatcaOnboardedAt: new Date(),
      // المفتاح عند الخادم (الربط من لوحة التحكم)
      zatcaKeyOnDevice: false,
      zatcaDeviceKey: null,
      zatcaPendingKey: null,
    });
    log.push({ step: 'شهادة الإنتاج (Production CSID)', ok: true, detail: `صالحة حتى ${info.validTo.toISOString().slice(0, 10)}` });
    await save({ zatcaLog: log as unknown as Prisma.InputJsonValue });
    return { status: 'ACTIVE', log };
  } catch (e) {
    const msg = e instanceof FatooraError || e instanceof Error ? e.message : String(e);
    log.push({ step: 'توقف الربط', ok: false, detail: msg });
    await save({ zatcaStatus: 'FAILED', zatcaLog: log as unknown as Prisma.InputJsonValue });
    return { status: 'FAILED', log };
  }
}

/** للاستخدام لاحقًا: فك سر الامتثال إن احتجنا إعادة طلب شهادة الإنتاج */
export const complianceSecret = (sealed: string) => open(sealed);
