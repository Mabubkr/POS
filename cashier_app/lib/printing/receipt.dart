import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:qr_flutter/qr_flutter.dart';

import '../core/money.dart';
import '../data/local_db.dart';
import '../models/menu.dart';
import 'escpos.dart';
import 'zatca_qr.dart';

const _typeLabels = {'DRIVE_THRU': 'درايف ثرو', 'DINE_IN': 'محلي', 'TAKEAWAY': 'سفري', 'DELIVERY': 'توصيل'};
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

/// الفاتورة الضريبية المبسّطة كما تُطبع (أسود على أبيض، عرض ثابت)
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
    final qr = zatcaQr(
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

    return Container(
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
        // فرع امتياز: البائع القانوني تحت العلامة التجارية
        if (store.companyName != store.brandName) Text(store.companyName, textAlign: TextAlign.center, style: base),
        Text(store.branchName, textAlign: TextAlign.center, style: base),
        if (store.branchAddress != null) Text(store.branchAddress!, textAlign: TextAlign.center, style: base),
        if (store.vatNumber != null) Text('الرقم الضريبي: ${store.vatNumber}', textAlign: TextAlign.center, style: base),
        if (store.crNumber != null) Text('س.ت: ${store.crNumber}', textAlign: TextAlign.center, style: base),
        const SizedBox(height: 6),
        Text(refund ? 'إشعار دائن (مرتجع)' : 'فاتورة ضريبية مبسّطة', textAlign: TextAlign.center, style: bold),
        if (order['invoiceNumber'] != null)
          Text('${refund ? 'رقم الإشعار' : 'رقم الفاتورة'}: ${order['invoiceNumber']}', textAlign: TextAlign.center, style: bold),
        if (refund && order['refundOfInvoice'] != null)
          Text('مرجع: الفاتورة ${order['refundOfInvoice']}', textAlign: TextAlign.center, style: base)
        else if (refund && order['refundOfNumber'] != null)
          Text('مرجع: الطلب رقم ${order['refundOfNumber']}', textAlign: TextAlign.center, style: base),
        dashed(),
        Text('طلب رقم ${order['orderNumber']}', textAlign: TextAlign.center,
            style: const TextStyle(color: Colors.black, fontSize: 28, fontWeight: FontWeight.bold)),
        row('النوع', '${_typeLabels[order['type']] ?? ''}${tableName != null ? ' — طاولة $tableName' : ''}'),
        if (order['carPlate'] != null || order['carColor'] != null)
          row('السيارة', [order['carColor'], order['carPlate']].whereType<String>().join(' ')),
        row('التاريخ', date),
        row('الكاشير', cashierName),
        if (refund && order['voidReason'] != null) row('السبب', '${order['voidReason']}'),
        dashed(),
        for (final i in order['items'] as List) ...[
          Text(i['nameSnapshot'], style: bold),
          row('  ${i['quantity']} × ${formatSar(i['unitPrice'])}',
              formatSar((i['unitPrice'] as int) * (i['quantity'] as int))),
        ],
        dashed(),
        if (discount > 0) row('الخصم (قبل الضريبة)', formatSar(-discount)),
        row('الإجمالي قبل الضريبة', formatSar(order['subtotal'])),
        row('ضريبة القيمة المضافة 15%', formatSar(order['vatAmount'])),
        row('الإجمالي شامل الضريبة', formatSar(order['total']),
            style: const TextStyle(color: Colors.black, fontSize: 20, fontWeight: FontWeight.bold)),
        for (final p in order['payments'] as List) ...[
          if (p['tendered'] != null) ...[
            row('${p['name'] ?? _methodLabels[p['method']] ?? p['method']}: المستلم', formatSar(p['tendered'])),
            row('الباقي', formatSar((p['tendered'] as int) - (p['amount'] as int))),
          ] else
            row('${refund ? 'المُعاد' : 'الدفع'}: ${p['name'] ?? _methodLabels[p['method']] ?? p['method']}${p['reference'] != null ? ' #${p['reference']}' : ''}',
                formatSar(p['amount'])),
        ],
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
        const SizedBox(height: 6),
        Text(refund ? 'تم رد المبلغ أعلاه للعميل' : 'شكرًا لزيارتكم', textAlign: TextAlign.center, style: bold),
      ]),
    );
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
      setState(() => _status = 'لم تُعدّ الطابعة — من زر الإعدادات في شاشة البيع');
      return;
    }
    setState(() {
      _printing = true;
      _status = 'جارٍ الطباعة…';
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
      setState(() => _status = 'تمت الطباعة');
    } catch (e) {
      if (mounted) setState(() => _status = 'فشلت الطباعة: $e');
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
        child: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            RepaintBoundary(
              key: _key,
              child: ReceiptView(
                order: widget.order,
                store: widget.store,
                cashierName: widget.cashierName,
                tableName: widget.tableName,
                logo: widget.logo,
              ),
            ),
            if (_status != null)
              Padding(padding: const EdgeInsets.only(top: 8), child: Text(_status!)),
          ]),
        ),
      ),
      actions: [
        TextButton.icon(
          icon: const Icon(Icons.print),
          label: const Text('طباعة'),
          onPressed: _printing ? null : () => _print(),
        ),
        FilledButton(onPressed: () => Navigator.pop(context), child: const Text('طلب جديد')),
      ],
    );
  }
}
