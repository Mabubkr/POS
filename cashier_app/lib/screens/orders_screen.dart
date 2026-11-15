import 'package:flutter/material.dart';

import 'package:uuid/uuid.dart';

import '../core/money.dart';
import '../core/permissions.dart';
import '../models/cash.dart';
import '../models/menu.dart';
import '../models/cart.dart';
import '../printing/kitchen.dart';
import '../printing/receipt.dart';
import '../sync/sync_service.dart';
import '../core/i18n.dart';

Map<String, String> get _typeLabels => {'DRIVE_THRU': tr('درايف ثرو'), 'DINE_IN': tr('محلي'), 'TAKEAWAY': tr('سفري'), 'DELIVERY': tr('توصيل')};
Map<String, String> get _methodLabels => {'CASH': tr('نقدًا'), 'CARD': tr('بطاقة'), 'ONLINE': tr('أونلاين'), 'OTHER': tr('أخرى')};
const _uuid = Uuid();

/// طلبات هذا الجهاز (اليوم أو آخر 7 أيام): مراجعة، مرتجع جزئي، إلغاء بموافقة المشرف، وتقرير الوردية (X).
class OrdersScreen extends StatefulWidget {
  const OrdersScreen({super.key, required this.sync, required this.user, required this.shift});
  final SyncService sync;
  final StaffUser user;
  final Map<String, dynamic> shift;

  @override
  State<OrdersScreen> createState() => _OrdersScreenState();
}

