import { BadRequestException, HttpException, HttpStatus } from '@nestjs/common';
import { Prisma, ZatcaDocType } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { CsrInput, ZatcaEnv, generateCsr } from './csr';
import { Credentials, FatooraApi, FatooraError, describe } from './fatoora-api';
import { open, seal } from './secret-box';
import { certificateFromToken, certificateInfo, certificateVat, signDocument } from './signer';
import { INITIAL_PIH, UblBuyer, UblDocument, UblLine, UblSeller, buildCanonicalXml, hashXml, localChecks } from './ubl';

/**
 * فواتير التوريد لشركات الامتياز فواتير ضريبية قياسية (B2B): تُصدَّق من الهيئة (clearance) قبل تسليم البضاعة.
 * وحدة الإصدار (EGS) هنا على الخادم بمفتاحها وسلسلتها (ICV/PIH)، واحدة لكل منشأة.
 * التصديق يُطبَّق في وضع الربط المباشر (DIRECT) فقط؛ المحاكاة والإيقاف لا يمنعان الإصدار.
 */

type Db = PrismaService | Prisma.TransactionClient;
export interface Step { step: string; ok: boolean; detail?: string }

const EGS_INVOICE_TYPES = '1000'; // قياسية فقط (B2B)

/** البائع: هوية المنشأة، وعنوان المستودع المورّد */
export async function supplySeller(db: Db, companyId: string, sourceId: string): Promise<UblSeller> {
  const [company, src] = await Promise.all([
    db.company.findUniqueOrThrow({ where: { id: companyId }, select: { name: true, vatNumber: true, crNumber: true } }),
    db.branch.findUniqueOrThrow({ where: { id: sourceId }, select: { street: true, buildingNumber: true, district: true, city: true, postalCode: true } }),
  ]);
  return { name: company.name, vatNumber: company.vatNumber ?? '', crNumber: company.crNumber, ...src };
}

/** المشتري: شركة الامتياز بعنوانها الوطني */
export async function supplyBuyer(db: Db, franchiseeId: string): Promise<UblBuyer> {
  const f = await db.franchisee.findUniqueOrThrow({ where: { id: franchiseeId } });
  return {
    name: f.name, vatNumber: f.vatNumber ?? '', crNumber: f.crNumber,
    street: f.street, buildingNumber: f.buildingNumber, district: f.district, city: f.city, postalCode: f.postalCode,
  };
}

/**
 * أسطر المستند: ضريبة كل سطر بالتقريب، والفرق مع ضريبة المستند الكلية يُحمَّل على أكبر سطر
 * حتى يطابق مجموع ضرائب الأسطر ضريبة المستند تمامًا.
 */
export function supplyLines(rows: { name: string; quantity: number; net: number }[], taxRateBp: number, vatTotal: number): UblLine[] {
  const lines: UblLine[] = rows.map((r) => ({
    name: r.name, quantity: r.quantity > 0 ? r.quantity : 1, net: r.net, vat: Math.round((r.net * taxRateBp) / 10000), taxRateBp,
  }));
  const diff = vatTotal - lines.reduce((s, l) => s + l.vat, 0);
  if (diff && lines.length) {
    const biggest = lines.reduce((m, l) => (l.net > m.net ? l : m), lines[0]);
    biggest.vat += diff;
  }
  return lines;
}

/** حالة الوحدة للوحة التحكم (بلا أسرار) */
export async function egsStatus(prisma: PrismaService, companyId: string) {
  const [company, egs] = await Promise.all([
    prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { zatcaMode: true, zatcaEnv: true } }),
    prisma.supplyEgs.findUnique({ where: { companyId } }),
  ]);
  return {
    mode: company.zatcaMode, env: egs?.env ?? company.zatcaEnv,
    status: egs?.status ?? 'NONE', csidExpires: egs?.csidExpires ?? null, onboardedAt: egs?.onboardedAt ?? null,
    icv: egs?.icv ?? 0, log: (egs?.log as Step[] | null) ?? [],
    enforced: company.zatcaMode === 'DIRECT',
  };
}

