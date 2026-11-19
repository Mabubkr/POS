import 'package:flutter/material.dart';

import '../core/i18n.dart';
import '../data/local_db.dart';
import '../payments/terminal.dart';

/// ربط جهاز الشبكة (مدى) بهذا الكاشير
class TerminalSettingsDialog extends StatefulWidget {
  const TerminalSettingsDialog({super.key, required this.db, required this.settings});
  final LocalDb db;
  final TerminalSettings settings;

  @override
  State<TerminalSettingsDialog> createState() => _TerminalSettingsDialogState();
}

class _TerminalSettingsDialogState extends State<TerminalSettingsDialog> {
  late TerminalType _type = widget.settings.type;
  late SimOutcome _outcome = widget.settings.simOutcome;

  Future<void> _save() async {
    final s = TerminalSettings(type: _type, simOutcome: _outcome);
    await s.save(widget.db);
    if (mounted) Navigator.pop(context, s);
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(tr('جهاز الشبكة')),
      content: SizedBox(
        width: 420,
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          SegmentedButton<TerminalType>(
            segments: [
              ButtonSegment(value: TerminalType.none, label: Text(tr('بلا ربط'))),
              ButtonSegment(value: TerminalType.simulator, label: Text(tr('جهاز تجريبي'))),
            ],
            selected: {_type},
            onSelectionChanged: (s) => setState(() => _type = s.first),
          ),
          const SizedBox(height: 6),
          Text(
            _type == TerminalType.none
                ? tr('يُدخل الكاشير رقم العملية من إيصال الجهاز')
                : tr('للتدريب والتجربة: لا يخصم مبالغ حقيقية'),
          ),
          if (_type == TerminalType.simulator) ...[
            const SizedBox(height: 8),
            Text(tr('نتيجة العمليات في المحاكاة')),
            const SizedBox(height: 6),
            SegmentedButton<SimOutcome>(
              segments: [
                ButtonSegment(value: SimOutcome.approve, label: Text(tr('موافقة'))),
                ButtonSegment(value: SimOutcome.decline, label: Text(tr('رفض'))),
                ButtonSegment(value: SimOutcome.timeout, label: Text(tr('لا رد'))),
              ],
              selected: {_outcome},
              onSelectionChanged: (s) => setState(() => _outcome = s.first),
            ),
          ],
          const SizedBox(height: 12),
          Text(
            tr('أجهزة جيديا ونيوليب تُضاف هنا بعد استلام وثائق الربط من المزوّد.'),
            style: Theme.of(context).textTheme.bodySmall,
          ),
        ]),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('إلغاء'))),
        FilledButton(onPressed: _save, child: Text(tr('حفظ'))),
      ],
    );
  }
}
