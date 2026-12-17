part of '../sales_screen.dart';

// نوافذ السلة: اختيار المقاس والإضافات، الخصم، الطلبات المعلّقة.

class _ModifierDialog extends StatefulWidget {
  const _ModifierDialog({required this.product, required this.sizes, required this.groupsOf, required this.priceOf});
  final Product product;
  /// مقاسات المنتج (فارغة = يُباع بنفسه)
  final List<Product> sizes;
  final List<ModifierGroup> Function(Product) groupsOf;
  final int Function(Product) priceOf;

  @override
  State<_ModifierDialog> createState() => _ModifierDialogState();
}

class _ModifierDialogState extends State<_ModifierDialog> {
  final Map<String, Set<Modifier>> _picked = {};
  Product? _size;

  Product? get _item => widget.sizes.isEmpty ? widget.product : _size;
  List<ModifierGroup> get _groups => widget.groupsOf(_item ?? widget.product);
  bool get _valid => _item != null && _groups.every((g) => (_picked[g.id]?.length ?? 0) >= g.minSelect);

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

  void _done() {
    final groups = {for (final g in _groups) g.id};
    Navigator.pop(context, (_item!, [
      for (final e in _picked.entries)
        if (groups.contains(e.key)) ...e.value
    ]));
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return AlertDialog(
      title: Text(widget.product.label),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (widget.sizes.isNotEmpty) ...[
              Text(tr('المقاس'), style: TextStyle(fontWeight: FontWeight.bold)),
              const SizedBox(height: 6),
              Wrap(spacing: 8, runSpacing: 8, children: [
                for (final z in widget.sizes)
                  ChoiceChip(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                    label: Column(mainAxisSize: MainAxisSize.min, children: [
                      Text(z.sizeName != null ? tr(z.sizeName!) : z.label, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600)),
                      Text(formatSar(widget.priceOf(z)), style: TextStyle(fontSize: 12, color: theme.colorScheme.primary)),
                    ]),
                    selected: _size == z,
                    onSelected: (_) {
                      setState(() => _size = z);
                      // مقاس بلا إضافات: الضغطة تكفي للإضافة
                      if (widget.groupsOf(z).isEmpty) _done();
                    },
                  ),
              ]),
              const SizedBox(height: 14),
            ],
            for (final g in _groups) ...[
              Text(g.minSelect > 0 ? tr('{0} (إلزامي)', [g.label]) : g.label,
                  style: const TextStyle(fontWeight: FontWeight.bold)),
              Wrap(spacing: 8, children: [
                for (final m in g.modifiers)
                  FilterChip(
                    label: Text(m.price > 0 ? '${m.label} +${formatSar(m.price)}' : m.label),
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
        TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('إلغاء'))),
        FilledButton(
          onPressed: _valid ? _done : null,
          child: Text(_item == null ? tr('اختر المقاس') : tr('إضافة {0}', [formatSar(widget.priceOf(_item!) + [for (final g in _groups) ...?_picked[g.id]].fold<int>(0, (s, m) => s + m.price))])),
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
      setState(() => _error = tr('المبلغ بين 0.01 و {0}', [formatSar(widget.gross)]));
      return;
    }
    Navigator.pop(context, _DiscountChoice(fixed: v));
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(tr('خصم على الطلب')),
      content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(tr('نسبة مئوية')),
        const SizedBox(height: 8),
        Wrap(spacing: 8, runSpacing: 8, children: [
          for (final p in const [5, 10, 15, 20, 25, 50, 100])
            ActionChip(
              label: Text('$p%'),
              onPressed: () => Navigator.pop(context, _DiscountChoice(percent: p)),
            ),
        ]),
        const SizedBox(height: 16),
        Text(tr('أو مبلغ ثابت (شامل الضريبة)')),
        Row(children: [
          Expanded(
            child: TextField(
              controller: _amount,
              keyboardType: const TextInputType.numberWithOptions(decimal: true),
              decoration: InputDecoration(suffixText: currencySymbol(), errorText: _error),
              onSubmitted: (_) => _fixed(),
            ),
          ),
          const SizedBox(width: 8),
          FilledButton(onPressed: _fixed, child: Text(tr('تطبيق'))),
        ]),
      ]),
      actions: [
        if (widget.hasDiscount)
          TextButton(
            onPressed: () => Navigator.pop(context, const _DiscountChoice(remove: true)),
            child: Text(tr('إزالة الخصم')),
          ),
        TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('إغلاق'))),
      ],
    );
  }
}

/// قائمة الطلبات المعلّقة على هذا الجهاز
class _HeldDialog extends StatefulWidget {
  const _HeldDialog({required this.held, required this.onDelete});
  final List<Map<String, dynamic>> held;
  final Future<List<Map<String, dynamic>>> Function(Map<String, dynamic>) onDelete;

