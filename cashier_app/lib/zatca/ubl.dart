// فاتورة ZATCA بصيغة UBL 2.1 (مبسّطة 388 / إشعار دائن 381) — نقل حرفي لـ backend/src/zatca/ubl.ts.
// أي اختلاف بايت واحد عن الخادم يغيّر التجزئة؛ لذلك يوجد اختبار مطابقة مع مخرجات الخادم
// (test/zatca_golden_test.dart).
import 'dart:convert';

import 'package:crypto/crypto.dart';

/// قيمة PIH لأول فاتورة على كل جهاز (من مواصفات ZATCA)
const initialPih = 'NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ==';

class UblSeller {
  final String name;
  final String vatNumber;
  final String? crNumber, street, buildingNumber, district, city, postalCode;
  const UblSeller({
    required this.name,
    required this.vatNumber,
    this.crNumber,
    this.street,
    this.buildingNumber,
    this.district,
    this.city,
    this.postalCode,
  });
}

class UblLine {
  final String name;
  final num quantity;
  /// وحدة الكمية (KGM, LTR, MTR) لسطر القياس؛ null = PCE كما كان (لا يتغيّر مستند قائم)
  final String? unitCode;
  final int net; // صافي السطر قبل الضريبة (هللة)
  final int vat; // ضريبة السطر (هللة)
  final int taxRateBp; // 1500 = 15%
  const UblLine({required this.name, required this.quantity, this.unitCode, required this.net, required this.vat, required this.taxRateBp});
}

/// INVOICE | CREDIT_NOTE | DEBIT_NOTE
class UblDocument {
  final String type;
  final String number;
  final String uuid;
  final DateTime issuedAt;
  final int icv;
  final String previousHash;
  final UblSeller seller;
  final List<UblLine> lines;
  final int discountNet;
  final int subtotal;
  final int vatAmount;
  final int total;
  final String paymentMeansCode; // 10 نقدًا، 48 بطاقة، 30 تحويل، 1 أخرى
  final String? billingReference;
  final String? creditReason;
  const UblDocument({
    required this.type,
    required this.number,
    required this.uuid,
    required this.issuedAt,
    required this.icv,
    required this.previousHash,
    required this.seller,
    required this.lines,
    required this.discountNet,
    required this.subtotal,
    required this.vatAmount,
    required this.total,
    required this.paymentMeansCode,
    this.billingReference,
    this.creditReason,
  });
}

const _ns = 'xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" '
    'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" '
    'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2" '
    'xmlns:ext="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2"';

