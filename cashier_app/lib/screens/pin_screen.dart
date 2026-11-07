import 'dart:convert';
import 'dart:math' as math;

import 'package:crypto/crypto.dart';
import 'package:flutter/material.dart';
import 'package:uuid/uuid.dart';

import '../models/menu.dart';
import '../sync/sync_service.dart';
import 'sales_screen.dart';

/// دخول الموظف برمز PIN — يعمل بدون إنترنت من نسخة المستخدمين المحفوظة محليًا.
class PinScreen extends StatefulWidget {
  const PinScreen({super.key, required this.sync});
  final SyncService sync;

  @override
  State<PinScreen> createState() => _PinScreenState();
}

class _PinScreenState extends State<PinScreen> {
  String _pin = '';
  String? _error;

  // إعادة الرسم عند وصول المنيو أو الشعار من الخادم
  void _refresh() => setState(() {});

  @override
  void initState() {
    super.initState();
    widget.sync.addListener(_refresh);
  }

  @override
  void dispose() {
    widget.sync.removeListener(_refresh);
    super.dispose();
  }

  void _tap(String d) {
    if (_pin.length >= 6) return;
    setState(() {
      _pin += d;
      _error = null;
    });
  }

  Future<void> _submit() async {
    final users = widget.sync.menu?.users ?? const <StaffUser>[];
    final hash = sha256.convert(utf8.encode(_pin)).toString();
    StaffUser? user;
    for (final u in users) {
      if (u.pinHash == hash) user = u;
    }
    if (user == null) {
      setState(() {
        _pin = '';
        _error = users.isEmpty ? 'لم يُحمَّل المنيو بعد — تحقق من الاتصال' : 'رمز غير صحيح';
      });
      return;
    }
    final StaffUser staff = user;
    final openingCash = await _askOpeningCash();
    if (openingCash == null || !mounted) return;

    final Map<String, dynamic> shift = {
      'id': const Uuid().v4(),
      'userId': staff.id,
      'openedAt': DateTime.now().toUtc().toIso8601String(),
      'openingCash': openingCash,
    };
    await widget.sync.db.saveShift(shift);
    if (!mounted) return;
    setState(() => _pin = '');
    await Navigator.of(context).push(MaterialPageRoute(
      builder: (_) => SalesScreen(sync: widget.sync, user: staff, shift: shift),
    ));
  }

  Future<int?> _askOpeningCash() {
    final c = TextEditingController(text: '0');
    return showDialog<int>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('فتح الوردية'),
        content: TextField(
          controller: c,
          keyboardType: TextInputType.number,
          decoration: const InputDecoration(labelText: 'النقد الافتتاحي في الدرج (ريال)'),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('إلغاء')),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, ((double.tryParse(c.text) ?? 0) * 100).round()),
            child: const Text('فتح'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    Widget key(String label, VoidCallback onTap) => Padding(
          padding: const EdgeInsets.all(6),
          child: SizedBox(
            width: 84,
            height: 72,
            child: FilledButton.tonal(
              onPressed: onTap,
              child: Text(label, style: const TextStyle(fontSize: 26)),
            ),
          ),
        );

    return Scaffold(
      body: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (widget.sync.logo != null) ...[
              Image.memory(widget.sync.logo!, height: 96, fit: BoxFit.contain),
              const SizedBox(height: 12),
            ] else if (widget.sync.menu != null) ...[
              Text(widget.sync.menu!.store.companyName, style: Theme.of(context).textTheme.headlineMedium),
              const SizedBox(height: 12),
            ],
            Text('أدخل رمز الدخول', style: Theme.of(context).textTheme.headlineSmall),
            const SizedBox(height: 16),
            Text('●' * _pin.length + '○' * math.max(0, 4 - _pin.length),
                style: const TextStyle(fontSize: 32, letterSpacing: 8)),
            if (_error != null) ...[
              const SizedBox(height: 8),
              Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
            ],
            const SizedBox(height: 16),
            // الأرقام تُعرض من اليسار لليمين كما في لوحات الأرقام المعتادة
            Directionality(
              textDirection: TextDirection.ltr,
              child: Column(children: [
                for (final row in const [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9']])
                  Row(mainAxisSize: MainAxisSize.min, children: [for (final d in row) key(d, () => _tap(d))]),
                Row(mainAxisSize: MainAxisSize.min, children: [
                  key('⌫', () => setState(() => _pin = _pin.isEmpty ? '' : _pin.substring(0, _pin.length - 1))),
                  key('0', () => _tap('0')),
                  key('✓', _submit),
                ]),
              ]),
            ),
          ],
        ),
      ),
    );
  }
}