class _OrdersScreenState extends State<OrdersScreen> {
  List<Map<String, dynamic>> _orders = [];
  bool _loading = true;
  int _days = 1; // 1 = اليوم، 7 = آخر 7 أيام

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final now = DateTime.now();
    // بداية يوم العمل (4:00 ص افتراضيًا): بعد منتصف الليل وقبلها يبقى اليوم السابق
    final cutoff = widget.sync.menu?.store.dayCutoffMinutes ?? 240;
    var dayStart = DateTime(now.year, now.month, now.day).add(Duration(minutes: cutoff));
    if (now.isBefore(dayStart)) dayStart = dayStart.subtract(const Duration(days: 1));
    final startOfDay = dayStart.subtract(Duration(days: _days - 1)).toUtc().toIso8601String();
    final orders = await widget.sync.db.ordersSince(startOfDay);
    if (!mounted) return;
    setState(() {
      _orders = orders;
      _loading = false;
    });
  }

  // ───── إلغاء طلب ─────

  Future<void> _void(Map<String, dynamic> order) async {
    final reason = await showDialog<String>(context: context, builder: (_) => const _VoidReasonDialog());
    if (reason == null || !mounted) return;
    final approver = await authorize(
      context,
      sync: widget.sync,
      current: widget.user,
      permission: Perm.voidOrder,
      action: tr('إلغاء الطلب رقم {0} ({1})', [order['orderNumber'], formatSar(order['total'])]),
    );
    if (approver == null) return;

    final updated = Map<String, dynamic>.from(order)
      ..remove('_synced')
      ..remove('_syncError')
      ..['status'] = 'VOIDED'
      ..['voidedById'] = approver.id
      ..['voidReason'] = reason
      ..['voidedAt'] = DateTime.now().toUtc().toIso8601String();
    await widget.sync.db.saveOrder(updated);
    widget.sync.pushNow();
    await _load();
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(tr('أُلغي الطلب رقم {0} بموافقة {1}', [order['orderNumber'], approver.name]))),
    );
  }

  // ───── مرتجع جزئي أو كامل ─────

  /// المرتجعات السابقة لهذا الطلب (من نفس الجهاز)
  List<Map<String, dynamic>> _refundsOf(Map<String, dynamic> o) =>
      _orders.where((x) => x['refundOfId'] == o['id'] && x['status'] == 'REFUNDED').toList();

  Future<void> _refund(Map<String, dynamic> order) async {
    // الطلب قد يكون أقدم من نطاق القائمة الحالي: نقرأ مرتجعاته من قاعدة الجهاز مباشرة
    final previous = await widget.sync.db.refundsOf(order['id'], order['createdAt']);
    if (!mounted) return;
    final draft = await showDialog<_RefundDraft>(
      context: context,
      builder: (_) {
        final menu = widget.sync.menu;
        final tenders = (menu?.tenders ?? Tender.fallback).where((t) => t.kind != 'ONLINE').toList();
        return _RefundDialog(
          order: order,
          previous: previous,
          tenders: tenders.isEmpty ? [Tender.fallback.first] : tenders,
          tenderOf: (p) => menu?.tenderOf(p) ?? Tender.fallback.first,
        );
      },
    );
    if (draft == null || !mounted) return;
    final approver = await authorize(
      context,
      sync: widget.sync,
      current: widget.user,
      permission: Perm.refund,
      action: tr('مرتجع من الطلب رقم {0} ({1})', [order['orderNumber'], formatSar(draft.total)]),
    );
    if (approver == null || !mounted) return;

    final now = DateTime.now().toUtc().toIso8601String();
    final refund = <String, dynamic>{
      'id': _uuid.v4(),
      'shiftId': widget.shift['id'],
      'userId': widget.user.id,
      'orderNumber': await widget.sync.db.nextOrderNumber(),
      ...await widget.sync.nextInvoice(),
      'type': order['type'],
      if (order['deliveryProviderId'] != null) 'deliveryProviderId': order['deliveryProviderId'],
      'status': 'REFUNDED',
      'refundOfId': order['id'],
      'refundOfNumber': order['orderNumber'],
      if (order['invoiceNumber'] != null) 'refundOfInvoice': order['invoiceNumber'],
      'restock': draft.restock,
      'subtotal': draft.subtotal,
      'discount': draft.discount,
      'vatAmount': draft.vat,
      'total': draft.total,
      'createdAt': now,
      'paidAt': now,
      'voidedById': approver.id,
      'voidReason': draft.reason,
      'voidedAt': now,
      'items': draft.items,
      'payments': [draft.tender.payment(_uuid.v4(), draft.total, now)],
    };
    await widget.sync.db.saveOrder(refund);
    widget.sync.pushNow();
    await _load();
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(tr('مرتجع {0} من الطلب رقم {1} بموافقة {2}', [formatSar(draft.total), order['orderNumber'], approver.name])),
    ));
    final staff = {for (final u in widget.sync.menu?.users ?? const <StaffUser>[]) u.id: u.name};
    final printer = await PrinterSettings.load(widget.sync.db);
    if (!mounted) return;
    await showDialog<void>(
      context: context,
      builder: (_) => ReceiptDialog(
        order: refund,
        store: widget.sync.menu!.store,
        cashierName: staff[widget.user.id] ?? widget.user.name,
        logo: widget.sync.logo,
        printer: printer,
        openDrawer: draft.tender.isCash,
      ),
    );
  }

  // ───── تقرير الوردية X ─────

  Future<void> _shiftReport() async {
    final approver = await authorize(
      context,
      sync: widget.sync,
      current: widget.user,
      permission: Perm.shiftReport,
      action: tr('عرض تقرير الوردية'),
    );
    if (approver == null || !mounted) return;

    final shiftOrders = _orders.where((o) => o['shiftId'] == widget.shift['id']).toList();
    final paid = shiftOrders.where((o) => o['status'] == 'PAID').toList();
    final voided = shiftOrders.where((o) => o['status'] == 'VOIDED').toList();
    final refunds = shiftOrders.where((o) => o['status'] == 'REFUNDED').toList();
    int sum(Iterable<Map<String, dynamic>> list, String key) =>
        list.fold(0, (s, o) => s + (o[key] as int));
    // حسب طريقة الدفع بكودها (مدى، فيزا…)، والنقد للدرج بتصنيفه
    final byMethod = <String, int>{};
    var cash = 0;
    for (final o in [...paid, ...refunds]) {
      final sign = o['status'] == 'REFUNDED' ? -1 : 1;
      for (final p in o['payments'] as List) {
        final name = tr((p['name'] ?? _methodLabels[p['method']] ?? p['method']) as String);
        byMethod[name] = (byMethod[name] ?? 0) + sign * (p['amount'] as int);
        if (p['method'] == 'CASH') cash += sign * (p['amount'] as int);
      }
    }
    final opening = widget.shift['openingCash'] as int;
    final moves = await widget.sync.db.cashMovementsOf(widget.shift['id'] as String);
    final movesNet = moves.fold<int>(0, (s, m) => s + (m['type'] == 'OUT' ? -1 : 1) * (m['amount'] as int));
    if (!mounted) return;

    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(tr('تقرير الوردية (X)')),
        content: SizedBox(
          width: 360,
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            _row(tr('عدد الطلبات المدفوعة'), '${paid.length}'),
            _row(tr('إجمالي المبيعات'), formatSar(sum(paid, 'total'))),
            if (refunds.isNotEmpty) _row(tr('المرتجعات ({0})', [refunds.length]), formatSar(-sum(refunds, 'total'))),
            if (refunds.isNotEmpty) _row(tr('صافي المبيعات'), formatSar(sum(paid, 'total') - sum(refunds, 'total')), bold: true),
            _row(tr('الصافي قبل الضريبة'), formatSar(sum(paid, 'subtotal') - sum(refunds, 'subtotal'))),
            _row(tr('ضريبة القيمة المضافة'), formatSar(sum(paid, 'vatAmount') - sum(refunds, 'vatAmount'))),
            _row(tr('الخصومات (صافي)'), formatSar(sum(paid, 'discount'))),
            const Divider(),
            for (final e in byMethod.entries) _row(e.key, formatSar(e.value)),
            const Divider(),
            _row(tr('طلبات ملغاة'), '${voided.length} — ${formatSar(sum(voided, 'total'))}'),
            const Divider(),
            _row(tr('النقد الافتتاحي'), formatSar(opening)),
            for (final m in moves)
              _row('${tr(cashReasons[m['reason']] ?? m['reason'])}${m['reference'] != null ? ' #${m['reference']}' : ''}',
                  formatSar((m['type'] == 'OUT' ? -1 : 1) * (m['amount'] as int))),
            _row(tr('النقد المتوقع في الدرج'), formatSar(opening + cash + movesNet), bold: true),
          ]),
        ),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: Text(tr('إغلاق')))],
      ),
    );
  }

  /// المدة بين وقتين «دقائق:ثوانٍ»
  String _span(dynamic a, dynamic b) {
    if (a == null || b == null) return '—';
    final s = DateTime.parse(b).difference(DateTime.parse(a)).inSeconds;
    return '${s ~/ 60}:${(s % 60).toString().padLeft(2, '0')}';
  }

  Widget _row(String label, String value, {bool bold = false}) {
    final style = bold ? const TextStyle(fontWeight: FontWeight.bold) : null;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(children: [Text(label, style: style), const Spacer(), Text(value, style: style)]),
    );
  }

  // ───── تفاصيل الطلب ─────

  void _details(Map<String, dynamic> o) {
    final staff = {for (final u in widget.sync.menu?.users ?? const <StaffUser>[]) u.id: u.name};
    final refunds = _refundsOf(o);
    final isRefund = o['status'] == 'REFUNDED';
    final refundedTotal = refunds.fold<int>(0, (s, r) => s + (r['total'] as int));
    showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(isRefund
            ? tr('مرتجع رقم {0} — من الطلب {1}', [o['orderNumber'], o['refundOfNumber'] ?? ''])
            : tr('طلب رقم {0} — {1}', [o['orderNumber'], _typeLabels[o['type']] ?? ''])),
        content: SizedBox(
          width: 420,
          child: SingleChildScrollView(
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              for (final i in o['items'] as List)
                _row('${i['quantity']} × ${i['nameSnapshot']}',
                    formatSar((i['unitPrice'] as int) * (i['quantity'] as int))),
              const Divider(),
              if ((o['discount'] as int) > 0)
                _row(tr('الخصم (صافي){0}', [o['discountById'] != null ? ' — ${staff[o['discountById']] ?? ''}' : '']),
                    formatSar(-(o['discount'] as int))),
              _row(tr('الصافي'), formatSar(o['subtotal'])),
              _row(tr('الضريبة'), formatSar(o['vatAmount'])),
              _row(tr('الإجمالي'), formatSar(o['total']), bold: true),
              for (final p in o['payments'] as List) ...[
                _row(tr('الدفع: {0}{1}', [tr((p['name'] ?? _methodLabels[p['method']] ?? p['method']) as String), p['reference'] != null ? ' #${p['reference']}' : '']), formatSar(p['amount'])),
                if (p['tendered'] != null)
                  _row(tr('  المستلم / الباقي'), '${formatSar(p['tendered'])} / ${formatSar((p['tendered'] as int) - (p['amount'] as int))}'),
              ],
              _row(tr('الكاشير'), staff[o['userId']] ?? '—'),
              if (o['carPlate'] != null || o['carColor'] != null)
                _row(tr('السيارة'), [o['carColor'], o['carPlate']].whereType<String>().join(' ')),
              if (o['customerPhone'] != null) _row(tr('جوال العميل'), '${o['customerPhone']}'),
              if (o['startedAt'] != null) ...[
                _row(tr('أخذ الطلب'), _span(o['startedAt'], o['paidAt'])),
                if (o['deliveredAt'] != null) _row(tr('التسليم بعد الدفع'), _span(o['paidAt'], o['deliveredAt'])),
                if (o['deliveredAt'] != null) _row(tr('وقت الخدمة الإجمالي'), _span(o['startedAt'], o['deliveredAt']), bold: true),
              ],
              if (o['status'] == 'VOIDED' || isRefund) ...[
                const Divider(),
                _row(isRefund ? tr('المرتجع بموافقة') : tr('ملغى بموافقة'), staff[o['voidedById']] ?? '—'),
                _row(tr('السبب'), '${o['voidReason'] ?? ''}'),
                if (isRefund) _row(tr('إعادة للمخزون'), o['restock'] == true ? tr('نعم') : tr('لا')),
              ],
              if (refunds.isNotEmpty) ...[
                const Divider(),
                for (final r in refunds)
                  _row(tr('مرتجع رقم {0} ({1})', [r['orderNumber'], (r['items'] as List).map((i) => '${i['quantity']}×${i['nameSnapshot']}').join('، ')]),
                      formatSar(-(r['total'] as int))),
                _row(tr('الصافي بعد المرتجعات'), formatSar((o['total'] as int) - refundedTotal), bold: true),
              ],
              if (o['_syncError'] != null) ...[
                const Divider(),
                Text(tr('رفضه الخادم: {0}', [o['_syncError']]),
                    style: TextStyle(color: Theme.of(context).colorScheme.error)),
              ],
            ]),
          ),
        ),
        actions: [
          TextButton.icon(
            icon: const Icon(Icons.print),
            label: Text(tr('إعادة طباعة')),
            onPressed: () async {
              Navigator.pop(ctx);
              final printer = (await PrinterSettings.load(widget.sync.db))..autoPrint = false;
              if (!mounted) return;
              final tables = {for (final t in widget.sync.menu?.tables ?? const <DiningTable>[]) t.id: t.name};
              await showDialog<void>(
                context: context,
                builder: (_) => ReceiptDialog(
                  order: o,
                  store: widget.sync.menu!.store,
                  cashierName: staff[o['userId']] ?? '',
                  tableName: tables[o['tableId']],
                  logo: widget.sync.logo,
                  printer: printer,
                ),
              );
            },
          ),
          if (o['status'] != 'REFUNDED' && widget.sync.menu != null)
            TextButton.icon(
              icon: const Icon(Icons.soup_kitchen_outlined),
              label: Text(tr('تذكرة المطبخ')),
              onPressed: () async {
                Navigator.pop(ctx);
                final printer = await PrinterSettings.load(widget.sync.db);
                if (!mounted) return;
                if (!printer.kitchenOn) {
                  ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(tr('لم تُعدّ طابعات المطبخ — من زر الطابعة في شاشة البيع'))));
                  return;
                }
                final menu = widget.sync.menu!;
                final tables = {for (final t in menu.tables) t.id: t.name};
                final r = await printKitchenTickets(
                  context,
                  printers: printer.kitchen,
                  items: kitchenItemsFromOrder(o, menu),
                  widthDots: printer.widthDots,
                  header: KitchenHeader(
                    type: OrderType.values.firstWhere((t) => t.name == o['type'], orElse: () => OrderType.TAKEAWAY),
                    orderNumber: o['orderNumber'] as int?,
                    table: tables[o['tableId']],
                    carPlate: o['carPlate'] as String?,
                    cashier: staff[o['userId']],
                    label: 'إعادة طباعة REPRINT',
                  ),
                );
                if (!mounted) return;
                ScaffoldMessenger.of(context).showSnackBar(SnackBar(
                  content: Text(r.failed.isEmpty
                      ? tr('أُرسلت تذكرة المطبخ ({0})', [r.printed.length])
                      : tr('تعذّرت طباعة تذكرة المطبخ: {0}', [r.failed.join('، ')])),
                ));
              },
            ),
          if (o['type'] == 'DRIVE_THRU' && o['status'] == 'PAID' && o['deliveredAt'] == null)
            FilledButton.tonalIcon(
              icon: const Icon(Icons.check_circle),
              label: Text(tr('تم التسليم')),
              onPressed: () async {
                Navigator.pop(ctx);
                await widget.sync.db.markDelivered(o);
                widget.sync.pushNow();
                await _load();
              },
            ),
          if (o['status'] == 'PAID' && refundedTotal < (o['total'] as int))
            TextButton.icon(
              icon: const Icon(Icons.assignment_return),
              label: Text(tr('مرتجع')),
              onPressed: () {
                Navigator.pop(ctx);
                _refund(o);
              },
            ),
          // الإلغاء الكامل فقط لطلب لم يُرجع منه شيء (وإلا يُستخدم المرتجع للباقي)
          if (o['status'] == 'PAID' && refunds.isEmpty)
            TextButton.icon(
              icon: const Icon(Icons.block),
              style: TextButton.styleFrom(foregroundColor: Theme.of(context).colorScheme.error),
              label: Text(tr('إلغاء الطلب')),
              onPressed: () {
                Navigator.pop(ctx);
                _void(o);
              },
            ),
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text(tr('إغلاق'))),
        ],
      ),
    );
  }

  // ───── الواجهة ─────

  @override
  Widget build(BuildContext context) {
    final paid = _orders.where((o) => o['status'] == 'PAID');
    final refunded = _orders.where((o) => o['status'] == 'REFUNDED');
    final todayTotal = paid.fold<int>(0, (s, o) => s + (o['total'] as int)) - refunded.fold<int>(0, (s, o) => s + (o['total'] as int));
    return Scaffold(
      appBar: AppBar(
        title: Text(tr('{0} — {1} طلب · {2}', [_days == 1 ? 'طلبات اليوم' : 'آخر 7 أيام', paid.length, formatSar(todayTotal)])),
        actions: [
          SegmentedButton<int>(
            segments: [ButtonSegment(value: 1, label: Text(tr('اليوم'))), ButtonSegment(value: 7, label: Text(tr('7 أيام')))],
            selected: {_days},
            showSelectedIcon: false,
            onSelectionChanged: (v) {
              setState(() => _days = v.first);
              _load();
            },
          ),
          const SizedBox(width: 8),
          TextButton.icon(
            icon: const Icon(Icons.summarize),
            label: Text(tr('تقرير الوردية')),
            onPressed: _shiftReport,
          ),
          IconButton(icon: const Icon(Icons.refresh), onPressed: _load),
        ],
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _orders.isEmpty
              ? Center(child: Text(tr('لا توجد طلبات اليوم')))
              : ListView.separated(
                  itemCount: _orders.length,
                  separatorBuilder: (_, __) => const Divider(height: 1),
                  itemBuilder: (_, i) {
                    final o = _orders[i];
                    final voided = o['status'] == 'VOIDED';
                    final isRefund = o['status'] == 'REFUNDED';
                    final time = DateTime.parse(o['createdAt']).toLocal();
                    final day = _days == 1 ? '' : '${time.day}/${time.month} ';
                    final hhmm = '$day${time.hour.toString().padLeft(2, '0')}:${time.minute.toString().padLeft(2, '0')}';
                    return ListTile(
                      leading: CircleAvatar(
                        backgroundColor: isRefund ? Theme.of(context).colorScheme.errorContainer : null,
                        child: Text('${o['orderNumber']}'),
                      ),
                      title: Text(
                        isRefund
                            ? tr('مرتجع من الطلب {0} · {1} صنف', [o['refundOfNumber'] ?? '', (o['items'] as List).length])
                            : tr('{0} · {1} صنف', [_typeLabels[o['type']] ?? '', (o['items'] as List).length]),
                        style: voided ? const TextStyle(decoration: TextDecoration.lineThrough) : null,
                      ),
                      subtitle: Text(voided ? tr('{0} · ملغى', [hhmm]) : hhmm),
                      trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                        Text(formatSar(isRefund ? -(o['total'] as int) : o['total'] as int),
                            style: TextStyle(
                              fontWeight: FontWeight.w600,
                              color: voided || isRefund ? Theme.of(context).colorScheme.error : null,
                            )),
                        const SizedBox(width: 12),
                        _syncIcon(o['_synced'] as int),
                      ]),
                      onTap: () => _details(o),
                    );
                  },
                ),
    );
  }

  Widget _syncIcon(int synced) => switch (synced) {
        1 => Tooltip(message: tr('تمت المزامنة'), child: Icon(Icons.cloud_done, color: Colors.green, size: 20)),
        -1 => Tooltip(message: tr('رفضه الخادم'), child: Icon(Icons.error, color: Colors.red, size: 20)),
        _ => Tooltip(message: tr('بانتظار المزامنة'), child: Icon(Icons.cloud_upload, color: Colors.orange, size: 20)),
      };
}

