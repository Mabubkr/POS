part of '../sales_screen.dart';

// نوافذ الدفع: تقسيم الدفع بين وسائل الدفع، وحركات النقد في الدرج.

class _PayDialog extends StatefulWidget {
  const _PayDialog({required this.total, required this.tenders, required this.newId, this.terminal});
  final int total;
  final List<Tender> tenders;
  final String Function() newId;
  /// جهاز الشبكة المربوط: البطاقات تُرسل له بدل إدخال رقم العملية يدويًا
  final PaymentTerminal? terminal;

  @override
  State<_PayDialog> createState() => _PayDialogState();
}

class _PayDialogState extends State<_PayDialog> {
  late final _amount = {for (final t in widget.tenders) t: TextEditingController()};
  late final _ref = {for (final t in widget.tenders) t: TextEditingController()};
  /// معرّف دفعة كل طريقة: يُرسل للجهاز فلا تُخصم الدفعة مرتين عند إعادة الإرسال
  late final _payId = {for (final t in widget.tenders) t: widget.newId()};
  /// عمليات الجهاز المعتمدة: المبلغ مقفل، ورقم العملية منها
  final _approved = <Tender, TerminalResult>{};
  /// آخر رسالة من الجهاز لكل طريقة (رفض، مهلة…)
  final _termMsg = <Tender, String>{};
  /// الطريقة التي تنتظر الجهاز الآن
  Tender? _sending;
  bool _voiding = false;

  bool _viaTerminal(Tender t) => widget.terminal != null && t.kind == 'CARD';

  @override
  void initState() {
    super.initState();
    // طريقة واحدة (تطلب رقم العملية): المبلغ كامل جاهز
    if (widget.tenders.length == 1) {
      final t = widget.tenders.first;
      _amount[t]!.text = _fmt(widget.total);
      // ضغطة البطاقة مع جهاز مربوط: يُرسل المبلغ للجهاز مباشرة
      if (_viaTerminal(t)) WidgetsBinding.instance.addPostFrameCallback((_) => _send(t));
    }
  }

  Future<void> _send(Tender t) async {
    final term = widget.terminal!;
    final v = _val(t);
    if (v <= 0 || _sending != null || !mounted) return;
    setState(() {
      _sending = t;
      _termMsg.remove(t);
    });
    final r = await term.sale(TerminalRequest(amount: v, currency: activeCountry.currency, paymentId: _payId[t]!));
    if (!mounted) {
      // النافذة أُغلقت أثناء الانتظار: لا تبقى عملية معتمدة بلا طلب
      if (r.approved) await term.voidSale(r);
      return;
    }
    setState(() {
      _sending = null;
      if (r.approved) {
        _approved[t] = r;
        _ref[t]!.text = r.reference ?? '';
      } else {
        _termMsg[t] = switch (r.status) {
          TerminalStatus.declined => tr('مرفوضة: {0}', [r.message ?? '']),
          TerminalStatus.cancelled => tr('أُلغيت على الجهاز'),
          TerminalStatus.timeout => tr('لم يرد الجهاز — تحقق من شاشته قبل إعادة الإرسال'),
          _ => tr('تعذّر الاتصال بالجهاز: {0}', [r.message ?? '']),
        };
      }
    });
  }