  @override
  State<_HeldDialog> createState() => _HeldDialogState();
}

class _HeldDialogState extends State<_HeldDialog> {
  late List<Map<String, dynamic>> _list = widget.held;

  String _ago(String iso) {
    final m = DateTime.now().difference(DateTime.parse(iso)).inMinutes;
    if (m < 1) return tr('الآن');
    if (m < 60) return tr('منذ {0} د', [m]);
    if (m < 24 * 60) return tr('منذ {0} س', [m ~/ 60]);
    return tr('منذ {0} يوم', [m ~/ (24 * 60)]);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return AlertDialog(
      title: Text(tr('الطلبات المعلّقة ({0})', [_list.length])),
      content: SizedBox(
        width: 480,
        child: _list.isEmpty
            ? Text(tr('لا توجد طلبات معلّقة'))
            : ListView(shrinkWrap: true, children: [
                for (final h in _list.reversed)
                  Card(
                    child: ListTile(
                      onTap: () => Navigator.pop(context, h),
                      leading: const Icon(Icons.pause_circle),
                      title: Text((h['label'] as String?)?.isNotEmpty == true ? h['label'] : tr('بدون اسم')),
                      subtitle: Text([
                        ((h['cart'] as Map)['lines'] as List).map((l) => '${l['quantity']}× ${l['name']}').join(tr('، ')),
                        '${_ago(h['createdAt'])} · ${h['userName'] ?? ''}${h['tableName'] != null ? ' · ${h['tableName']}' : ''}',
                      ].join('\n')),
                      isThreeLine: true,
                      trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                        Text(formatSar(h['total'] as int), style: theme.textTheme.titleMedium),
                        IconButton(
                          tooltip: tr('حذف الطلب المعلّق'),
                          icon: Icon(Icons.delete_outline, color: theme.colorScheme.error),
                          onPressed: () async {
                            final ok = await showDialog<bool>(
                              context: context,
                              builder: (ctx) => AlertDialog(
                                title: Text(tr('حذف الطلب المعلّق؟')),
                                content: Text(tr('العميل لن يكمل الطلب. لا يُسجَّل كبيع ولا يُخصم من المخزون.')),
                                actions: [
                                  TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(tr('رجوع'))),
                                  FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(tr('حذف'))),
                                ],
                              ),
                            );
                            if (ok != true) return;
                            final list = await widget.onDelete(h);
                            setState(() => _list = list);
                          },
                        ),
                      ]),
                    ),
                  ),
              ]),
      ),
      actions: [TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('إغلاق')))],
    );
  }
}

/// نافذة الدفع المختلط: مبلغ لكل طريقة، والنقد بالمستلم من العميل (يُحسب الباقي)

/// إدخال الوزن يدويًا لصنف يُباع بالقياس (لا ملصق ولا ميزان متصل): يعرض سعر الجزء أثناء الكتابة
class _MeasureDialog extends StatefulWidget {
  const _MeasureDialog({required this.product, required this.unitPrice});
  final Product product;
  /// سعر الوحدة الكاملة (الكيلو) في القناة الحالية
  final int unitPrice;

  @override
  State<_MeasureDialog> createState() => _MeasureDialogState();
}

class _MeasureDialogState extends State<_MeasureDialog> {
  final _ctl = TextEditingController();

  int? get _milli => parseMeasureInput(_ctl.text);
  // جزء سعره صفر (وزن ضئيل جدًا) لا يُباع
  bool get _valid => _milli != null && measuredPrice(widget.unitPrice, _milli!) > 0;

  void _done() {
    if (_valid) Navigator.pop(context, _milli);
  }

  @override
  void dispose() {
    _ctl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final unit = widget.product.measureUnit ?? 'KG';
    final milli = _milli;
    return AlertDialog(
      title: Text(widget.product.label),
      content: SizedBox(
        width: 360,
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(tr('السعر {0} لكل {1}', [formatSar(widget.unitPrice), unitLabel(unit)])),
          const SizedBox(height: 12),
          TextField(
            controller: _ctl,
            autofocus: true,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            style: const TextStyle(fontSize: 28, fontWeight: FontWeight.w700),
            decoration: InputDecoration(
              labelText: tr('الوزن ({0})', [unitLabel(unit)]),
              hintText: '0.000',
              errorText: _ctl.text.isNotEmpty && !_valid ? tr('وزن غير صالح') : null,
            ),
            onChanged: (_) => setState(() {}),
            onSubmitted: (_) => _done(),
          ),
          const SizedBox(height: 12),
          Text(
            milli == null ? ' ' : '${formatMeasure(milli, unit)} = ${formatSar(measuredPrice(widget.unitPrice, milli))}',
            style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700),
          ),
        ]),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('إلغاء'))),
        FilledButton(onPressed: _valid ? _done : null, child: Text(tr('إضافة'))),
      ],
    );
  }
}