class _VoidReasonDialog extends StatefulWidget {
  const _VoidReasonDialog();

  @override
  State<_VoidReasonDialog> createState() => _VoidReasonDialogState();
}

class _VoidReasonDialogState extends State<_VoidReasonDialog> {
  static const _reasons = ['خطأ في الإدخال', 'طلب العميل', 'تأخر الطلب', 'مشكلة في الجودة'];
  String? _reason;
  final _other = TextEditingController();

  @override
  Widget build(BuildContext context) {
    final value = _reason ?? _other.text.trim();
    return AlertDialog(
      title: Text(tr('سبب الإلغاء')),
      content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        Wrap(spacing: 8, runSpacing: 8, children: [
          for (final r in _reasons)
            ChoiceChip(
              label: Text(tr(r)),
              selected: _reason == r,
              onSelected: (_) => setState(() => _reason = r),
            ),
        ]),
        const SizedBox(height: 12),
        TextField(
          controller: _other,
          decoration: InputDecoration(labelText: tr('سبب آخر')),
          onChanged: (_) => setState(() => _reason = null),
        ),
      ]),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('رجوع'))),
        FilledButton(
          onPressed: value.isEmpty ? null : () => Navigator.pop(context, value),
          child: Text(tr('متابعة')),
        ),
      ],
    );
  }
}

