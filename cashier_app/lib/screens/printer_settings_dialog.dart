import 'package:flutter/material.dart';

import '../data/local_db.dart';
import '../printing/escpos.dart';
import '../printing/receipt.dart';
import '../core/i18n.dart';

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
        width: 380,
        child: Column(mainAxisSize: MainAxisSize.min, children: [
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
          if (_status != null) Text(_status!),
        ]),
      ),
      actions: [
        TextButton(onPressed: _test, child: Text(tr('طباعة اختبار'))),
        TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('إلغاء'))),
        FilledButton(onPressed: _save, child: Text(tr('حفظ'))),
      ],
    );
  }
}
