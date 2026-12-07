import 'package:flutter/material.dart';

import '../models/menu.dart';
import '../sync/sync_service.dart';
import '../core/i18n.dart';
import 'pin.dart';

/// أسماء الصلاحيات — نفس النصوص المخزّنة في Role.permissions على الخادم
class Perm {
  static const discount = 'orders.discount';
  static const voidOrder = 'orders.void';
  static const refund = 'orders.refund';
  static const shiftReport = 'reports.x';
  static const cashMove = 'shift.cash';
  static const zatcaManage = 'zatca.manage';
  static const supplyRequest = 'supply.request';
  static const supplyReceive = 'supply.receive';
  /// تغيير ربط الجهاز بفرع أو خادم آخر: «الفروع والأجهزة» في لوحة التحكم
  static const deviceRelink = 'org.branches';
}

/// يتحقق أن العملية مسموحة:
/// - إن كان المستخدم الحالي يملك الصلاحية → يُرجعه مباشرة.
/// - وإلا تظهر نافذة "موافقة المشرف" ليُدخل مشرف رمزه على نفس الجهاز.
/// يُرجع الشخص الذي وافق (لتسجيله في الطلب)، أو null إن أُلغيت العملية.
Future<StaffUser?> authorize(
  BuildContext context, {
  required SyncService sync,
  required StaffUser current,
  required String permission,
  required String action,
}) async {
  if (current.can(permission)) return current;
  return showDialog<StaffUser>(
    context: context,
    barrierDismissible: false,
    builder: (_) => _ApprovalDialog(
      menu: sync.menu,
      permission: permission,
      action: action,
    ),
  );
}

/// موافقة مدير بلا مستخدم داخل (من شاشة الدخول): رمز موظف يملك [permission]
Future<StaffUser?> askManager(
  BuildContext context, {
  required SyncService sync,
  required String permission,
  required String action,
}) =>
    showDialog<StaffUser>(
      context: context,
      barrierDismissible: false,
      builder: (_) => _ApprovalDialog(menu: sync.menu, permission: permission, action: action),
    );

class _ApprovalDialog extends StatefulWidget {
  const _ApprovalDialog({required this.menu, required this.permission, required this.action});
  final Menu? menu;
  final String permission;
  final String action;

  @override
  State<_ApprovalDialog> createState() => _ApprovalDialogState();
}

class _ApprovalDialogState extends State<_ApprovalDialog> {
  final _pin = TextEditingController();
  String? _error;

  bool _checking = false;

  Future<void> _submit() async {
    if (_checking) return;
    setState(() => _checking = true);
    final match = await staffByPin(widget.menu, _pin.text);
    if (!mounted) return;
    setState(() => _checking = false);
    if (match == null) {
      setState(() => _error = tr('رمز غير صحيح'));
    } else if (!match.can(widget.permission)) {
      setState(() => _error = tr('{0} لا يملك صلاحية هذه العملية', [match.name]));
    } else {
      Navigator.pop(context, match);
      return;
    }
    _pin.clear();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      icon: const Icon(Icons.admin_panel_settings, size: 36),
      title: Text(tr('موافقة المشرف')),
      content: Column(mainAxisSize: MainAxisSize.min, children: [
        Text(tr('العملية: {0}', [widget.action])),
        const SizedBox(height: 12),
        TextField(
          controller: _pin,
          autofocus: true,
          obscureText: true,
          keyboardType: TextInputType.number,
          textAlign: TextAlign.center,
          style: const TextStyle(fontSize: 24, letterSpacing: 8),
          decoration: InputDecoration(labelText: tr('رمز المشرف'), errorText: _error),
          onSubmitted: (_) => _submit(),
        ),
      ]),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('إلغاء'))),
        FilledButton(onPressed: _submit, child: Text(tr('موافقة'))),
      ],
    );
  }
}
