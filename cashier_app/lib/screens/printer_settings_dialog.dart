import 'package:flutter/material.dart';

import '../data/local_db.dart';
import '../printing/escpos.dart';
import '../printing/receipt.dart';
import '../core/i18n.dart';

/// إعداد طابعة الفواتير (طابعة حرارية متصلة بالشبكة)
class PrinterSettingsDialog extends StatefulWidget {
  const PrinterSettingsDialog({super.key, required this.db, required this.settings, this.stations = const []});
  final LocalDb db;
  final PrinterSettings settings;
  /// أقسام المطبخ المعرّفة في المنيو
  final List<String> stations;

  @override
  State<PrinterSettingsDialog> createState() => _PrinterSettingsDialogState();
}

class _PrinterSettingsDialogState extends State<PrinterSettingsDialog> {
  late final _host = TextEditingController(text: widget.settings.host ?? '');
  late final _port = TextEditingController(text: '${widget.settings.port}');
  late int _width = widget.settings.widthDots;
  late bool _auto = widget.settings.autoPrint;
  String? _status;
  /// قسم ← حقل عنوان طابعته. '' = الأصناف بلا قسم
  late final Map<String, TextEditingController> _kitchen = {
    for (final st in {...widget.stations, ...widget.settings.kitchen.keys.where((k) => k.isNotEmpty), ''})
      st: TextEditingController(text: widget.settings.kitchen[st] ?? ''),
  };

  PrinterSettings get _current => PrinterSettings(
        host: _host.text.trim(),
        port: int.tryParse(_port.text) ?? 9100,
        widthDots: _width,
        autoPrint: _auto,
        kitchen: {for (final e in _kitchen.entries) e.key: e.value.text.trim()},
      );

  Future<void> _testKitchen(String station) async {
    final v = _kitchen[station]!.text.trim();
    if (v.isEmpty) return;
    final parts = v.split(':');
    setState(() => _status = tr('جارٍ الاتصال…'));
    try {
      await EscPosPrinter(parts.first, port: parts.length > 1 ? int.tryParse(parts[1]) ?? 9100 : 9100).printTest();
      setState(() => _status = tr('نجح الاتصال — تحقق من الورقة المطبوعة'));
    } catch (e) {
      setState(() => _status = tr('فشل الاتصال: {0}', [e]));
    }
  }

  Future<void> _test() async {
    final s = _current;
    if (!s.configured) return;
    setState(() => _status = tr('جارٍ الاتصال…'));
    try {
      await EscPosPrinter(s.host!, port: s.port).printTest();
      setState(() => _status = tr('نجح الاتصال — تحقق من الورقة المطبوعة'));
    } catch (e) {
      setState(() => _status = tr('فشل الاتصال: {0}', [e]));
    }
  }

  Future<void> _save() async {
    final s = _current;
    await s.save(widget.db);
    if (mounted) Navigator.pop(context, s);
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(tr('إعدادات الطابعة')),
      content: SizedBox(
        width: 420,
        child: SingleChildScrollView(child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(tr('طابعة الفواتير'), style: Theme.of(context).textTheme.titleSmall),
          TextField(
            controller: _host,
            decoration: InputDecoration(labelText: tr('عنوان IP للطابعة'), hintText: '192.168.1.100'),
          ),
          TextField(
            controller: _port,
            keyboardType: TextInputType.number,
            decoration: InputDecoration(labelText: tr('المنفذ')),
          ),
          const SizedBox(height: 12),
          SegmentedButton<int>(
            segments: [
              ButtonSegment(value: 576, label: Text(tr('ورق 80 مم'))),
              ButtonSegment(value: 384, label: Text(tr('ورق 58 مم'))),
            ],
            selected: {_width},
            onSelectionChanged: (s) => setState(() => _width = s.first),
          ),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(tr('طباعة تلقائية بعد الدفع')),
            value: _auto,
            onChanged: (v) => setState(() => _auto = v),
          ),
          const Divider(height: 24),
          Text(tr('طابعات المطبخ'), style: Theme.of(context).textTheme.titleSmall),
          Text(
            tr('عند تعليق الطلب أو الدفع تُطبع تذكرة بلا أسعار لكل قسم على طابعته. اترك الحقل فارغًا إن لم يكن للقسم طابعة. أقسام المطبخ تُحدد لكل صنف من لوحة التحكم.'),
            style: Theme.of(context).textTheme.bodySmall,
          ),
          for (final e in _kitchen.entries)
            Row(children: [
              Expanded(
                child: TextField(
                  controller: e.value,
                  decoration: InputDecoration(
                    labelText: e.key.isEmpty ? tr('أصناف بلا قسم مطبخ') : e.key,
                    hintText: '192.168.1.101',
                  ),
                ),
              ),
              IconButton(
                tooltip: tr('طباعة اختبار'),
                icon: const Icon(Icons.print_outlined),
                onPressed: () => _testKitchen(e.key),
              ),
            ]),
          if (_status != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_status!)),
        ])),
      ),
      actions: [
        TextButton(onPressed: _test, child: Text(tr('طباعة اختبار'))),
        TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('إلغاء'))),
        FilledButton(onPressed: _save, child: Text(tr('حفظ'))),
      ],
    );
  }
}
