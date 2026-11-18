import 'package:flutter/material.dart';

import '../core/i18n.dart';
import '../core/money.dart';
import '../models/cash.dart';
import '../sync/sync_service.dart';

/// أرقام الوردية من طلبات الجهاز وحركات النقد: تقرير X أثناء الوردية، وتقرير Z عند إغلاقها.
class ShiftTotals {
  ShiftTotals._({
    required this.paid,
    required this.voided,
    required this.refunds,
    required this.byMethod,
    required this.cash,
    required this.opening,
    required this.moves,
  });

  final List<Map<String, dynamic>> paid;
  final List<Map<String, dynamic>> voided;
  final List<Map<String, dynamic>> refunds;
  /// صافي كل طريقة دفع باسمها (بعد المرتجعات)
  final Map<String, int> byMethod;
  /// النقد المدفوع في الدرج (بعد المرتجعات النقدية)
  final int cash;
  final int opening;
  final List<Map<String, dynamic>> moves;

  int get movesNet => moves.fold(0, (s, m) => s + (m['type'] == 'OUT' ? -1 : 1) * (m['amount'] as int));
  int get expectedCash => opening + cash + movesNet;

  static int sum(Iterable<Map<String, dynamic>> list, String key) => list.fold(0, (s, o) => s + (o[key] as int));
  int get sales => sum(paid, 'total');
  int get refundsTotal => sum(refunds, 'total');

  static Map<String, String> get methodLabels => {'CASH': tr('نقدًا'), 'CARD': tr('بطاقة'), 'ONLINE': tr('أونلاين'), 'OTHER': tr('أخرى')};

  /// [orders] طلبات الجهاز (أي فترة)؛ تُحسب منها طلبات هذه الوردية فقط
  factory ShiftTotals.of(List<Map<String, dynamic>> orders, Map<String, dynamic> shift, List<Map<String, dynamic>> moves) {
    final mine = orders.where((o) => o['shiftId'] == shift['id']).toList();
    final paid = mine.where((o) => o['status'] == 'PAID').toList();
    final refunds = mine.where((o) => o['status'] == 'REFUNDED').toList();
    final byMethod = <String, int>{};
    var cash = 0;
    for (final o in [...paid, ...refunds]) {
      final sign = o['status'] == 'REFUNDED' ? -1 : 1;
      for (final p in o['payments'] as List) {
        final name = tr((p['name'] ?? methodLabels[p['method']] ?? p['method']) as String);
        byMethod[name] = (byMethod[name] ?? 0) + sign * (p['amount'] as int);
        if (p['method'] == 'CASH') cash += sign * (p['amount'] as int);
      }
    }
    return ShiftTotals._(
      paid: paid,
      voided: mine.where((o) => o['status'] == 'VOIDED').toList(),
      refunds: refunds,
      byMethod: byMethod,
      cash: cash,
      opening: shift['openingCash'] as int,
      moves: moves,
    );
  }

  /// من قاعدة الجهاز: طلبات الوردية منذ فتحها وحركات نقدها
  static Future<ShiftTotals> load(SyncService sync, Map<String, dynamic> shift) async {
    final orders = await sync.db.ordersSince(shift['openedAt'] as String);
    final moves = await sync.db.cashMovementsOf(shift['id'] as String);
    return ShiftTotals.of(orders, shift, moves);
  }
}

/// صفوف التقرير. [counted] النقد المعدود عند الإغلاق (تقرير Z) فيظهر الفرق.
class ShiftSummary extends StatelessWidget {
  const ShiftSummary(this.t, {super.key, this.counted});
  final ShiftTotals t;
  final int? counted;

  Widget _row(String label, String value, {bool bold = false, Color? color}) {
    final style = TextStyle(fontWeight: bold ? FontWeight.bold : null, color: color);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(children: [Flexible(child: Text(label, style: style)), const SizedBox(width: 8), const Spacer(), Text(value, style: style)]),
    );
  }

  @override
  Widget build(BuildContext context) {
    const s = ShiftTotals.sum;
    final diff = counted == null ? null : counted! - t.expectedCash;
    return Column(mainAxisSize: MainAxisSize.min, children: [
      _row(tr('عدد الطلبات المدفوعة'), '${t.paid.length}'),
      _row(tr('إجمالي المبيعات'), formatSar(t.sales)),
      if (t.refunds.isNotEmpty) _row(tr('المرتجعات ({0})', [t.refunds.length]), formatSar(-t.refundsTotal)),
      if (t.refunds.isNotEmpty) _row(tr('صافي المبيعات'), formatSar(t.sales - t.refundsTotal), bold: true),
      _row(tr('الصافي قبل الضريبة'), formatSar(s(t.paid, 'subtotal') - s(t.refunds, 'subtotal'))),
      _row(tr('ضريبة القيمة المضافة'), formatSar(s(t.paid, 'vatAmount') - s(t.refunds, 'vatAmount'))),
      _row(tr('الخصومات (صافي)'), formatSar(s(t.paid, 'discount'))),
      const Divider(),
      for (final e in t.byMethod.entries) _row(e.key, formatSar(e.value)),
      const Divider(),
      _row(tr('طلبات ملغاة'), '${t.voided.length} — ${formatSar(s(t.voided, 'total'))}'),
      const Divider(),
      _row(tr('النقد الافتتاحي'), formatSar(t.opening)),
      _row(tr('المبيعات النقدية'), formatSar(t.cash)),
      for (final m in t.moves)
        _row('${tr(cashReasons[m['reason']] ?? m['reason'])}${m['reference'] != null ? ' #${m['reference']}' : ''}',
            formatSar((m['type'] == 'OUT' ? -1 : 1) * (m['amount'] as int))),
      _row(tr('النقد المتوقع في الدرج'), formatSar(t.expectedCash), bold: true),
      if (counted != null) ...[
        _row(tr('النقد المعدود'), formatSar(counted!), bold: true),
        _row(
          diff == 0 ? tr('الصندوق مطابق') : (diff! > 0 ? tr('زيادة في الصندوق') : tr('عجز في الصندوق')),
          formatSar(diff!),
          bold: true,
          color: diff == 0 ? Colors.green.shade700 : Colors.red.shade700,
        ),
      ],
    ]);
  }
}

/// حالة إرسال بيانات الجهاز للخادم (تتحدث مباشرة مع المزامنة)
class SyncLine extends StatelessWidget {
  const SyncLine(this.sync, {super.key});
  final SyncService sync;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: sync,
        builder: (context, _) {
          final (icon, color, text) = switch (sync.state) {
            SyncState.syncing => (Icons.sync, Colors.blue.shade700, tr('جارٍ إرسال بيانات الوردية للخادم…')),
            _ when sync.pending == 0 =>
              (Icons.cloud_done, Colors.green.shade700, tr('أُرسلت كل بيانات الجهاز للخادم')),
            _ => (Icons.cloud_off, Colors.orange.shade800,
                tr('{0} عملية على الجهاز لم تُرسل بعد — تُرسل تلقائيًا عند الاتصال، فلا تحذف البرنامج', [sync.pending])),
          };
          return Row(children: [
            Icon(icon, color: color, size: 20),
            const SizedBox(width: 8),
            Expanded(child: Text(text, style: TextStyle(color: color))),
          ]);
        },
      );
}