/// نتيجة نافذة المرتجع: المبالغ محسوبة بنفس نسبة خصم الطلب الأصلي
class _RefundDraft {
  _RefundDraft({
    required this.items,
    required this.subtotal,
    required this.discount,
    required this.vat,
    required this.total,
    required this.tender,
    required this.reason,
    required this.restock,
  });
  final List<Map<String, dynamic>> items;
  final int subtotal, discount, vat, total;
  final Tender tender;
  final String reason;
  final bool restock;
}

class _RefundDialog extends StatefulWidget {
  const _RefundDialog({required this.order, required this.previous, required this.tenders, required this.tenderOf});
  final Map<String, dynamic> order;
  final List<Map<String, dynamic>> previous;
  /// طرق رد المبلغ (طرق الدفع المفعّلة عدا الأونلاين)
  final List<Tender> tenders;
  final Tender Function(Map) tenderOf;

  @override
  State<_RefundDialog> createState() => _RefundDialogState();
}

class _RefundDialogState extends State<_RefundDialog> {
  static const _reasons = ['طلب العميل', 'مشكلة في الجودة', 'صنف خاطئ', 'تأخر الطلب'];
  late final List<Map<String, dynamic>> _lines = (widget.order['items'] as List).cast<Map<String, dynamic>>();
  late final List<int> _max;
  late final List<int> _qty;
  late Tender _tender;
  String? _reason;
  final _other = TextEditingController();
  bool _restock = false;