/** ربط وحدة التوريد بمنصة فاتورة: مفتاح + CSR ثم شهادة الامتثال بـ OTP ثم المطابقة (قياسية) ثم شهادة الإنتاج */
export async function onboardSupplyEgs(prisma: PrismaService, companyId: string, otp: string) {
  if (!/^\d{6}$/.test(otp)) throw new BadRequestException('رمز OTP من 6 أرقام');
  const company = await prisma.company.findUniqueOrThrow({ where: { id: companyId } });
  if (!company.vatNumber || !/^3\d{13}3$/.test(company.vatNumber)) throw new BadRequestException('أدخل الرقم الضريبي الصحيح للمنشأة أولًا');
  const warehouse = await prisma.branch.findFirst({
    where: { companyId, locationType: { not: 'STORE' }, status: 'ACTIVE' }, orderBy: { createdAt: 'asc' },
  });
  if (!warehouse) throw new BadRequestException('أضف مستودعًا مورّدًا أولًا (عنوانه هو عنوان البائع في فواتير التوريد)');
  const seller = await supplySeller(prisma, companyId, warehouse.id);
  const env = company.zatcaEnv as ZatcaEnv;
  const csrInput: CsrInput = {
    env, vatNumber: company.vatNumber, organizationName: company.name, organizationUnit: warehouse.name,
    commonName: `SUPPLY-${companyId.slice(0, 8)}`, serialNumber: `1-POS|2-1.0|3-supply-${companyId}`,
    invoiceTypes: EGS_INVOICE_TYPES,
    location: [warehouse.city, warehouse.district, warehouse.street].filter(Boolean).join(' ') || warehouse.name,
    industry: 'Restaurants',
  };
  const save = (data: Prisma.SupplyEgsUncheckedUpdateInput) =>
    prisma.supplyEgs.upsert({ where: { companyId }, create: { ...(data as Prisma.SupplyEgsUncheckedCreateInput), companyId }, update: data });

  const api = new FatooraApi(env);
  const log: Step[] = [];
  try {
    const csr = generateCsr(csrInput);
    log.push({ step: 'إنشاء المفتاح وطلب الشهادة (CSR)', ok: true });
    const { body: compliance } = await api.complianceCsid(csr.csrForApi, otp);
    const complianceCreds: Credentials = { binarySecurityToken: compliance.binarySecurityToken, secret: compliance.secret };
    await save({
      status: 'COMPLIANCE', env, privateKey: seal(csr.privateKeyPem), complianceToken: compliance.binarySecurityToken,
      complianceSecret: seal(compliance.secret), complianceRequestId: String(compliance.requestID),
      token: null, secret: null, icv: 0, lastHash: INITIAL_PIH,
    });
    log.push({ step: 'شهادة الامتثال (Compliance CSID)', ok: true, detail: `requestID ${compliance.requestID}` });

    // فحوصات المطابقة: فاتورة/دائن/مدين قياسية بسلسلة مستقلة عن سلسلة الفواتير الفعلية
    const creds = { privateKeyPem: csr.privateKeyPem, certificateBase64: certificateFromToken(compliance.binarySecurityToken) };
    const buyer: UblBuyer = { ...seller, name: 'Compliance Buyer', vatNumber: '399999999900003' };
    let pih = INITIAL_PIH;
    const types = [['INVOICE', 'فاتورة قياسية'], ['CREDIT_NOTE', 'إشعار دائن قياسي'], ['DEBIT_NOTE', 'إشعار مدين قياسي']] as const;
    for (const [i, [type, label]] of types.entries()) {
      const sample: UblDocument = {
        type, number: `CMP-${i + 1}`, uuid: randomUUID(), issuedAt: new Date(), icv: i + 1, previousHash: pih, seller,
        lines: [{ name: 'Compliance item', quantity: 1, net: 1000, vat: 150, taxRateBp: 1500 }],
        discountNet: 0, subtotal: 1000, vatAmount: 150, total: 1150, paymentMeansCode: '30',
        billingReference: type === 'INVOICE' ? undefined : 'CMP-1', creditReason: type === 'INVOICE' ? undefined : 'Compliance check',
        standard: { buyer, deliveryDate: new Date().toISOString().slice(0, 10) },
      };
      const signed = signDocument(sample, creds);
      const { status, body } = await api.complianceInvoice(complianceCreds, { invoiceHash: signed.invoiceHash, uuid: sample.uuid, xml: signed.xml });
      const ok = status !== 400 && (body?.reportingStatus === 'REPORTED' || body?.clearanceStatus === 'CLEARED');
      log.push({ step: `فحص المطابقة: ${label}`, ok, detail: ok ? undefined : describe(body) });
      if (!ok) throw new Error(`رُفض ${label}: ${describe(body)}`);
      pih = hashXml(buildCanonicalXml(sample));
    }

    const { body: production } = await api.productionCsid(complianceCreds, String(compliance.requestID));
    const info = certificateInfo(certificateFromToken(production.binarySecurityToken));
    log.push({ step: 'شهادة الإنتاج (Production CSID)', ok: true, detail: `صالحة حتى ${info.validTo.toISOString().slice(0, 10)}` });
    await save({
      status: 'ACTIVE', token: production.binarySecurityToken, secret: seal(production.secret),
      csidExpires: info.validTo, onboardedAt: new Date(), log: log as unknown as Prisma.InputJsonValue,
    });
    return { status: 'ACTIVE', log };
  } catch (e) {
    const msg = e instanceof FatooraError || e instanceof Error ? e.message : String(e);
    log.push({ step: 'توقف الربط', ok: false, detail: msg });
    await save({ status: 'FAILED', log: log as unknown as Prisma.InputJsonValue });
    return { status: 'FAILED', log };
  }
}

