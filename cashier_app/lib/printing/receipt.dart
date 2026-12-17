import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:qr_flutter/qr_flutter.dart';

import '../core/money.dart';
import '../data/local_db.dart';
import '../models/menu.dart';
import '../core/i18n.dart';
import 'escpos.dart';
import 'zatca_qr.dart';
import '../zatca/device_signer.dart';

const _typeLabels = {'DRIVE_THRU': 'درايف ثرو Drive-thru', 'DINE_IN': 'محلي Dine-in', 'TAKEAWAY': 'سفري Takeaway', 'DELIVERY': 'توصيل Delivery'};
const _methodLabels = {'CASH': 'نقدًا', 'CARD': 'بطاقة', 'ONLINE': 'أونلاين', 'OTHER': 'أخرى'};

/// إعدادات الطابعة المحفوظة على الجهاز
class PrinterSettings {
  PrinterSettings({this.host, this.port = 9100, this.widthDots = 576, this.autoPrint = true});
  String? host;
  int port;
  int widthDots; // 576 = 80 مم، 384 = 58 مم
  bool autoPrint;

  bool get configured => host != null && host!.isNotEmpty;

  static Future<PrinterSettings> load(LocalDb db) async => PrinterSettings(
        host: await db.get('printer_host'),
        port: int.tryParse(await db.get('printer_port') ?? '') ?? 9100,
        widthDots: int.tryParse(await db.get('printer_width') ?? '') ?? 576,
        autoPrint: (await db.get('printer_auto')) != '0',
      );

  Future<void> save(LocalDb db) async {
    await db.set('printer_host', host ?? '');
    await db.set('printer_port', '$port');
    await db.set('printer_width', '$widthDots');
    await db.set('printer_auto', autoPrint ? '1' : '0');
  }
}

/// «0.365 كجم kg» على الإيصال (ثنائي اللغة كباقي الإيصال)
String _measure(Map i) {
  final m = i['measureMilli'] as int;
  final u = switch (i['measureUnit']) { 'L' => 'لتر L', 'M' => 'م m', _ => 'كجم kg' };
  return '${m ~/ 1000}.${(m % 1000).toString().padLeft(3, '0')} $u';
}

/// المبالغ في الإيصال بالعربية دائمًا
String _sar(int v) => formatSar(v, arabic: true);

/// الفاتورة الضريبية المبسّطة كما تُطبع (أسود على أبيض، عرض ثابت)
/// ثنائية اللغة دائمًا (العربية أولًا كما تشترط الهيئة، والإنجليزية بجانبها) أيًا كانت لغة الواجهة.
class ReceiptView extends StatelessWidget {
  const ReceiptView({super.key, required this.order, required this.store, required this.cashierName, this.tableName, this.logo});
  final Map<String, dynamic> order;
  final StoreInfo store;
  final String cashierName;
  final String? tableName;
  final Uint8List? logo;

  static const width = 384.0;