  static String _key(Map i) => '${i['productId']}|${i['unitPrice']}|${i['modifiers']}';

  @override
  void initState() {
    super.initState();
    // الكمية المتبقية لكل سطر = المباع − ما أُرجع سابقًا من نفس الصنف بنفس الإضافات والسعر
    final returned = <String, int>{};
    for (final r in widget.previous) {
      for (final i in r['items'] as List) {
        returned[_key(i)] = (returned[_key(i)] ?? 0) + (i['quantity'] as int);
      }
    }
    _max = [
      for (final l in _lines)
        () {
          final k = _key(l);
          final take = (returned[k] ?? 0).clamp(0, l['quantity'] as int);
          returned[k] = (returned[k] ?? 0) - take;
          return (l['quantity'] as int) - take;
        }()
    ];
    _qty = List.filled(_lines.length, 0);
    final pays = widget.order['payments'] as List;
    // افتراضيًا: الطريقة التي دُفع بها الجزء الأكبر من الطلب
    final main = pays.isEmpty ? null : widget.tenderOf(pays.reduce((a, b) => (a['amount'] as int) >= (b['amount'] as int) ? a : b) as Map);
    _tender = main != null && widget.tenders.contains(main) ? main : widget.tenders.first;
  }

  int get _previousTotal => widget.previous.fold<int>(0, (s, r) => s + (r['total'] as int));