  /// إلغاء الدفع بعد عمليات معتمدة: تُعكس على الجهاز أولًا
  Future<void> _cancel() async {
    if (_sending != null) {
      await widget.terminal!.cancel();
      return;
    }
    if (_approved.isEmpty) {
      Navigator.pop(context);
      return;
    }
    final ok = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: Text(tr('إلغاء الدفع')),
        content: Text(tr('خُصم من بطاقة العميل {0}. يُلغى الخصم على الجهاز ثم تُغلق النافذة.', [formatSar(_approved.values.fold<int>(0, (s, r) => s + r.amount))])),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: Text(tr('رجوع'))),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: Text(tr('إلغاء الخصم'))),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    setState(() => _voiding = true);
    for (final e in _approved.entries.toList()) {
      final r = await widget.terminal!.voidSale(e.value);
      if (!mounted) return;
      if (!r.approved) {
        setState(() {
          _voiding = false;
          _termMsg[e.key] = tr('تعذّر إلغاء الخصم: {0}', [r.message ?? '']);
        });
        return;
      }
      setState(() {
        _approved.remove(e.key);
        _ref[e.key]!.clear();
        _payId[e.key] = widget.newId();
      });
    }
    if (mounted) Navigator.pop(context);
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
      if (_viaTerminal(t)) {
        if (_val(t) > 0 && !_approved.containsKey(t)) return tr('أرسل مبلغ {0} لجهاز الشبكة', [t.label]);
        continue;
      }
      if (t.requiresRef && _val(t) > 0 && _ref[t]!.text.trim().isEmpty) return tr('أدخل رقم العملية لـ {0}', [t.label]);
    }
    if (_sending != null) return tr('بانتظار الجهاز…');
    if (widget.tenders.every((t) => _val(t) == 0)) return tr('أدخل المبالغ');
    return null;
  }

  void _fill(Tender t) {
    if (_approved.containsKey(t)) return;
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
      } else if (_approved[t] case final r?) {
        // المبلغ المعتمد على الجهاز، ومعرّف الدفعة نفسه الذي أُرسل له
        out.add(t.payment(_payId[t]!, r.amount, now, reference: r.reference));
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
    // خصم معتمد أو عملية جارية: لا تُغلق النافذة برجوع أو نقرة خارجها (الإلغاء يعكس الخصم أولًا)
    return PopScope(
      canPop: _approved.isEmpty && _sending == null,
      child: AlertDialog(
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
                        readOnly: _approved.containsKey(t) || _sending == t,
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
                  if (_viaTerminal(t) && (_val(t) > 0 || _approved.containsKey(t)))
                    Padding(
                      padding: const EdgeInsetsDirectional.only(start: 110, top: 6),
                      child: _terminalRow(t, theme),
                    )
                  else if (t.requiresRef && _val(t) > 0)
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
        TextButton(onPressed: _voiding ? null : _cancel, child: Text(_sending != null ? tr('إلغاء العملية') : tr('إلغاء'))),
        FilledButton(onPressed: problem == null && !_voiding ? _done : null, child: Text(tr('تأكيد الدفع'))),
      ],
    ),
    );
  }

  /// حالة الجهاز لطريقة بطاقة: إرسال، انتظار، معتمدة، أو سبب الرفض
  Widget _terminalRow(Tender t, ThemeData theme) {
    final ok = _approved[t];
    if (ok != null) {
      return Row(children: [
        Icon(Icons.check_circle, color: Colors.green.shade700, size: 20),
        const SizedBox(width: 6),
        Expanded(
          child: Text(
            tr('معتمدة {0} · رقم العملية {1}', [ok.maskedPan ?? ok.scheme ?? '', ok.reference ?? '']),
            style: TextStyle(color: Colors.green.shade800),
          ),
        ),
      ]);
    }
    if (_sending == t) {
      return Row(children: [
        const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
        const SizedBox(width: 8),
        Expanded(child: Text(tr('بانتظار العميل على جهاز الشبكة…'))),
      ]);
    }
    final msg = _termMsg[t];
    return Row(children: [
      FilledButton.tonalIcon(
        onPressed: _sending == null ? () => _send(t) : null,
        icon: const Icon(Icons.contactless),
        label: Text(msg == null ? tr('إرسال للجهاز') : tr('إعادة الإرسال')),
      ),
      if (msg != null) ...[
        const SizedBox(width: 8),
        Expanded(child: Text(msg, style: TextStyle(color: theme.colorScheme.error))),
      ],
    ]);
  }
}

class _CashMoveDialog extends StatefulWidget {
  const _CashMoveDialog({required this.available, this.blind = false});
  /// النقد المتوقع في الدرج الآن (لا يُخرج أكثر منه)
  final int available;
  /// العدّ الأعمى: المتوقع لا يُعرض للكاشير قبل إغلاق الوردية
  final bool blind;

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
    if (_type == 'OUT' && _value > widget.available) {
      return widget.blind ? tr('أكبر من النقد المتوقع في الدرج') : tr('أكبر من النقد المتوقع في الدرج ({0})', [formatSar(widget.available)]);
    }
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
                helperText: widget.blind ? null : tr('المتوقع في الدرج الآن: {0}', [formatSar(widget.available)]),
              ),
              onChanged: (_) => setState(() {}),
            ),
            const SizedBox(height: 10),
            if (_reason != 'FLOAT_IN') ...[
              TextField(
                controller: _ref,
                // حدود الخادم نفسها: حقل أطول كان يرفض دفعة المزامنة كلها
                maxLength: 60,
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
              maxLength: 200,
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