  @override
  Widget build(BuildContext context) {
    final created = DateTime.parse(order['createdAt']).toLocal();
    final date = '${created.year}-${_2(created.month)}-${_2(created.day)}  ${_2(created.hour)}:${_2(created.minute)}';
    final country = store.country;
    final zatca = country.zatca;
    final tax = country.salesTax ? 'ضريبة المبيعات ${country.ratePercent}%\nSales tax ${country.ratePercent}%' : 'ضريبة القيمة المضافة ${country.ratePercent}%\nVAT ${country.ratePercent}%';
    // المرحلة الثانية: QR الموقّع على الجهاز (الوسوم 1–9)، وإلا رمز المرحلة الأولى (1–5). رمز الهيئة للسعودية فقط
    final qr = !zatca ? null : signedQrFor(order) ?? zatcaQr(
      sellerName: store.companyName,
      vatNumber: store.vatNumber ?? '',
      timestamp: DateTime.parse(order['createdAt']),
      totalWithVat: order['total'],
      vatTotal: order['vatAmount'],
    );
    const base = TextStyle(color: Colors.black, fontSize: 15, height: 1.35);
    const bold = TextStyle(color: Colors.black, fontSize: 15, fontWeight: FontWeight.bold, height: 1.35);
    final discount = order['discount'] as int;
    final refund = order['status'] == 'REFUNDED';

    Widget row(String a, String b, {TextStyle style = base}) => Row(children: [
          Expanded(child: Text(a, style: style)),
          Text(b, style: style),
        ]);
    Widget dashed() => const Padding(
          padding: EdgeInsets.symmetric(vertical: 4),
          child: Text('- - - - - - - - - - - - - - - - - - - - - - - - - -',
              maxLines: 1, overflow: TextOverflow.clip, style: base),
        );

    return Directionality(textDirection: TextDirection.rtl, child: Container(
      width: width,
      color: Colors.white,
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 12),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        if (logo != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 6),
            // تدرّج رمادي حتى تُطبع الألوان بشكل مقروء على الطابعة الحرارية
            child: ColorFiltered(
              colorFilter: const ColorFilter.matrix(<double>[
                0.299, 0.587, 0.114, 0, 0,
                0.299, 0.587, 0.114, 0, 0,
                0.299, 0.587, 0.114, 0, 0,
                0, 0, 0, 1, 0,
              ]),
              child: Image.memory(logo!, height: 80, fit: BoxFit.contain),
            ),
          ),
        Text(store.brandName, textAlign: TextAlign.center,
            style: const TextStyle(color: Colors.black, fontSize: 22, fontWeight: FontWeight.bold)),
        if (store.brandNameEn?.isNotEmpty == true) Text(store.brandNameEn!, textAlign: TextAlign.center, style: bold),
        // فرع امتياز: البائع القانوني تحت العلامة التجارية
        if (store.companyName != store.brandName) Text(store.companyName, textAlign: TextAlign.center, style: base),
        if (store.companyName != store.brandName && store.companyNameEn?.isNotEmpty == true)
          Text(store.companyNameEn!, textAlign: TextAlign.center, style: base),
        Text(store.branchNameEn?.isNotEmpty == true ? '${store.branchName} - ${store.branchNameEn}' : store.branchName, textAlign: TextAlign.center, style: base),
        if (store.branchAddress != null) Text(store.branchAddress!, textAlign: TextAlign.center, style: base),
        if (store.vatNumber != null) Text('الرقم الضريبي VAT No: ${store.vatNumber}', textAlign: TextAlign.center, style: base),
        if (store.crNumber != null) Text('س.ت CR: ${store.crNumber}', textAlign: TextAlign.center, style: base),
        const SizedBox(height: 6),
        Text(refund ? 'إشعار دائن (مرتجع)' : zatca ? 'فاتورة ضريبية مبسّطة' : 'فاتورة ضريبية', textAlign: TextAlign.center, style: bold),
        Text(refund ? 'Credit Note (Refund)' : zatca ? 'Simplified Tax Invoice' : 'Tax Invoice', textAlign: TextAlign.center, style: base),
        if (order['invoiceNumber'] != null)
          Text('${refund ? 'رقم الإشعار Note No' : 'رقم الفاتورة Invoice No'}: ${order['invoiceNumber']}', textAlign: TextAlign.center, style: bold),
        if (refund && order['refundOfInvoice'] != null)
          Text('مرجع الفاتورة Ref: ${order['refundOfInvoice']}', textAlign: TextAlign.center, style: base)
        else if (refund && order['refundOfNumber'] != null)
          Text('مرجع الطلب Ref order: ${order['refundOfNumber']}', textAlign: TextAlign.center, style: base),
        dashed(),
        Text('طلب Order ${order['orderNumber']}', textAlign: TextAlign.center,
            style: const TextStyle(color: Colors.black, fontSize: 28, fontWeight: FontWeight.bold)),
        row('النوع Type', '${_typeLabels[order['type']] ?? ''}${tableName != null ? ' — طاولة Table $tableName' : ''}'),
        if (order['carPlate'] != null || order['carColor'] != null)
          row('السيارة Car', [order['carColor'], order['carPlate']].whereType<String>().join(' ')),
        row('التاريخ Date', date),
        row('الكاشير Cashier', cashierName),
        if (refund && order['voidReason'] != null) row('السبب Reason', '${order['voidReason']}'),
        dashed(),
        for (final i in order['items'] as List) ...[
          Text(i['nameSnapshot'], style: bold),
          // سطر الوزن (التجزئة): الوزن × سعر الكيلو، والمبلغ سعر الجزء كما حُسب وأُرسل للهيئة
          if (i['measureMilli'] is int)
            row('  ${_measure(i)} × ${_sar(i['measureUnitPrice'])}', _sar(i['unitPrice']))
          else
            row('  ${i['quantity']} × ${_sar(i['unitPrice'])}',
                _sar((i['unitPrice'] as int) * (i['quantity'] as int))),
        ],
        dashed(),
        // العروض المطبّقة تلقائيًا (المبلغ شامل الضريبة كأسعار الأصناف أعلاه)
        for (final p in (order['promotions'] as List? ?? const []))
          row('عرض Offer: ${p['name']}', _sar(-(p['amount'] as int))),
        if (discount > 0) row('الخصم Discount (صافي Net)', _sar(-discount)),
        row('الإجمالي قبل الضريبة\nTotal excl. VAT', _sar(order['subtotal'])),
        row(tax, _sar(order['vatAmount'])),
        row('الإجمالي شامل الضريبة\nTotal incl. VAT', _sar(order['total']),
            style: const TextStyle(color: Colors.black, fontSize: 20, fontWeight: FontWeight.bold)),
        for (final p in order['payments'] as List) ...[
          if (p['tendered'] != null) ...[
            row('${p['name'] ?? _methodLabels[p['method']] ?? p['method']}: المستلم Paid', _sar(p['tendered'])),
            row('الباقي Change', _sar((p['tendered'] as int) - (p['amount'] as int))),
          ] else
            row('${refund ? 'المُعاد Refund' : 'الدفع Paid'}: ${p['name'] ?? _methodLabels[p['method']] ?? p['method']}${p['reference'] != null ? ' #${p['reference']}' : ''}',
                _sar(p['amount'])),
        ],
        if (qr != null) ...[
        const SizedBox(height: 10),
        Center(
          child: QrImageView(
            data: qr,
            size: 170,
            backgroundColor: Colors.white,
            eyeStyle: const QrEyeStyle(eyeShape: QrEyeShape.square, color: Colors.black),
            dataModuleStyle: const QrDataModuleStyle(dataModuleShape: QrDataModuleShape.square, color: Colors.black),
          ),
        ),
        ],
        const SizedBox(height: 6),
        Text(refund ? 'تم رد المبلغ أعلاه للعميل' : 'شكرًا لزيارتكم', textAlign: TextAlign.center, style: bold),
        Text(refund ? 'Amount above refunded to customer' : 'Thank you for your visit', textAlign: TextAlign.center, style: base),
      ]),
    ));
  }

  static String _2(int n) => n.toString().padLeft(2, '0');
}

