import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/i18n.dart';
import '../core/permissions.dart';
import '../data/api_client.dart';
import '../models/menu.dart';
import '../sync/sync_service.dart';

/// حالة ربط هذا الجهاز بالهيئة، كما يعيدها الخادم
class ZatcaState {
  ZatcaState(this.j);
  final Map<String, dynamic> j;
  bool get enabled => j['enabled'] == true;
  String get status => (j['status'] as String?) ?? 'NONE';
  bool get linked => status == 'ACTIVE';
  DateTime? get expiresAt => j['expiresAt'] == null ? null : DateTime.tryParse(j['expiresAt'] as String)?.toLocal();
  DateTime? get onboardedAt => j['onboardedAt'] == null ? null : DateTime.tryParse(j['onboardedAt'] as String)?.toLocal();
  String? get lastError => j['lastError'] as String?;
}

String _d(DateTime d) => '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

/// ربط الجهاز بهيئة الزكاة (فاتورة) من الكاشير: يُدخل المسؤول رمز OTP ورمزه السري.
class ZatcaLinkDialog extends StatefulWidget {
  const ZatcaLinkDialog({super.key, required this.sync, required this.initial});
  final SyncService sync;
  final ZatcaState? initial;

  @override
  State<ZatcaLinkDialog> createState() => _ZatcaLinkDialogState();
}

class _ZatcaLinkDialogState extends State<ZatcaLinkDialog> {
  final _otp = TextEditingController();
  final _pin = TextEditingController();
  ZatcaState? _state;
  bool _loading = true;
  bool _busy = false;
  bool _relink = false;
  String? _offline;
  String? _error;
  bool _done = false;

  @override
  void initState() {
    super.initState();
    _state = widget.initial;
    _refresh();
  }

  @override
  void dispose() {
    _otp.dispose();
    _pin.dispose();
    super.dispose();
  }

  Future<void> _refresh() async {
    try {
      final j = await widget.sync.api.zatcaStatus();
      if (!mounted) return;
      setState(() {
        _state = ZatcaState(j);
        _offline = null;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _offline = tr('يلزم اتصال بالإنترنت لإتمام الربط');
        _loading = false;
      });
    }
  }

  /// المستخدم الذي يطابق الرمز السري وله صلاحية الربط (على الجهاز نفسه)
  StaffUser? _authorizedUser() {
    final hash = sha256.convert(utf8.encode(_pin.text)).toString();
    for (final u in widget.sync.menu?.users ?? const <StaffUser>[]) {
      if (u.pinHash == hash) return u;
    }
    return null;
  }

