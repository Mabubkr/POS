import 'package:flutter/material.dart';

import '../core/money.dart';
import '../core/permissions.dart';
import '../models/menu.dart';
import '../printing/receipt.dart';
import '../sync/sync_service.dart';

const _typeLabels = {'DINE_IN': 'محلي', 'TAKEAWAY': 'سفري', 'DELIVERY': 'توصيل'};
const _methodLabels = {'CASH': 'نقدًا', 'CARD': 'بطاقة', 'ONLINE': 'أونلاين', 'OTHER': 'أخرى'};

/// طلبات اليوم على هذا الجهاز: مراجعة، إلغاء بموافقة المشرف، وتقرير الوردية (X).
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

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final now = DateTime.now();
    final startOfDay = DateTime(now.year, now.month, now.day).toUtc().toIso8601String();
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
      action: 'إلغاء الطلب رقم ${order['orderNumber']} (${formatSar(order['total'])})',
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
      SnackBar(content: Text('أُلغي الطلب رقم ${order['orderNumber']} بموافقة ${approver.name}')),
    );
  }

  // ───── تقرير الوردية X ─────

  Future<void> _shiftReport() async {
    final approver = await authorize(
      context,
      sync: widget.sync,
      current: widget.user,
      permission: Perm.shiftReport,
      action: 'عرض تقرير الوردية',
    );
    if (approver == null || !mounted) return;

    final shiftOrders = _orders.where((o) => o['shiftId'] == widget.shift['id']).toList();
    final paid = shiftOrders.where((o) => o['status'] == 'PAID').toList();
    final voided = shiftOrders.where((o) => o['status'] == 'VOIDED').toList();
    int sum(Iterable<Map<String, dynamic>> list, String key) =>
        list.fold(0, (s, o) => s + (o[key] as int));
    final byMethod = <String, int>{};
    for (final o in paid) {
      for (final p in o['payments'] as List) {
        byMethod[p['method']] = (byMethod[p['method']] ?? 0) + (p['amount'] as int);
      }
    }
    final cash = byMethod['CASH'] ?? 0;
    final opening = widget.shift['openingCash'] as int;

    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('تقرير الوردية (X)'),
        content: SizedBox(
          width: 360,
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            _row('عدد الطلبات المدفوعة', '${paid.length}'),
            _row('إجمالي المبيعات', formatSar(sum(paid, 'total'))),
            _row('الصافي قبل الضريبة', formatSar(sum(paid, 'subtotal'))),
            _row('ضريبة القيمة المضافة', formatSar(sum(paid, 'vatAmount'))),
            _row('الخصومات (صافي)', formatSar(sum(paid, 'discount'))),
            const Divider(),
            for (final e in byMethod.entries) _row(_methodLabels[e.key] ?? e.key, formatSar(e.value)),
            const Divider(),
            _row('طلبات ملغاة', '${voided.length} — ${formatSar(sum(voided, 'total'))}'),
            const Divider(),
            _row('النقد الافتتاحي', formatSar(opening)),
            _row('النقد المتوقع في الدرج', formatSar(opening + cash), bold: true),
          ]),
        ),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('إغلاق'))],
      ),
    );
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
    showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('طلب رقم ${o['orderNumber']} — ${_typeLabels[o['type']] ?? ''}'),
        content: SizedBox(
          width: 420,
          child: SingleChildScrollView(
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              for (final i in o['items'] as List)
                _row('${i['quantity']} × ${i['nameSnapshot']}',
                    formatSar((i['unitPrice'] as int) * (i['quantity'] as int))),
              const Divider(),
              if ((o['discount'] as int) > 0)
                _row('الخصم (صافي)${o['discountById'] != null ? ' — ${staff[o['discountById']] ?? ''}' : ''}',
                    formatSar(-(o['discount'] as int))),
              _row('الصافي', formatSar(o['subtotal'])),
              _row('الضريبة', formatSar(o['vatAmount'])),
              _row('الإجمالي', formatSar(o['total']), bold: true),
              for (final p in o['payments'] as List)
                _row('الدفع: ${_methodLabels[p['method']] ?? p['method']}', formatSar(p['amount'])),
              _row('الكاشير', staff[o['userId']] ?? '—'),
              if (o['status'] == 'VOIDED') ...[
                const Divider(),
                _row('ملغى بموافقة', staff[o['voidedById']] ?? '—'),
                _row('السبب', '${o['voidReason'] ?? ''}'),
              ],
              if (o['_syncError'] != null) ...[
                const Divider(),
                Text('رفضه الخادم: ${o['_syncError']}',
                    style: TextStyle(color: Theme.of(context).colorScheme.error)),
              ],
            ]),
          ),
        ),
        actions: [
          TextButton.icon(
            icon: const Icon(Icons.print),
            label: const Text('إعادة طباعة'),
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
          if (o['status'] == 'PAID')
            TextButton.icon(
              icon: const Icon(Icons.block),
              style: TextButton.styleFrom(foregroundColor: Theme.of(context).colorScheme.error),
              label: const Text('إلغاء الطلب'),
              onPressed: () {
                Navigator.pop(ctx);
                _void(o);
              },
            ),
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('إغلاق')),
        ],
      ),
    );
  }

  // ───── الواجهة ─────

  @override
  Widget build(BuildContext context) {
    final paid = _orders.where((o) => o['status'] == 'PAID');
    final todayTotal = paid.fold<int>(0, (s, o) => s + (o['total'] as int));
    return Scaffold(
      appBar: AppBar(
        title: Text('طلبات اليوم — ${paid.length} طلب · ${formatSar(todayTotal)}'),
        actions: [
          TextButton.icon(
            icon: const Icon(Icons.summarize),
            label: const Text('تقرير الوردية'),
            onPressed: _shiftReport,
          ),
          IconButton(icon: const Icon(Icons.refresh), onPressed: _load),
        ],
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _orders.isEmpty
              ? const Center(child: Text('لا توجد طلبات اليوم'))
              : ListView.separated(
                  itemCount: _orders.length,
                  separatorBuilder: (_, __) => const Divider(height: 1),
                  itemBuilder: (_, i) {
                    final o = _orders[i];
                    final voided = o['status'] == 'VOIDED';
                    final time = DateTime.parse(o['createdAt']).toLocal();
                    final hhmm =
                        '${time.hour.toString().padLeft(2, '0')}:${time.minute.toString().padLeft(2, '0')}';
                    return ListTile(
                      leading: CircleAvatar(child: Text('${o['orderNumber']}')),
                      title: Text(
                        '${_typeLabels[o['type']] ?? ''} · ${(o['items'] as List).length} صنف',
                        style: voided ? const TextStyle(decoration: TextDecoration.lineThrough) : null,
                      ),
                      subtitle: Text(voided ? '$hhmm · ملغى' : hhmm),
                      trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                        Text(formatSar(o['total']),
                            style: TextStyle(
                              fontWeight: FontWeight.w600,
                              color: voided ? Theme.of(context).colorScheme.error : null,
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
        1 => const Tooltip(message: 'تمت المزامنة', child: Icon(Icons.cloud_done, color: Colors.green, size: 20)),
        -1 => const Tooltip(message: 'رفضه الخادم', child: Icon(Icons.error, color: Colors.red, size: 20)),
        _ => const Tooltip(message: 'بانتظار المزامنة', child: Icon(Icons.cloud_upload, color: Colors.orange, size: 20)),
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
      title: const Text('سبب الإلغاء'),
      content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        Wrap(spacing: 8, runSpacing: 8, children: [
          for (final r in _reasons)
            ChoiceChip(
              label: Text(r),
              selected: _reason == r,
              onSelected: (_) => setState(() => _reason = r),
            ),
        ]),
        const SizedBox(height: 12),
        TextField(
          controller: _other,
          decoration: const InputDecoration(labelText: 'سبب آخر'),
          onChanged: (_) => setState(() => _reason = null),
        ),
      ]),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('رجوع')),
        FilledButton(
          onPressed: value.isEmpty ? null : () => Navigator.pop(context, value),
          child: const Text('متابعة'),
        ),
      ],
    );
  }
}
