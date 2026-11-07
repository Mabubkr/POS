import 'package:flutter/material.dart';
import 'package:uuid/uuid.dart';

import '../core/money.dart';
import '../core/permissions.dart';
import '../models/cart.dart';
import '../models/menu.dart';
import '../sync/sync_service.dart';
import '../printing/receipt.dart';
import 'orders_screen.dart';
import 'printer_settings_dialog.dart';

const _uuid = Uuid();

/// شاشة البيع الرئيسية. كل عملية بيع تُحفظ محليًا أولًا ثم تُزامن في الخلفية.
class SalesScreen extends StatefulWidget {
  const SalesScreen({super.key, required this.sync, required this.user, required this.shift});
  final SyncService sync;
  final StaffUser user;
  final Map<String, dynamic> shift;

  @override
  State<SalesScreen> createState() => _SalesScreenState();
}

class _SalesScreenState extends State<SalesScreen> {
  final cart = Cart();
  String? _categoryId;

  @override
  void initState() {
    super.initState();
    widget.sync.addListener(_onSync);
    PrinterSettings.load(widget.sync.db).then((p) {
      if (mounted) setState(() => _printer = p);
    });
  }

  @override
  void dispose() {
    widget.sync.removeListener(_onSync);
    super.dispose();
  }

  void _onSync() => setState(() {});

  // ───── إضافة صنف ─────

  Future<void> _addProduct(Product p, Menu menu) async {
    final groups = p.modifierGroupIds
        .map((id) => menu.modifierGroups[id])
        .whereType<ModifierGroup>()
        .toList();
    var mods = <Modifier>[];
    if (groups.isNotEmpty) {
      final picked = await showDialog<List<Modifier>>(
        context: context,
        builder: (_) => _ModifierDialog(product: p, groups: groups),
      );
      if (picked == null) return;
      mods = picked;
    }
    setState(() => cart.add(p, mods));
  }

  // ───── الدفع ─────

  Future<void> _pay(String method) async {
    if (cart.isEmpty) return;
    if (cart.type == OrderType.DINE_IN && cart.table == null) {
      _snack('اختر الطاولة أولًا');
      return;
    }
    final now = DateTime.now().toUtc().toIso8601String();
    final orderNumber = await widget.sync.db.nextOrderNumber();
    final order = <String, dynamic>{
      'id': _uuid.v4(),
      'shiftId': widget.shift['id'],
      'userId': widget.user.id,
      if (cart.table != null) 'tableId': cart.table!.id,
      'orderNumber': orderNumber,
      'type': cart.type.name,
      if (cart.provider != null) 'deliveryProviderId': cart.provider!.id,
      'status': 'PAID',
      'subtotal': cart.subtotal,
      'discount': cart.discountNet,
      if (cart.discountById != null) 'discountById': cart.discountById,
      'vatAmount': cart.vat,
      'total': cart.total,
      'createdAt': now,
      'paidAt': now,
      'items': [
        for (final l in cart.lines)
          {
            'id': l.id,
            'productId': l.product.id,
            'nameSnapshot': l.title,
            'quantity': l.quantity,
            'unitPrice': l.unitGross,
            'taxRateBp': l.product.taxRateBp,
            'lineTotal': l.lineNet,
            'modifiers': l.modifiers.map((m) => m.toJson()).toList(),
            if (l.notes != null) 'notes': l.notes,
          }
      ],
      'payments': [
        {'id': _uuid.v4(), 'method': method, 'amount': cart.total, 'createdAt': now}
      ],
    };

    await widget.sync.db.saveOrder(order); // الحفظ المحلي أولًا — لا ننتظر الشبكة
    widget.sync.pushNow(); // بدون await: المزامنة في الخلفية
    final tableName = cart.table?.name;
    if (!mounted) return;
    setState(cart.clear);

    // TODO: توجيه الأصناف لطابعات الأقسام حسب kitchenStation
    // TODO (ZATCA المرحلة 2): تجزئة الفاتورة وتوقيعها قبل الطباعة
    await showDialog<void>(
      context: context,
      builder: (_) => ReceiptDialog(
        order: order,
        store: widget.sync.menu!.store,
        cashierName: widget.user.name,
        tableName: tableName,
        logo: widget.sync.logo,
        printer: _printer,
        openDrawer: method == 'CASH',
      ),
    );
  }

