part of '../sales_screen.dart';

// نوافذ الدفع: تقسيم الدفع بين وسائل الدفع، وحركات النقد في الدرج.

class _PayDialog extends StatefulWidget {
  const _PayDialog({required this.total, required this.tenders, required this.newId});
  final int total;
  final List<Tender> tenders;
  final String Function() newId;

  @override
  State<_PayDialog> createState() => _PayDialogState();
}

class _PayDialogState extends State<_PayDialog> {
  late final _amount = {for (final t in widget.tenders) t: TextEditingController()};
  late final _ref = {for (final t in widget.tenders) t: TextEditingController()};

  @override
  void initState() {
    super.initState();
    // طريقة واحدة (تطلب رقم العملية): المبلغ كامل جاهز
    if (widget.tenders.length == 1) _amount[widget.tenders.first]!.text = _fmt(widget.total);
  }

  @override
  void dispose() {
    for (final c in [..._amount.values, ..._ref.values]) {
      c.dispose();
    }
    super.dispose();
  }

  static String _fmt(int h) => (h / 100).toStringAsFixed(2);
  int _val(Tender t) => ((double.tryParse(_amount[t]!.text.replaceAll(',', '.').trim()) ?? 0) * 100).round();

  int get _nonCash => widget.tenders.where((t) => !t.isCash).fold<int>(0, (s, t) => s + _val(t));
  int get _cashIn => widget.tenders.where((t) => t.isCash).fold<int>(0, (s, t) => s + _val(t));
  /// المتبقي على العميل (سالب = باقٍ له من النقد)
  int get _remaining => widget.total - _nonCash - _cashIn;
  int get _change => _remaining < 0 && _nonCash <= widget.total ? -_remaining : 0;

  String? get _problem {
    if (_nonCash > widget.total) return tr('مبالغ البطاقات أكبر من الإجمالي');
    if (_remaining > 0) return tr('المتبقي {0}', [formatSar(_remaining)]);
    for (final t in widget.tenders) {
      if (t.requiresRef && _val(t) > 0 && _ref[t]!.text.trim().isEmpty) return tr('أدخل رقم العملية لـ {0}', [t.label]);
    }
    if (widget.tenders.every((t) => _val(t) == 0)) return tr('أدخل المبالغ');
    return null;
  }

  void _fill(Tender t) {
    final rest = widget.total - widget.tenders.where((x) => x != t).fold<int>(0, (s, x) => s + _val(x));
    setState(() => _amount[t]!.text = _fmt(rest < 0 ? 0 : rest));
  }

  void _done() {
    final now = DateTime.now().toUtc().toIso8601String();
    // النقد المحتسب = الإجمالي − البطاقات، والزيادة باقٍ يُعاد للعميل
    var cashLeft = widget.total - _nonCash;
    final out = <Map<String, dynamic>>[];
    for (final t in widget.tenders) {
      final v = _val(t);
      if (v <= 0) continue;
      if (t.isCash) {
        final applied = v < cashLeft ? v : cashLeft;
        cashLeft -= applied;
        if (applied > 0) out.add(t.payment(widget.newId(), applied, now, tendered: v));
      } else {
        out.add(t.payment(widget.newId(), v, now, reference: _ref[t]!.text));
      }
    }
    Navigator.pop(context, out);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final problem = _problem;
    return AlertDialog(
      title: Text(tr('الدفع — {0}', [formatSar(widget.total)])),
      content: SizedBox(
        width: 420,
        child: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            for (final t in widget.tenders)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: Column(children: [
                  Row(children: [
                    SizedBox(width: 110, child: Text(t.label, style: const TextStyle(fontWeight: FontWeight.w600))),
                    Expanded(
                      child: TextField(
                        controller: _amount[t],
                        keyboardType: const TextInputType.numberWithOptions(decimal: true),
                        textDirection: TextDirection.ltr,
                        decoration: InputDecoration(
                          isDense: true,
                          border: const OutlineInputBorder(),
                          hintText: '0.00',
                          helperText: t.isCash ? tr('المستلم من العميل') : null,
                        ),
                        onChanged: (_) => setState(() {}),
                      ),
                    ),
                    const SizedBox(width: 6),
                    TextButton(onPressed: () => _fill(t), child: Text(tr('الباقي'))),
                  ]),
                  if (t.requiresRef && _val(t) > 0)
                    Padding(
                      padding: const EdgeInsetsDirectional.only(start: 110, top: 6),
                      child: TextField(
                        controller: _ref[t],
                        textDirection: TextDirection.ltr,
                        decoration: InputDecoration(isDense: true, border: OutlineInputBorder(), labelText: tr('رقم العملية')),
                        onChanged: (_) => setState(() {}),
                      ),
                    ),
                ]),
              ),
            const Divider(),
            Row(children: [
              Text(_change > 0 ? tr('الباقي للعميل') : tr('المتبقي'), style: theme.textTheme.titleMedium),
              const Spacer(),
              Text(
                formatSar(_change > 0 ? _change : (_remaining > 0 ? _remaining : 0)),
                style: theme.textTheme.titleLarge?.copyWith(
                  fontWeight: FontWeight.bold,
                  color: _change > 0 ? Colors.green.shade700 : (_remaining > 0 ? theme.colorScheme.error : null),
                ),
              ),
            ]),
            if (problem != null && _remaining <= 0)
              Align(alignment: AlignmentDirectional.centerStart, child: Text(problem, style: TextStyle(color: theme.colorScheme.error))),
          ]),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('إلغاء'))),
        FilledButton(onPressed: problem == null ? _done : null, child: Text(tr('تأكيد الدفع'))),
      ],
    );
  }
}