  /// يحسب المبالغ: الإجمالي الأصلي يُوزّع على الأسطر بنسبة سعرها (فيشمل الخصم تلقائيًا)
  _RefundDraft? _draft() {
    final selected = [for (var i = 0; i < _lines.length; i++) if (_qty[i] > 0) i];
    if (selected.isEmpty) return null;
    final o = widget.order;
    final fullGross = _lines.fold<int>(0, (s, l) => s + (l['unitPrice'] as int) * (l['quantity'] as int));
    final remaining = (o['total'] as int) - _previousTotal;
    final allRemaining = [for (var i = 0; i < _lines.length; i++) _qty[i] == _max[i]].every((x) => x);
    var gross = 0, vatGross = 0;
    final items = <Map<String, dynamic>>[];
    var netSum = 0;
    for (final i in selected) {
      final l = _lines[i];
      final g = (l['unitPrice'] as int) * _qty[i];
      final net = netFromGross(g, l['taxRateBp'] as int);
      gross += g;
      vatGross += g - net;
      netSum += net;
      items.add({
        'id': _uuid.v4(),
        'productId': l['productId'],
        'nameSnapshot': l['nameSnapshot'],
        'quantity': _qty[i],
        'unitPrice': l['unitPrice'],
        'taxRateBp': l['taxRateBp'],
        'lineTotal': net,
        'modifiers': l['modifiers'] ?? const [],
      });
    }
    final ratio = fullGross == 0 ? 1.0 : (o['total'] as int) / fullGross;
    var total = allRemaining ? remaining : (gross * ratio).round();
    if (total > remaining) total = remaining;
    if (total < 0) total = 0;
    final vat = gross == 0 ? 0 : (vatGross * total / gross).round();
    final subtotal = total - vat;
    return _RefundDraft(
      items: items,
      subtotal: subtotal,
      discount: netSum > subtotal ? netSum - subtotal : 0,
      vat: vat,
      total: total,
      tender: _tender,
      reason: _reason ?? _other.text.trim(),
      restock: _restock,
    );
  }