  // ───── الطابعة ─────

  PrinterSettings _printer = PrinterSettings();

  Future<void> _printerSettings() async {
    final s = await showDialog<PrinterSettings>(
      context: context,
      builder: (_) => PrinterSettingsDialog(db: widget.sync.db, settings: _printer),
    );
    if (s != null) setState(() => _printer = s);
  }

  // ───── الخصم ─────

  Future<void> _discount() async {
    if (cart.isEmpty) return;
    final result = await showDialog<_DiscountChoice>(
      context: context,
      builder: (_) => _DiscountDialog(gross: cart.grossBeforeDiscount, hasDiscount: cart.hasDiscount),
    );
    if (result == null || !mounted) return;
    if (result.remove) {
      setState(cart.clearDiscount);
      return;
    }
    final approver = await authorize(
      context,
      sync: widget.sync,
      current: widget.user,
      permission: Perm.discount,
      action: result.percent != null
          ? 'خصم ${result.percent}%'
          : 'خصم ${formatSar(result.fixed)}',
    );
    if (approver == null) return;
    setState(() => cart.setDiscount(
          percent: result.percent,
          fixed: result.fixed,
          approvedBy: approver.id,
        ));
  }

  // ───── إغلاق الوردية ─────

  Future<void> _closeShift() async {
    final opened = widget.shift['openedAt'] as String;
    final cashSales = await widget.sync.db.cashSalesSince(opened);
    final expected = (widget.shift['openingCash'] as int) + cashSales;
    if (!mounted) return;
    final c = TextEditingController();
    final counted = await showDialog<int>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('إغلاق الوردية'),
        content: Column(mainAxisSize: MainAxisSize.min, children: [
          Text('النقد المتوقع في الدرج: ${formatSar(expected)}'),
          TextField(
            controller: c,
            keyboardType: TextInputType.number,
            decoration: const InputDecoration(labelText: 'النقد المعدود فعليًا (ريال)'),
          ),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('إلغاء')),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, ((double.tryParse(c.text) ?? 0) * 100).round()),
            child: const Text('إغلاق'),
          ),
        ],
      ),
    );
    if (counted == null) return;
    await widget.sync.db.saveShift({
      ...widget.shift,
      'closedAt': DateTime.now().toUtc().toIso8601String(),
      'closingCash': counted,
      'expectedCash': expected,
    });
    widget.sync.pushNow();
    if (!mounted) return;
    final diff = counted - expected;
    _snack(diff == 0 ? 'الصندوق مطابق' : 'فرق الصندوق: ${formatSar(diff)}');
    Navigator.of(context).pop();
  }

  void _snack(String msg) =>
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));

  // ───── الواجهة ─────

  @override
  Widget build(BuildContext context) {
    final menu = widget.sync.menu;
    return Scaffold(
      appBar: AppBar(
        title: Row(children: [
          if (widget.sync.logo != null) ...[
            Image.memory(widget.sync.logo!, height: 36, fit: BoxFit.contain),
            const SizedBox(width: 12),
          ],
          Text('الكاشير — ${widget.user.name}'),
        ]),
        actions: [
          _SyncBadge(sync: widget.sync),
          TextButton.icon(
            icon: const Icon(Icons.receipt_long),
            label: const Text('طلبات اليوم'),
            onPressed: () => Navigator.of(context).push(MaterialPageRoute(
              builder: (_) => OrdersScreen(sync: widget.sync, user: widget.user, shift: widget.shift),
            )),
          ),
          IconButton(
            tooltip: 'إعدادات الطابعة',
            icon: Icon(Icons.print, color: _printer.configured ? null : Colors.orange),
            onPressed: _printerSettings,
          ),
          IconButton(
            tooltip: 'إغلاق الوردية',
            icon: const Icon(Icons.lock_clock),
            onPressed: _closeShift,
          ),
        ],
      ),
      body: menu == null
          ? const Center(child: Text('لا يوجد منيو محفوظ بعد — اتصل بالإنترنت مرة واحدة لتحميله'))
          : Row(children: [
              Expanded(flex: 3, child: _menuPanel(menu)),
              const VerticalDivider(width: 1),
              SizedBox(width: 360, child: _cartPanel(menu)),
            ]),
    );
  }

  Widget _menuPanel(Menu menu) {
    final catId = _categoryId ?? (menu.categories.isEmpty ? null : menu.categories.first.id);
    final products = menu.products.where((p) => p.categoryId == catId).toList();
    return Column(children: [
      SizedBox(
        height: 56,
        child: ListView(
          scrollDirection: Axis.horizontal,
          padding: const EdgeInsets.all(8),
          children: [
            for (final c in menu.categories)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4),
                child: ChoiceChip(
                  label: Text(c.name),
                  selected: c.id == catId,
                  selectedColor: _hexColor(c.color)?.withValues(alpha: 0.25),
                  side: _hexColor(c.color) == null ? null : BorderSide(color: _hexColor(c.color)!),
                  onSelected: (_) => setState(() => _categoryId = c.id),
                ),
              ),
          ],
        ),
      ),
      Expanded(
        child: GridView.extent(
          maxCrossAxisExtent: 170,
          padding: const EdgeInsets.all(8),
          mainAxisSpacing: 8,
          crossAxisSpacing: 8,
          childAspectRatio: 0.85,
          children: [
            for (final p in products) _productCard(p, menu),
          ],
        ),
      ),
    ]);
  }

  Widget _productCard(Product p, Menu menu) {
    Widget fallback() => Container(
          color: Theme.of(context).colorScheme.surfaceContainerHighest,
          alignment: Alignment.center,
          child: Text(p.name.characters.first,
              style: TextStyle(fontSize: 40, color: Theme.of(context).colorScheme.outline)),
        );
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () => _addProduct(p, menu),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Expanded(
            child: p.imageUrl == null
                ? fallback()
                : Image.network(
                    widget.sync.api.fileUrl(p.imageUrl!),
                    fit: BoxFit.cover,
                    // بدون إنترنت: تظهر الحرف الأول بدل الصورة، والبيع مستمر
                    errorBuilder: (_, __, ___) => fallback(),
                  ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(8, 6, 8, 8),
            child: Column(children: [
              Text(p.name,
                  textAlign: TextAlign.center,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600)),
              Text(formatSar(cart.priceOf(p)), style: TextStyle(color: Theme.of(context).colorScheme.primary)),
            ]),
          ),
        ]),
      ),
    );
  }

  static Color? _hexColor(String? hex) {
    if (hex == null || hex.length != 7) return null;
    final v = int.tryParse(hex.substring(1), radix: 16);
    return v == null ? null : Color(0xFF000000 | v);
  }

  Widget _cartPanel(Menu menu) {
    const labels = {
      OrderType.TAKEAWAY: 'سفري',
      OrderType.DINE_IN: 'محلي',
      OrderType.DELIVERY: 'توصيل',
    };
    return Column(children: [
      Padding(
        padding: const EdgeInsets.all(8),
        child: SegmentedButton<OrderType>(
          segments: [
            for (final t in OrderType.values) ButtonSegment(value: t, label: Text(labels[t]!)),
          ],
          selected: {cart.type},
          onSelectionChanged: (s) => setState(() => cart.setChannel(s.first, cart.provider)),
        ),
      ),
      if (cart.type == OrderType.DELIVERY)
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8),
          child: Wrap(spacing: 6, runSpacing: 6, children: [
            ChoiceChip(
              label: const Text('توصيل خاص'),
              selected: cart.provider == null,
              onSelected: (_) => setState(() => cart.setChannel(OrderType.DELIVERY, null)),
            ),
            for (final p in menu.deliveryProviders)
              ChoiceChip(
                label: Text(p.name),
                selected: cart.provider == p,
                onSelected: (_) => setState(() => cart.setChannel(OrderType.DELIVERY, p)),
              ),
          ]),
        ),
      if (cart.type == OrderType.DINE_IN)
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8),
          child: DropdownButton<DiningTable>(
            isExpanded: true,
            hint: const Text('اختر الطاولة'),
            value: cart.table,
            items: [for (final t in menu.tables) DropdownMenuItem(value: t, child: Text(t.name))],
            onChanged: (t) => setState(() => cart.table = t),
          ),
        ),
      Expanded(
        child: ListView(children: [
          for (final l in cart.lines)
            ListTile(
              dense: true,
              title: Text(l.title),
              subtitle: Text(formatSar(l.unitGross)),
              trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                IconButton(
                  icon: const Icon(Icons.remove_circle_outline),
                  onPressed: () => setState(() {
                    if (--l.quantity == 0) cart.lines.remove(l);
                  }),
                ),
                Text('${l.quantity}'),
                IconButton(
                  icon: const Icon(Icons.add_circle_outline),
                  onPressed: () => setState(() => l.quantity++),
                ),
              ]),
            ),
        ]),
      ),
      const Divider(height: 1),
      Padding(
        padding: const EdgeInsets.all(12),
        child: Column(children: [
          if (cart.hasDiscount) ...[
            _totalRow('قبل الخصم', cart.grossBeforeDiscount),
            _totalRow(
              cart.discountPercent != null ? 'الخصم ${cart.discountPercent}%' : 'الخصم',
              -cart.discountGross,
            ),
          ],
          _totalRow('الصافي', cart.subtotal),
          _totalRow('ضريبة القيمة المضافة 15%', cart.vat),
          _totalRow('الإجمالي', cart.total, bold: true),
          const SizedBox(height: 8),
          SizedBox(
            width: double.infinity,
            child: OutlinedButton.icon(
              icon: const Icon(Icons.percent),
              label: Text(cart.hasDiscount ? 'تعديل الخصم' : 'خصم'),
              onPressed: cart.isEmpty ? null : _discount,
            ),
          ),
          const SizedBox(height: 8),
          Row(children: [
            Expanded(
              child: FilledButton.icon(
                icon: const Icon(Icons.payments),
                label: const Text('نقدًا'),
                onPressed: cart.isEmpty ? null : () => _pay('CASH'),
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: FilledButton.tonalIcon(
                icon: const Icon(Icons.credit_card),
                label: const Text('بطاقة'),
                onPressed: cart.isEmpty ? null : () => _pay('CARD'),
              ),
            ),
            // طلب مزود توصيل: المبلغ يُحصَّل عبر التطبيق
            if (cart.provider != null) ...[
              const SizedBox(width: 8),
              Expanded(
                child: FilledButton.tonalIcon(
                  icon: const Icon(Icons.delivery_dining),
                  label: Text('عبر ${cart.provider!.name}'),
                  onPressed: cart.isEmpty ? null : () => _pay('ONLINE'),
                ),
              ),
            ],
          ]),
        ]),
      ),
    ]);
  }

  Widget _totalRow(String label, int amount, {bool bold = false}) {
    final style = bold ? const TextStyle(fontSize: 20, fontWeight: FontWeight.bold) : null;
    return Row(children: [
      Text(label, style: style),
      const Spacer(),
      Text(formatSar(amount), style: style),
    ]);
  }
}

