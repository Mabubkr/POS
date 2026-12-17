import { createHash } from 'crypto';

/**
 * توليد فاتورة ZATCA بصيغة UBL 2.1 (فاتورة مبسّطة 388 / إشعار دائن 381).
 *
 * يُكتب الـ XML مباشرة بالشكل القانوني (Canonical, C14N): بدون مسافات زائدة،
 * والعناصر الفارغة بوسم فتح وإغلاق، فيصبح هو نفسه الشكل الذي تُحسب عليه التجزئة.
 * أجزاء التوقيع (UBLExtensions و cac:Signature و QR) تُستثنى من التجزئة حسب المواصفة،
 * وتُضاف عند تفعيل شهادة الجهاز (CSID) في المرحلة الثانية.
 */

/** قيمة PIH لأول فاتورة على كل جهاز (من مواصفات ZATCA) */
export const INITIAL_PIH =
  'NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ==';

export interface UblSeller {
  name: string;
  vatNumber: string;
  crNumber?: string | null;
  street?: string | null;
  buildingNumber?: string | null;
  district?: string | null;
  city?: string | null;
  postalCode?: string | null;
}

/** المشتري في الفاتورة الضريبية القياسية (B2B): بياناته إلزامية */
export type UblBuyer = UblSeller;

/** فاتورة/إشعار قياسي (يُصدَّق من الهيئة قبل التسليم): المشتري وتاريخ التوريد الفعلي */
export interface UblStandard {
  buyer: UblBuyer;
  deliveryDate: string; // YYYY-MM-DD
}

export interface UblLine {
  name: string;
  quantity: number;
  /** وحدة الكمية (KGM, LTR, MTR) لسطر القياس؛ غيابها = PCE كما كان (لا يتغيّر مستند قائم) */
  unitCode?: string;
  net: number; // صافي السطر قبل الضريبة (هللة)
  vat: number; // ضريبة السطر (هللة)
  taxRateBp: number; // 1500 = 15%
}

export interface UblDocument {
  type: 'INVOICE' | 'CREDIT_NOTE' | 'DEBIT_NOTE';
  number: string;
  uuid: string;
  issuedAt: Date;
  icv: number;
  previousHash: string;
  seller: UblSeller;
  lines: UblLine[];
  discountNet: number; // خصم على مستوى المستند (قبل الضريبة)
  subtotal: number; // الإجمالي قبل الضريبة بعد الخصم
  vatAmount: number;
  total: number;
  paymentMeansCode: string; // 10 نقدًا، 48 بطاقة، 30 تحويل، 1 أخرى
  billingReference?: string; // للإشعار الدائن/المدين: رقم الفاتورة الأصلية
  creditReason?: string; // سبب الإشعار (إلزامي)
  /** موجود = مستند قياسي B2B (0100000) بدل المبسّط (0200000) */
  standard?: UblStandard;
}