String xmlEsc(String s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
String _escAttr(String s) => xmlEsc(s).replaceAll('"', '&quot;');
String amt(int halalas) => (halalas / 100).toStringAsFixed(2);
String _pct(int bp) => (bp / 100).toStringAsFixed(2);

/// تاريخ ISO بتوقيت UTC بدقة الثانية: 2026-11-17T09:30:00
String isoSeconds(DateTime d) {
  final u = d.toUtc();
  String p(int n, [int w = 2]) => n.toString().padLeft(w, '0');
  return '${p(u.year, 4)}-${p(u.month)}-${p(u.day)}T${p(u.hour)}:${p(u.minute)}:${p(u.second)}';
}

/// عنصر XML: نص (يُهرَّب) أو قائمة عناصر فرعية جاهزة
String el(String name, Object? content, [Map<String, String>? attrs]) {
  if (content == null) return '';
  final keys = (attrs?.keys.toList() ?? <String>[])..sort();
  final a = keys.map((k) => ' $k="${_escAttr(attrs![k]!)}"').join();
  final body = content is List ? content.join() : xmlEsc(content as String);
  return '<$name$a>$body</$name>';
}

String _money(String name, int halalas) => el(name, amt(halalas), {'currencyID': 'SAR'});

String _taxCategory(String tag, int rateBp) => el(tag, [
      el('cbc:ID', rateBp > 0 ? 'S' : 'Z'),
      el('cbc:Percent', _pct(rateBp)),
      el('cac:TaxScheme', [el('cbc:ID', 'VAT')]),
    ]);

const _typeCode = {'INVOICE': '388', 'CREDIT_NOTE': '381', 'DEBIT_NOTE': '383'};

const cacSignature = '<cac:Signature><cbc:ID>urn:oasis:names:specification:ubl:signature:Invoice</cbc:ID>'
    '<cbc:SignatureMethod>urn:oasis:names:specification:ubl:dsig:enveloped:xades</cbc:SignatureMethod></cac:Signature>';

class SignatureParts {
  final String ublExtensions;
  final String qr;
  const SignatureParts(this.ublExtensions, this.qr);
}

/// المستند بالشكل القانوني. بدون [sig]: الشكل الذي تُحسب عليه التجزئة.
String buildCanonicalXml(UblDocument d, [SignatureParts? sig]) {
  final iso = isoSeconds(d.issuedAt);
  final date = iso.substring(0, 10);
  final time = iso.substring(11, 19);
  final s = d.seller;
  final lineNetSum = d.lines.fold<int>(0, (x, l) => x + l.net);

  // تجميع الضريبة حسب النسبة (بترتيب أول ظهور كما في Map في JavaScript)
  final rates = <int, List<int>>{}; // rate → [taxable, vat]
  for (final l in d.lines) {
    final r = rates.putIfAbsent(l.taxRateBp, () => [0, 0]);
    r[0] += l.net;
    r[1] += l.vat;
  }
  final sorted = rates.entries.toList()..sort((a, b) => b.value[0].compareTo(a.value[0]));
  final mainRate = sorted.isEmpty ? 1500 : sorted.first.key;
  final subtotals = [for (final e in rates.entries) _Sub(e.key, e.value[0], e.value[1])];
  final mainIdx = subtotals.indexWhere((x) => x.rate == mainRate);
  if (mainIdx >= 0) {
    final vatSum = subtotals.fold<int>(0, (x, y) => x + y.vat);
    subtotals[mainIdx].taxable -= d.discountNet;
    subtotals[mainIdx].vat += d.vatAmount - vatSum;
  }

  final cr = (s.crNumber ?? '').replaceAll(RegExp(r'[^A-Za-z0-9]'), '');
  final parts = <String>[
    el('cbc:ProfileID', 'reporting:1.0'),
    el('cbc:ID', d.number),
    el('cbc:UUID', d.uuid),
    el('cbc:IssueDate', date),
    el('cbc:IssueTime', time),
    el('cbc:InvoiceTypeCode', _typeCode[d.type]!, {'name': '0200000'}),
    el('cbc:DocumentCurrencyCode', 'SAR'),
    el('cbc:TaxCurrencyCode', 'SAR'),
  ];
  if (d.type != 'INVOICE' && d.billingReference != null) {
    parts.add(el('cac:BillingReference', [
      el('cac:InvoiceDocumentReference', [el('cbc:ID', d.billingReference)])
    ]));
  }
  parts.addAll([
    el('cac:AdditionalDocumentReference', [el('cbc:ID', 'ICV'), el('cbc:UUID', '${d.icv}')]),
    el('cac:AdditionalDocumentReference', [
      el('cbc:ID', 'PIH'),
      el('cac:Attachment', [
        el('cbc:EmbeddedDocumentBinaryObject', d.previousHash, {'mimeCode': 'text/plain'})
      ]),
    ]),
    sig != null
        ? el('cac:AdditionalDocumentReference', [
              el('cbc:ID', 'QR'),
              el('cac:Attachment', [
                el('cbc:EmbeddedDocumentBinaryObject', sig.qr, {'mimeCode': 'text/plain'})
              ]),
            ]) +
            cacSignature
        : '',
    el('cac:AccountingSupplierParty', [
      el('cac:Party', [
        cr.isNotEmpty ? el('cac:PartyIdentification', [el('cbc:ID', cr, {'schemeID': 'CRN'})]) : '',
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
    el('cac:AccountingCustomerParty', [el('cac:Party', <String>[])]),
    el('cac:PaymentMeans', [
      el('cbc:PaymentMeansCode', d.paymentMeansCode),
      d.type != 'INVOICE' ? el('cbc:InstructionNote', (d.creditReason ?? '').isEmpty ? 'إلغاء الطلب' : d.creditReason) : '',
    ]),
  ]);
  if (d.discountNet > 0) {
    parts.add(el('cac:AllowanceCharge', [
      el('cbc:ChargeIndicator', 'false'),
      el('cbc:AllowanceChargeReason', 'discount'),
      _money('cbc:Amount', d.discountNet),
      _taxCategory('cac:TaxCategory', mainRate),
    ]));
  }
  parts.addAll([
    el('cac:TaxTotal', [_money('cbc:TaxAmount', d.vatAmount)]),
    el('cac:TaxTotal', [
      _money('cbc:TaxAmount', d.vatAmount),
      for (final t in subtotals)
        el('cac:TaxSubtotal', [
          _money('cbc:TaxableAmount', t.taxable),
          _money('cbc:TaxAmount', t.vat),
          _taxCategory('cac:TaxCategory', t.rate),
        ]),
    ]),
    el('cac:LegalMonetaryTotal', [
      _money('cbc:LineExtensionAmount', lineNetSum),
      _money('cbc:TaxExclusiveAmount', d.subtotal),
      _money('cbc:TaxInclusiveAmount', d.total),
      _money('cbc:AllowanceTotalAmount', d.discountNet),
      _money('cbc:PrepaidAmount', 0),
      _money('cbc:PayableAmount', d.total),
    ]),
    for (var i = 0; i < d.lines.length; i++)
      el('cac:InvoiceLine', [
        el('cbc:ID', '${i + 1}'),
        el('cbc:InvoicedQuantity', d.lines[i].quantity.toDouble().toStringAsFixed(6), {'unitCode': d.lines[i].unitCode ?? 'PCE'}),
        _money('cbc:LineExtensionAmount', d.lines[i].net),
        el('cac:TaxTotal', [
          _money('cbc:TaxAmount', d.lines[i].vat),
          _money('cbc:RoundingAmount', d.lines[i].net + d.lines[i].vat),
        ]),
        el('cac:Item', [el('cbc:Name', d.lines[i].name), _taxCategory('cac:ClassifiedTaxCategory', d.lines[i].taxRateBp)]),
        el('cac:Price', [
          el('cbc:PriceAmount', (d.lines[i].net / 100 / d.lines[i].quantity).toStringAsFixed(6), {'currencyID': 'SAR'})
        ]),
      ]),
  ]);
  return '<Invoice $_ns>${sig?.ublExtensions ?? ''}${parts.join()}</Invoice>';
}

class _Sub {
  final int rate;
  int taxable;
  int vat;
  _Sub(this.rate, this.taxable, this.vat);
}

/// تجزئة المستند: Base64(SHA-256) للشكل القانوني
String hashXml(String canonical) => base64Encode(sha256.convert(utf8.encode(canonical)).bytes);

String finalXml(String canonical) => '<?xml version="1.0" encoding="UTF-8"?>\n$canonical';