class _SyncBadge extends StatelessWidget {
  const _SyncBadge({required this.sync});
  final SyncService sync;

  @override
  Widget build(BuildContext context) {
    final (icon, label, color) = switch (sync.state) {
      SyncState.online => (Icons.cloud_done, 'متصل', Colors.green),
      SyncState.syncing => (Icons.sync, 'مزامنة…', Colors.blue),
      SyncState.offline => (Icons.cloud_off, 'بدون إنترنت', Colors.orange),
    };
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12),
      child: Row(children: [
        Icon(icon, color: color),
        const SizedBox(width: 4),
        Text(sync.pending > 0 ? '$label · ${sync.pending} معلّق' : label),
      ]),
    );
  }
}

class _ModifierDialog extends StatefulWidget {
  const _ModifierDialog({required this.product, required this.groups});
  final Product product;
  final List<ModifierGroup> groups;

  @override
  State<_ModifierDialog> createState() => _ModifierDialogState();
}

class _ModifierDialogState extends State<_ModifierDialog> {
  final Map<String, Set<Modifier>> _picked = {};

  bool get _valid => widget.groups.every((g) => (_picked[g.id]?.length ?? 0) >= g.minSelect);

  void _toggle(ModifierGroup g, Modifier m) {
    final set = _picked.putIfAbsent(g.id, () => <Modifier>{});
    setState(() {
      if (set.contains(m)) {
        set.remove(m);
      } else {
        if (g.maxSelect == 1) set.clear();
        if (set.length < g.maxSelect) set.add(m);
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(widget.product.name),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            for (final g in widget.groups) ...[
              Text(g.minSelect > 0 ? '${g.name} (إلزامي)' : g.name,
                  style: const TextStyle(fontWeight: FontWeight.bold)),
              Wrap(spacing: 8, children: [
                for (final m in g.modifiers)
                  FilterChip(
                    label: Text(m.price > 0 ? '${m.name} +${formatSar(m.price)}' : m.name),
                    selected: _picked[g.id]?.contains(m) ?? false,
                    onSelected: (_) => _toggle(g, m),
                  ),
              ]),
              const SizedBox(height: 12),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('إلغاء')),
        FilledButton(
          onPressed: _valid
              ? () => Navigator.pop(context, [for (final s in _picked.values) ...s])
              : null,
          child: const Text('إضافة'),
        ),
      ],
    );
  }
}

class _DiscountChoice {
  const _DiscountChoice({this.percent, this.fixed = 0, this.remove = false});
  final int? percent;
  final int fixed;
  final bool remove;
}

class _DiscountDialog extends StatefulWidget {
  const _DiscountDialog({required this.gross, required this.hasDiscount});
  final int gross;
  final bool hasDiscount;

