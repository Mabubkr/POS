import 'package:flutter/material.dart';

import '../data/local_db.dart';
import '../printing/escpos.dart';
import '../printing/receipt.dart';

/// إعداد طابعة الفواتير (طابعة حرارية متصلة بالشبكة)
class PrinterSettingsDialog extends StatefulWidget {
  const PrinterSettingsDialog({super.key, required this.db, required this.settings});
  final LocalDb db;
  final PrinterSettings settings;

  @override
  State<PrinterSettingsDialog> createState() => _PrinterSettingsDialogState();
}

class _PrinterSettingsDialogState extends State<PrinterSettingsDialog> {
  late final _host = TextEditingController(text: widget.settings.host ?? '');
  late final _port = TextEditingController(text: '${widget.settings.port}');
  late int _width = widget.settings.widthDots;
  late bool _auto = widget.settings.autoPrint;
  String? _status;

  PrinterSettings get _current => PrinterSettings(
        host: _host.text.trim(),
        port: int.tryParse(_port.text) ?? 9100,
        widthDots: _width,
        autoPrint: _auto,
      );

  Future<void> _test() async {
    final s = _current;
    if (!s.configured) return;
    setState(() => _status = 'جارٍ الاتصال…');
    try {
      await EscPosPrinter(s.host!, port: s.port).printTest();
      setState(() => _status = 'نجح الاتصال — تحقق من الورقة المطبوعة');
    } catch (e) {
      setState(() => _status = 'فشل الاتصال: $e');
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
      title: const Text('إعدادات الطابعة'),
      content: SizedBox(
        width: 380,
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          TextField(
            controller: _host,
            decoration: const InputDecoration(labelText: 'عنوان IP للطابعة', hintText: '192.168.1.100'),
          ),
          TextField(
            controller: _port,
            keyboardType: TextInputType.number,
            decoration: const InputDecoration(labelText: 'المنفذ'),
          ),
          const SizedBox(height: 12),
          SegmentedButton<int>(
            segments: const [
              ButtonSegment(value: 576, label: Text('ورق 80 مم')),
              ButtonSegment(value: 384, label: Text('ورق 58 مم')),
            ],
            selected: {_width},
            onSelectionChanged: (s) => setState(() => _width = s.first),
          ),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: const Text('طباعة تلقائية بعد الدفع'),
            value: _auto,
            onChanged: (v) => setState(() => _auto = v),
          ),
          if (_status != null) Text(_status!),
        ]),
      ),
      actions: [
        TextButton(onPressed: _test, child: const Text('طباعة اختبار')),
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('إلغاء')),
        FilledButton(onPressed: _save, child: const Text('حفظ')),
      ],
    );
  }
}