  Future<void> _submit() async {
    final otp = _otp.text.trim();
    if (!RegExp(r'^\d{6}$').hasMatch(otp)) {
      setState(() => _error = tr('رمز OTP من 6 أرقام'));
      return;
    }
    final u = _authorizedUser();
    if (u == null) {
      setState(() => _error = tr('رمز غير صحيح'));
      _pin.clear();
      return;
    }
    if (!u.can(Perm.zatcaManage)) {
      setState(() => _error = tr('{0} لا يملك صلاحية هذه العملية', [u.name]));
      _pin.clear();
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final r = await widget.sync.api.zatcaOnboard(userId: u.id, pin: _pin.text, otp: otp);
      if (!mounted) return;
      if (r['status'] == 'ACTIVE') {
        await _refresh();
        if (!mounted) return;
        setState(() {
          _busy = false;
          _done = true;
          _relink = false;
        });
      } else {
        setState(() {
          _busy = false;
          _error = (r['error'] as String?) ?? tr('تعذّر الربط — تأكد من الرمز وحاول مرة أخرى');
        });
      }
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = e.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = tr('تعذّر الاتصال بالخادم — تحقق من الإنترنت وحاول مرة أخرى');
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = _state;
    final linked = s?.linked == true && !_relink;
    final green = Colors.green.shade700;
    return AlertDialog(
      icon: Icon(linked ? Icons.verified : Icons.shield_outlined, size: 40, color: linked ? green : null),
      title: Text(linked ? tr('الجهاز مربوط بالهيئة') : tr('ربط الجهاز بالهيئة (فاتورة)')),
      content: SizedBox(
        width: 400,
        child: _loading && s == null
            ? const Padding(padding: EdgeInsets.all(24), child: Center(child: CircularProgressIndicator()))
            : s == null
                ? Text(_offline ?? '')
                : linked
                    ? _linkedBody(s, green)
                    : _formBody(s),
      ),
      actions: [
        if (linked)
          TextButton(onPressed: () => setState(() => _relink = true), child: Text(tr('إعادة الربط')))
        else if (!_busy && s != null && s.enabled)
          FilledButton.icon(icon: const Icon(Icons.link), onPressed: _submit, label: Text(tr('ربط الجهاز'))),
        TextButton(onPressed: _busy ? null : () => Navigator.pop(context, true), child: Text(tr('إغلاق'))),
      ],
    );
  }

  Widget _linkedBody(ZatcaState s, Color green) {
    return Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
      if (_done)
        Container(
          padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(color: green.withValues(alpha: .1), borderRadius: BorderRadius.circular(8)),
          child: Row(children: [
            Icon(Icons.check_circle, color: green),
            const SizedBox(width: 8),
            Expanded(child: Text(tr('تم الربط بنجاح — الفواتير تُرسل للهيئة تلقائيًا'), style: TextStyle(color: green, fontWeight: FontWeight.w600))),
          ]),
        )
      else
        Text(tr('الفواتير تُوقَّع وتُرسل للهيئة تلقائيًا.')),
      const SizedBox(height: 12),
      if (s.onboardedAt != null) Text(tr('تاريخ الربط: {0}', [_d(s.onboardedAt!)])),
      if (s.expiresAt != null) Text(tr('الشهادة صالحة حتى: {0}', [_d(s.expiresAt!)])),
    ]);
  }

  Widget _formBody(ZatcaState s) {
    if (!s.enabled) {
      return Text(tr('الربط بالرمز من الكاشير غير مفعّل لهذه المنشأة. يتم الربط من لوحة التحكم.'));
    }
    if (_busy) {
      return Column(mainAxisSize: MainAxisSize.min, children: [
        const SizedBox(height: 8),
        const LinearProgressIndicator(),
        const SizedBox(height: 16),
        Text(tr('جارٍ الربط مع الهيئة… قد يستغرق حتى دقيقة. لا تغلق هذه النافذة.'), textAlign: TextAlign.center),
      ]);
    }
    return Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
      if (s.status == 'FAILED' && s.lastError != null && _error == null)
        Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: Text(tr('آخر محاولة فشلت: {0}', [s.lastError]), style: TextStyle(color: Theme.of(context).colorScheme.error, fontSize: 12)),
        ),
      Text(tr('١) من بوابة فاتورة أنشئ رمز OTP لهذا الجهاز\n٢) أدخل الرمز ورمزك السري ثم اضغط «ربط الجهاز»'),
          style: Theme.of(context).textTheme.bodySmall),
      const SizedBox(height: 14),
      TextField(
        controller: _otp,
        autofocus: true,
        keyboardType: TextInputType.number,
        inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(6)],
        textAlign: TextAlign.center,
        style: const TextStyle(fontSize: 26, letterSpacing: 10, fontWeight: FontWeight.w600),
        decoration: InputDecoration(labelText: tr('رمز OTP (6 أرقام)'), border: const OutlineInputBorder()),
      ),
      const SizedBox(height: 12),
      TextField(
        controller: _pin,
        obscureText: true,
        keyboardType: TextInputType.number,
        textAlign: TextAlign.center,
        style: const TextStyle(fontSize: 22, letterSpacing: 8),
        decoration: InputDecoration(labelText: tr('رمز المسؤول السري'), border: const OutlineInputBorder()),
        onSubmitted: (_) => _submit(),
      ),
      if (_error != null)
        Padding(
          padding: const EdgeInsets.only(top: 10),
          child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
        ),
      if (_offline != null)
        Padding(padding: const EdgeInsets.only(top: 10), child: Text(_offline!, style: const TextStyle(color: Colors.orange))),
    ]);
  }
}