  @override
  State<_DiscountDialog> createState() => _DiscountDialogState();
}

class _DiscountDialogState extends State<_DiscountDialog> {
  final _amount = TextEditingController();
  String? _error;

  void _fixed() {
    final v = ((double.tryParse(_amount.text) ?? 0) * 100).round();
    if (v <= 0 || v > widget.gross) {
      setState(() => _error = 'المبلغ بين 0.01 و ${formatSar(widget.gross)}');
      return;
    }
    Navigator.pop(context, _DiscountChoice(fixed: v));
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('خصم على الطلب'),
      content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        const Text('نسبة مئوية'),
        const SizedBox(height: 8),
        Wrap(spacing: 8, runSpacing: 8, children: [
          for (final p in const [5, 10, 15, 20, 25, 50, 100])
            ActionChip(
              label: Text('$p%'),
              onPressed: () => Navigator.pop(context, _DiscountChoice(percent: p)),
            ),
        ]),
        const SizedBox(height: 16),
        const Text('أو مبلغ ثابت (شامل الضريبة)'),
        Row(children: [
          Expanded(
            child: TextField(
              controller: _amount,
              keyboardType: const TextInputType.numberWithOptions(decimal: true),
              decoration: InputDecoration(suffixText: 'ر.س', errorText: _error),
              onSubmitted: (_) => _fixed(),
            ),
          ),
          const SizedBox(width: 8),
          FilledButton(onPressed: _fixed, child: const Text('تطبيق')),
        ]),
      ]),
      actions: [
        if (widget.hasDiscount)
          TextButton(
            onPressed: () => Navigator.pop(context, const _DiscountChoice(remove: true)),
            child: const Text('إزالة الخصم'),
          ),
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('إغلاق')),
      ],
    );
  }
}