/// نافذة معاينة الفاتورة: تطبع تلقائيًا إن كانت الطابعة مُعدّة، وتُغلق بعد نجاح الطباعة.
class ReceiptDialog extends StatefulWidget {
  const ReceiptDialog({
    super.key,
    required this.order,
    required this.store,
    required this.cashierName,
    required this.printer,
    this.tableName,
    this.logo,
    this.openDrawer = false,
  });
  final Map<String, dynamic> order;
  final StoreInfo store;
  final String cashierName;
  final String? tableName;
  final PrinterSettings printer;
  final Uint8List? logo;
  final bool openDrawer;

  @override
  State<ReceiptDialog> createState() => _ReceiptDialogState();
}

class _ReceiptDialogState extends State<ReceiptDialog> {
  final _key = GlobalKey();
  String? _status;
  bool _printing = false;

  @override
  void initState() {
    super.initState();
    if (widget.printer.configured && widget.printer.autoPrint) {
      // ننتظر رسم الفاتورة (وصورة QR) قبل التقاطها
      WidgetsBinding.instance.addPostFrameCallback((_) {
        Future.delayed(const Duration(milliseconds: 150), () => _print(closeAfter: true));
      });
    }
  }

  Future<void> _print({bool closeAfter = false}) async {
    if (!widget.printer.configured) {
      setState(() => _status = tr('لم تُعدّ الطابعة — من زر الإعدادات في شاشة البيع'));
      return;
    }
    setState(() {
      _printing = true;
      _status = tr('جارٍ الطباعة…');
    });
    try {
      final boundary = _key.currentContext!.findRenderObject() as RenderRepaintBoundary;
      await EscPosPrinter(widget.printer.host!, port: widget.printer.port).printBoundary(
        boundary,
        widthDots: widget.printer.widthDots,
        openDrawer: widget.openDrawer,
      );
      if (!mounted) return;
      if (closeAfter) {
        Navigator.pop(context);
        return;
      }
      setState(() => _status = tr('تمت الطباعة'));
    } catch (e) {
      if (mounted) setState(() => _status = tr('فشلت الطباعة: {0}', [e]));
    } finally {
      if (mounted) setState(() => _printing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      contentPadding: const EdgeInsets.all(12),
      content: SizedBox(
        width: ReceiptView.width,
        // رسالة الحالة خارج منطقة التمرير حتى لا تختفي تحت الإيصال الطويل
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Flexible(
            child: SingleChildScrollView(
              child: RepaintBoundary(
                key: _key,
                child: ReceiptView(
                  order: widget.order,
                  store: widget.store,
                  cashierName: widget.cashierName,
                  tableName: widget.tableName,
                  logo: widget.logo,
                ),
              ),
            ),
          ),
          if (_status != null)
            Padding(padding: const EdgeInsets.only(top: 8), child: Text(_status!)),
        ]),
      ),
      actions: [
        TextButton.icon(
          icon: const Icon(Icons.print),
          label: Text(tr('طباعة')),
          onPressed: _printing ? null : () => _print(),
        ),
        FilledButton(onPressed: () => Navigator.pop(context), child: Text(tr('طلب جديد'))),
      ],
    );
  }
}