const NS = [
  'xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"',
  'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"',
  'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"',
  'xmlns:ext="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2"',
].join(' ');

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s: string) => esc(s).replace(/"/g, '&quot;');
const amt = (halalas: number) => (halalas / 100).toFixed(2);
const pct = (bp: number) => (bp / 100).toFixed(2);

/** عنصر XML: el('cbc:ID', 'x')  أو  el('cac:Party', [..children]) */
function el(name: string, content: string | string[] | null | undefined, attrs?: Record<string, string>): string {
  if (content == null) return '';
  const a = attrs
    ? Object.keys(attrs).sort().map((k) => ` ${k}="${escAttr(attrs[k])}"`).join('')
    : '';
  const body = Array.isArray(content) ? content.join('') : esc(content);
  return `<${name}${a}>${body}</${name}>`;
}
const money = (name: string, halalas: number) => el(name, amt(halalas), { currencyID: 'SAR' });

function taxCategory(tag: 'cac:TaxCategory' | 'cac:ClassifiedTaxCategory', rateBp: number) {
  return el(tag, [
    el('cbc:ID', rateBp > 0 ? 'S' : 'Z'),
    el('cbc:Percent', pct(rateBp)),
    el('cac:TaxScheme', [el('cbc:ID', 'VAT')]),
  ]);
}

function buyerParty(b: UblBuyer) {
  const cr = b.crNumber?.replace(/[^A-Za-z0-9]/g, '');
  return el('cac:Party', [
    cr ? el('cac:PartyIdentification', [el('cbc:ID', cr, { schemeID: 'CRN' })]) : '',
    el('cac:PostalAddress', [
      el('cbc:StreetName', b.street ?? ''),
      el('cbc:BuildingNumber', b.buildingNumber ?? ''),
      el('cbc:CitySubdivisionName', b.district ?? ''),
      el('cbc:CityName', b.city ?? ''),
      el('cbc:PostalZone', b.postalCode ?? ''),
      el('cac:Country', [el('cbc:IdentificationCode', 'SA')]),
    ]),
    el('cac:PartyTaxScheme', [el('cbc:CompanyID', b.vatNumber), el('cac:TaxScheme', [el('cbc:ID', 'VAT')])]),
    el('cac:PartyLegalEntity', [el('cbc:RegistrationName', b.name)]),
  ]);
}

const TYPE_CODE = { INVOICE: '388', CREDIT_NOTE: '381', DEBIT_NOTE: '383' } as const;

/** أجزاء التوقيع (تُستثنى من التجزئة) */
export interface SignatureParts {
  ublExtensions: string; // <ext:UBLExtensions>…</ext:UBLExtensions>
  qr: string; // Base64 TLV
}

export const CAC_SIGNATURE =
  '<cac:Signature><cbc:ID>urn:oasis:names:specification:ubl:signature:Invoice</cbc:ID>' +
  '<cbc:SignatureMethod>urn:oasis:names:specification:ubl:dsig:enveloped:xades</cbc:SignatureMethod></cac:Signature>';

/**
 * المستند بالشكل القانوني. بدون [sig]: الشكل المستخدم لحساب التجزئة.
 * مع [sig]: المستند الموقّع (UBLExtensions أول عنصر، ثم QR و cac:Signature بعد PIH).
 */
export function buildCanonicalXml(d: UblDocument, sig?: SignatureParts): string {
  const date = d.issuedAt.toISOString().slice(0, 10);
  const time = d.issuedAt.toISOString().slice(11, 19);
  const s = d.seller;
  const lineNetSum = d.lines.reduce((x, l) => x + l.net, 0);

  // تجميع الضريبة حسب النسبة (عادةً 15% فقط)
  const rates = new Map<number, { taxable: number; vat: number }>();
  for (const l of d.lines) {
    const r = rates.get(l.taxRateBp) ?? { taxable: 0, vat: 0 };
    r.taxable += l.net;
    r.vat += l.vat;
    rates.set(l.taxRateBp, r);
  }
  // الخصم يُطرح من الوعاء الأكبر، وضريبة المستند هي المرجع (لتطابق الإجماليات)
  const mainRate = [...rates.entries()].sort((a, b) => b[1].taxable - a[1].taxable)[0]?.[0] ?? 1500;
  const subtotals = [...rates.entries()].map(([rate, r]) => ({ rate, taxable: r.taxable, vat: r.vat }));
  const main = subtotals.find((x) => x.rate === mainRate);
  if (main) {
    main.taxable -= d.discountNet;
    main.vat += d.vatAmount - subtotals.reduce((x, y) => x + y.vat, 0);
  }

  const parts: string[] = [
    el('cbc:ProfileID', 'reporting:1.0'),
    el('cbc:ID', d.number),
    el('cbc:UUID', d.uuid),
    el('cbc:IssueDate', date),
    el('cbc:IssueTime', time),
    // 01 = ضريبية قياسية (B2B، تُصدَّق قبل التسليم)، 02 = مبسّطة (B2C)
    el('cbc:InvoiceTypeCode', TYPE_CODE[d.type], { name: d.standard ? '0100000' : '0200000' }),
    el('cbc:DocumentCurrencyCode', 'SAR'),
    el('cbc:TaxCurrencyCode', 'SAR'),
  ];
  if (d.type !== 'INVOICE' && d.billingReference) {
    parts.push(el('cac:BillingReference', [el('cac:InvoiceDocumentReference', [el('cbc:ID', d.billingReference)])]));
  }
  parts.push(
    el('cac:AdditionalDocumentReference', [el('cbc:ID', 'ICV'), el('cbc:UUID', String(d.icv))]),
    el('cac:AdditionalDocumentReference', [
      el('cbc:ID', 'PIH'),
      el('cac:Attachment', [el('cbc:EmbeddedDocumentBinaryObject', d.previousHash, { mimeCode: 'text/plain' })]),
    ]),
    sig
      ? el('cac:AdditionalDocumentReference', [
          el('cbc:ID', 'QR'),
          el('cac:Attachment', [el('cbc:EmbeddedDocumentBinaryObject', sig.qr, { mimeCode: 'text/plain' })]),
        ]) + CAC_SIGNATURE
      : '',
    el('cac:AccountingSupplierParty', [
      el('cac:Party', [
        // BR-KSA-08: رقم السجل أحرف وأرقام لاتينية فقط
        s.crNumber?.replace(/[^A-Za-z0-9]/g, '')
          ? el('cac:PartyIdentification', [el('cbc:ID', s.crNumber.replace(/[^A-Za-z0-9]/g, ''), { schemeID: 'CRN' })])
          : '',
        el('cac:PostalAddress', [
          el('cbc:StreetName', s.street ?? ''),
          el('cbc:BuildingNumber', s.buildingNumber ?? ''),
          el('cbc:CitySubdivisionName', s.district ?? ''),
          el('cbc:CityName', s.city ?? ''),
          el('cbc:PostalZone', s.postalCode ?? ''),
          el('cac:Country', [el('cbc:IdentificationCode', 'SA')]),
        ]),
        el('cac:PartyTaxScheme', [el('cbc:CompanyID', s.vatNumber), el('cac:TaxScheme', [el('cbc:ID', 'VAT')])]),
        el('cac:PartyLegalEntity', [el('cbc:RegistrationName', s.name)]),
      ]),
    ]),
    // مبسّطة: بيانات المشتري اختيارية؛ قياسية: إلزامية (الرقم الضريبي والعنوان الوطني)
    el('cac:AccountingCustomerParty', [d.standard ? buyerParty(d.standard.buyer) : el('cac:Party', [])]),
    d.standard ? el('cac:Delivery', [el('cbc:ActualDeliveryDate', d.standard.deliveryDate)]) : '',
    el('cac:PaymentMeans', [
      el('cbc:PaymentMeansCode', d.paymentMeansCode),
      d.type !== 'INVOICE' ? el('cbc:InstructionNote', d.creditReason || 'إلغاء الطلب') : '',
    ]),
  );
  if (d.discountNet > 0) {
    parts.push(
      el('cac:AllowanceCharge', [
        el('cbc:ChargeIndicator', 'false'),
        el('cbc:AllowanceChargeReason', 'discount'),
        money('cbc:Amount', d.discountNet),
        taxCategory('cac:TaxCategory', mainRate),
      ]),
    );
  }
  parts.push(
    el('cac:TaxTotal', [money('cbc:TaxAmount', d.vatAmount)]),
    el('cac:TaxTotal', [
      money('cbc:TaxAmount', d.vatAmount),
      ...subtotals.map((t) =>
        el('cac:TaxSubtotal', [
          money('cbc:TaxableAmount', t.taxable),
          money('cbc:TaxAmount', t.vat),
          taxCategory('cac:TaxCategory', t.rate),
        ]),
      ),
    ]),
    el('cac:LegalMonetaryTotal', [
      money('cbc:LineExtensionAmount', lineNetSum),
      money('cbc:TaxExclusiveAmount', d.subtotal),
      money('cbc:TaxInclusiveAmount', d.total),
      money('cbc:AllowanceTotalAmount', d.discountNet),
      money('cbc:PrepaidAmount', 0),
      money('cbc:PayableAmount', d.total),
    ]),
    ...d.lines.map((l, i) =>
      el('cac:InvoiceLine', [
        el('cbc:ID', String(i + 1)),
        el('cbc:InvoicedQuantity', l.quantity.toFixed(6), { unitCode: l.unitCode ?? 'PCE' }),
        money('cbc:LineExtensionAmount', l.net),
        el('cac:TaxTotal', [money('cbc:TaxAmount', l.vat), money('cbc:RoundingAmount', l.net + l.vat)]),
        el('cac:Item', [el('cbc:Name', l.name), taxCategory('cac:ClassifiedTaxCategory', l.taxRateBp)]),
        // سعر الوحدة قبل الضريبة بدقة أعلى حتى يطابق (الكمية × السعر) صافي السطر
        el('cac:Price', [el('cbc:PriceAmount', (l.net / 100 / l.quantity).toFixed(6), { currencyID: 'SAR' })]),
      ]),
    ),
  );
  return `<Invoice ${NS}>${sig ? sig.ublExtensions : ''}${parts.join('')}</Invoice>`;
}

/** تجزئة المستند: Base64(SHA-256) للشكل القانوني */
export function hashXml(canonical: string): string {
  return createHash('sha256').update(canonical, 'utf8').digest('base64');
}

/** رمز QR (الوسوم 1–5). الوسوم 6–9 تُضاف بعد تفعيل شهادة الجهاز */
export function buildQr(d: Pick<UblDocument, 'seller' | 'issuedAt' | 'total' | 'vatAmount'>, invoiceHash?: string): string {
  const fields: [number, string][] = [
    [1, d.seller.name],
    [2, d.seller.vatNumber],
    [3, d.issuedAt.toISOString().slice(0, 19) + 'Z'],
    [4, amt(d.total)],
    [5, amt(d.vatAmount)],
  ];
  if (invoiceHash) fields.push([6, invoiceHash]);
  const chunks: Buffer[] = [];
  for (const [tag, value] of fields) {
    const v = Buffer.from(value, 'utf8');
    chunks.push(Buffer.from([tag, v.length]), v);
  }
  return Buffer.concat(chunks).toString('base64');
}

/** الملف النهائي كما يُحفظ ويُرسل */
export const finalXml = (canonical: string) => `<?xml version="1.0" encoding="UTF-8"?>\n${canonical}`;

/** فحوصات محلية قبل الإرسال (تطابق قواعد ZATCA الأساسية) */
export function localChecks(d: UblDocument): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const s = d.seller;
  if (!/^3\d{13}3$/.test(s.vatNumber)) errors.push('الرقم الضريبي للمنشأة غير صحيح (15 رقمًا يبدأ وينتهي بـ 3)');
  if (!s.name) errors.push('اسم المنشأة مفقود');
  if (!s.crNumber?.replace(/[^A-Za-z0-9]/g, '')) warnings.push('رقم السجل التجاري مفقود (BR-KSA-08)');
  if (!s.street) warnings.push('اسم الشارع مفقود في عنوان الفرع');
  if (!s.buildingNumber || !/^\d{4}$/.test(s.buildingNumber)) warnings.push('رقم المبنى يجب أن يكون 4 أرقام');
  if (!s.postalCode || !/^\d{5}$/.test(s.postalCode)) warnings.push('الرمز البريدي يجب أن يكون 5 أرقام');
  if (!s.district) warnings.push('الحي مفقود في عنوان الفرع');
  if (!s.city) warnings.push('المدينة مفقودة في عنوان الفرع');
  if (!d.lines.length) errors.push('لا توجد أسطر');
  const lineSum = d.lines.reduce((x, l) => x + l.net, 0);
  if (lineSum - d.discountNet !== d.subtotal) errors.push('مجموع الأسطر − الخصم ≠ الإجمالي قبل الضريبة');
  if (d.subtotal + d.vatAmount !== d.total) errors.push('الإجمالي قبل الضريبة + الضريبة ≠ الإجمالي');
  const expectedVat = Math.round((d.subtotal * 15) / 100);
  if (Math.abs(expectedVat - d.vatAmount) > 1) {
    warnings.push(`الضريبة ${amt(d.vatAmount)} تختلف عن 15% من الوعاء (${amt(expectedVat)})`);
  }
  if (d.type !== 'INVOICE' && !d.billingReference) errors.push('الإشعار بدون مرجع الفاتورة الأصلية');
  if (d.standard) {
    // المستند القياسي يُرفض عند الهيئة بدون هذه البيانات: نمنع الإرسال مبكرًا برسالة واضحة
    const b = d.standard.buyer;
    if (!/^3\d{13}3$/.test(b.vatNumber ?? '')) errors.push(`الرقم الضريبي للمشتري «${b.name}» غير صحيح أو مفقود`);
    if (!b.street) errors.push(`الشارع مفقود في العنوان الوطني للمشتري «${b.name}»`);
    if (!/^\d{4}$/.test(b.buildingNumber ?? '')) errors.push(`رقم المبنى (4 أرقام) مفقود في عنوان المشتري «${b.name}»`);
    if (!/^\d{5}$/.test(b.postalCode ?? '')) errors.push(`الرمز البريدي (5 أرقام) مفقود في عنوان المشتري «${b.name}»`);
    if (!b.district) errors.push(`الحي مفقود في عنوان المشتري «${b.name}»`);
    if (!b.city) errors.push(`المدينة مفقودة في عنوان المشتري «${b.name}»`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.standard.deliveryDate)) errors.push('تاريخ التوريد الفعلي مفقود');
    // البائع كذلك: عنوانه الوطني إلزامي في القياسية (كان تحذيرًا في المبسّطة)
    if (!s.street || !/^\d{4}$/.test(s.buildingNumber ?? '') || !/^\d{5}$/.test(s.postalCode ?? '') || !s.district || !s.city) {
      errors.push('العنوان الوطني للبائع (مستودع التوريد) ناقص — أكمله من بيانات المستودع');
    }
  }
  return { errors, warnings };
}