export interface SupplyDocInput {
  companyId: string;
  requestId: string;
  creditNoteId?: string;
  type: Extract<ZatcaDocType, 'INVOICE' | 'CREDIT_NOTE'>;
  number: string;
  sourceId: string;
  franchiseeId: string;
  lines: UblLine[];
  subtotal: number;
  vatAmount: number;
  total: number;
  /** رقم الفاتورة الأصلية (للإشعار) */
  billingReference?: string;
  creditReason?: string;
}

const clearedQr = (xml: string) => /<cbc:ID>QR<\/cbc:ID>\s*<cac:Attachment>\s*<cbc:EmbeddedDocumentBinaryObject[^>]*>([^<]+)</.exec(xml)?.[1] ?? null;

/**
 * يصدّر المستند القياسي ويُصدَّق من الهيئة داخل معاملة الإصدار. أي فشل (لا إنترنت، رفض، وحدة غير مفعّلة، بيانات ناقصة)
 * يرمي استثناءً فتتراجع المعاملة كلها: لا بضاعة تخرج بفاتورة غير مصدّقة، ولا يُستهلك رقم فاتورة.
 * null = التصديق غير مطبّق (غير وضع DIRECT).
 */
export async function clearSupplyDocument(tx: Prisma.TransactionClient, v: SupplyDocInput) {
  const company = await tx.company.findUniqueOrThrow({ where: { id: v.companyId }, select: { zatcaMode: true } });
  if (company.zatcaMode !== 'DIRECT') return null;

  // قفل الوحدة: سلسلة ICV/PIH تتسلسل عبر المستندات المتزامنة
  await tx.$queryRaw`SELECT id FROM "SupplyEgs" WHERE "companyId" = ${v.companyId}::uuid FOR UPDATE`;
  const egs = await tx.supplyEgs.findUnique({ where: { companyId: v.companyId } });
  if (!egs || egs.status !== 'ACTIVE' || !egs.token || !egs.secret || !egs.privateKey) {
    throw new BadRequestException('وحدة الفوترة الإلكترونية للتوريد غير مفعّلة — فعّلها من صفحة الفوترة الإلكترونية قبل إصدار فواتير الامتياز');
  }
  if (egs.csidExpires && egs.csidExpires < new Date()) throw new BadRequestException('انتهت شهادة وحدة الفوترة الإلكترونية للتوريد — أعد ربطها');

  const [seller0, buyer] = await Promise.all([supplySeller(tx, v.companyId, v.sourceId), supplyBuyer(tx, v.franchiseeId)]);
  const certificateBase64 = certificateFromToken(egs.token);
  let seller = seller0;
  const certVat = certificateVat(certificateBase64);
  if (certVat && certVat !== seller.vatNumber) {
    if (egs.env === 'SANDBOX') seller = { ...seller, vatNumber: certVat }; // بوابة المطورين: شهادة برقم ثابت
    else throw new BadRequestException(`الرقم الضريبي للمنشأة (${seller.vatNumber}) يختلف عن رقم شهادة الوحدة (${certVat}) — صحّح الرقم وأعد الربط`);
  }

  const now = new Date();
  const doc: UblDocument = {
    type: v.type, number: v.number, uuid: randomUUID(), issuedAt: now, icv: egs.icv + 1, previousHash: egs.lastHash, seller,
    lines: v.lines, discountNet: 0, subtotal: v.subtotal, vatAmount: v.vatAmount, total: v.total, paymentMeansCode: '30',
    billingReference: v.billingReference, creditReason: v.creditReason,
    standard: { buyer, deliveryDate: now.toISOString().slice(0, 10) },
  };
  const { errors } = localChecks(doc);
  if (errors.length) throw new BadRequestException(`تعذّر إصدار المستند الإلكتروني: ${errors.join(' | ')}`);

  const signed = signDocument(doc, { privateKeyPem: open(egs.privateKey), certificateBase64 });
  let res;
  try {
    res = await new FatooraApi((egs.env as ZatcaEnv) ?? 'SANDBOX').clear(
      { binarySecurityToken: egs.token, secret: open(egs.secret) },
      { invoiceHash: signed.invoiceHash, uuid: doc.uuid, xml: signed.xml },
    );
  } catch (e) {
    // انقطاع أو خطأ من الهيئة: لا يُسلَّم شيء بدون تصديق
    const detail = e instanceof FatooraError ? e.message : (e as Error).message;
    throw new HttpException(`تعذّر تصديق المستند من هيئة الزكاة الآن، لم يُنفَّذ الإصدار — أعد المحاولة عند عودة الاتصال. (${detail})`, HttpStatus.SERVICE_UNAVAILABLE);
  }
  const cleared = res.status !== 400 && res.body?.clearanceStatus === 'CLEARED';
  if (!cleared) throw new BadRequestException(`رفضت هيئة الزكاة المستند: ${describe(res.body)}`);

  const xml = res.body.clearedInvoice ? Buffer.from(res.body.clearedInvoice, 'base64').toString('utf8') : signed.xml;
  const warnings = (res.body.validationResults?.warningMessages ?? []).map((m) => `${m.code ?? ''}: ${m.message ?? ''}`.slice(0, 300));
  await tx.supplyEgs.update({ where: { companyId: v.companyId }, data: { icv: doc.icv, lastHash: signed.invoiceHash } });
  return tx.supplyZatcaDoc.create({
    data: {
      id: doc.uuid, companyId: v.companyId, requestId: v.requestId, creditNoteId: v.creditNoteId ?? null,
      type: v.type, number: v.number, icv: doc.icv, hash: signed.invoiceHash,
      status: res.status === 202 || warnings.length ? 'WARNING' : 'CLEARED',
      xml, qrCode: clearedQr(xml) ?? signed.qr, response: { httpStatus: res.status, warnings },
    },
  });
}