  @override
  Widget build(BuildContext context) {
    final d = _draft();
    final reason = _reason ?? _other.text.trim();
    final theme = Theme.of(context);
    return AlertDialog(
      title: Text(tr('مرتجع من الطلب رقم {0}', [widget.order['orderNumber']])),
      content: SizedBox(
        width: 460,
        child: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(tr('اختر الكمية المُرجعة من كل صنف'), style: theme.textTheme.labelLarge),
            const SizedBox(height: 4),
            for (var i = 0; i < _lines.length; i++)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 2),
                child: Row(children: [
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text('${_lines[i]['nameSnapshot']}'),
                      Text(
                        _max[i] == 0
                            ? tr('أُرجع بالكامل سابقًا')
                            : tr('المباع {0} · المتاح للإرجاع {1} · {2}', [_lines[i]['quantity'], _max[i], formatSar(_lines[i]['unitPrice'] as int)]),
                        style: theme.textTheme.bodySmall,
                      ),
                    ]),
                  ),
                  IconButton(
                    icon: const Icon(Icons.remove_circle_outline),
                    onPressed: _qty[i] > 0 ? () => setState(() => _qty[i]--) : null,
                  ),
                  SizedBox(width: 28, child: Text('${_qty[i]}', textAlign: TextAlign.center, style: theme.textTheme.titleMedium)),
                  IconButton(
                    icon: const Icon(Icons.add_circle_outline),
                    onPressed: _qty[i] < _max[i] ? () => setState(() => _qty[i]++) : null,
                  ),
                ]),
              ),
            Align(
              alignment: AlignmentDirectional.centerEnd,
              child: TextButton(
                onPressed: () => setState(() {
                  for (var i = 0; i < _lines.length; i++) {
                    _qty[i] = _max[i];
                  }
                }),
                child: Text(tr('إرجاع كل المتبقي')),
              ),
            ),
            const Divider(),
            Text(tr('السبب'), style: theme.textTheme.labelLarge),
            const SizedBox(height: 6),
            Wrap(spacing: 8, runSpacing: 8, children: [
              for (final r in _reasons)
                ChoiceChip(label: Text(tr(r)), selected: _reason == r, onSelected: (_) => setState(() => _reason = r)),
            ]),
            TextField(
              controller: _other,
              decoration: InputDecoration(labelText: tr('سبب آخر')),
              onChanged: (_) => setState(() => _reason = null),
            ),
            const SizedBox(height: 12),
            Text(tr('طريقة رد المبلغ'), style: theme.textTheme.labelLarge),
            const SizedBox(height: 6),
            Wrap(spacing: 8, children: [
              for (final t in widget.tenders)
                ChoiceChip(label: Text(t.label), selected: _tender == t, onSelected: (_) => setState(() => _tender = t)),
            ]),
            CheckboxListTile(
              contentPadding: EdgeInsets.zero,
              value: _restock,
              onChanged: (v) => setState(() => _restock = v ?? false),
              title: Text(tr('إرجاع للمخزون')),
              subtitle: Text(tr('فقط لمنتج لم يُفتح ولم يُحضَّر (مثل الماء والمعلّبات). المشروبات والأطباق المحضّرة تبقى هدرًا.')),
            ),
            if (d != null) ...[
              const Divider(),
              Row(children: [
                Expanded(child: Text(tr('مبلغ المرتجع (شامل الضريبة)'), style: theme.textTheme.titleMedium)),
                Text(formatSar(d.total), style: theme.textTheme.titleLarge?.copyWith(color: theme.colorScheme.error)),
              ]),
              if (d.discount > 0)
                Text(tr('محسوب بعد خصم الطلب الأصلي'), style: theme.textTheme.bodySmall),
            ],
          ]),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('رجوع'))),
        FilledButton.icon(
          icon: const Icon(Icons.assignment_return),
          onPressed: d == null || d.total <= 0 || reason.isEmpty ? null : () => Navigator.pop(context, _draft()),
          label: Text(tr('تنفيذ المرتجع')),
        ),
      ],
    );
  }
}