class _CashMoveDialog extends StatefulWidget {
  const _CashMoveDialog({required this.available});
  /// النقد المتوقع في الدرج الآن (لا يُخرج أكثر منه)
  final int available;

  @override
  State<_CashMoveDialog> createState() => _CashMoveDialogState();
}

class _CashMoveDialogState extends State<_CashMoveDialog> {
  String _type = 'OUT';
  String _reason = 'BANK_DEPOSIT';
  final _amount = TextEditingController();
  final _ref = TextEditingController();
  final _note = TextEditingController();

  @override
  void dispose() {
    _amount.dispose();
    _ref.dispose();
    _note.dispose();
    super.dispose();
  }

  int get _value => ((double.tryParse(_amount.text.replaceAll(',', '.').trim()) ?? 0) * 100).round();

  String? get _problem {
    if (_value <= 0) return tr('أدخل المبلغ');
    if (_type == 'OUT' && _value > widget.available) return tr('أكبر من النقد المتوقع في الدرج ({0})', [formatSar(widget.available)]);
    if (_reason.startsWith('OTHER') && _note.text.trim().isEmpty) return tr('اكتب سبب الحركة في الملاحظة');
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final reasons = _type == 'OUT' ? cashOutReasons : cashInReasons;
    final problem = _problem;
    return AlertDialog(
      title: Text(tr('حركة نقد في الدرج')),
      content: SizedBox(
        width: 420,
        child: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            SegmentedButton<String>(
              showSelectedIcon: false,
              segments: [
                ButtonSegment(value: 'OUT', icon: Icon(Icons.north_east), label: Text(tr('إخراج من الدرج'))),
                ButtonSegment(value: 'IN', icon: Icon(Icons.south_west), label: Text(tr('إدخال للدرج'))),
              ],
              selected: {_type},
              onSelectionChanged: (s) => setState(() {
                _type = s.first;
                _reason = _type == 'OUT' ? 'BANK_DEPOSIT' : 'FLOAT_IN';
              }),
            ),
            const SizedBox(height: 12),
            Wrap(spacing: 8, runSpacing: 8, children: [
              for (final e in reasons.entries)
                ChoiceChip(label: Text(tr(e.value)), selected: _reason == e.key, onSelected: (_) => setState(() => _reason = e.key)),
            ]),
            const SizedBox(height: 12),
            TextField(
              controller: _amount,
              autofocus: true,
              keyboardType: const TextInputType.numberWithOptions(decimal: true),
              textDirection: TextDirection.ltr,
              decoration: InputDecoration(
                labelText: tr('المبلغ (ريال)'),
                border: const OutlineInputBorder(),
                helperText: tr('المتوقع في الدرج الآن: {0}', [formatSar(widget.available)]),
              ),
              onChanged: (_) => setState(() {}),
            ),
            const SizedBox(height: 10),
            if (_reason != 'FLOAT_IN') ...[
              TextField(
                controller: _ref,
                textDirection: TextDirection.ltr,
                decoration: InputDecoration(
                  labelText: _reason == 'BANK_DEPOSIT' ? tr('رقم إيصال الإيداع') : tr('رقم الفاتورة أو الإيصال (اختياري)'),
                  border: const OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 10),
            ],
            TextField(
              controller: _note,
              decoration: InputDecoration(
                labelText: _reason.startsWith('OTHER') ? tr('السبب *') : tr('ملاحظة (اختياري)'),
                hintText: _reason == 'PETTY_EXPENSE' ? tr('مثل: شراء ثلج، أدوات تنظيف') : null,
                border: const OutlineInputBorder(),
              ),
              onChanged: (_) => setState(() {}),
            ),
            if (problem != null && _value > 0) ...[
              const SizedBox(height: 8),
              Text(problem, style: TextStyle(color: Theme.of(context).colorScheme.error)),
            ],
          ]),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('إلغاء'))),
        FilledButton(
          onPressed: problem != null
              ? null
              : () => Navigator.pop(context, <String, dynamic>{
                    'type': _type,
                    'reason': _reason,
                    'amount': _value,
                    if (_ref.text.trim().isNotEmpty) 'reference': _ref.text.trim(),
                    if (_note.text.trim().isNotEmpty) 'note': _note.text.trim(),
                  }),
          child: Text(_type == 'OUT' ? tr('إخراج') : tr('إدخال')),
        ),
      ],
    );
  }
}
