import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/i18n.dart';
import '../core/permissions.dart';
import '../data/api_client.dart';
import '../models/menu.dart';
import '../core/pin.dart';
import '../sync/sync_service.dart';
import '../zatca/key_store.dart';
import '../zatca/device_signer.dart';
import '../zatca/onboarding.dart';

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
  /// المفتاح الخاص على الجهاز (الربط الجديد) — ومفتاحه العام كما سجّله الخادم
  bool get keyOnDevice => j['keyOnDevice'] == true;
  String? get deviceKey => j['deviceKey'] as String?;
  /// م8: الشهادة منتهية أو تنتهي خلال 30 يومًا (من الخادم) — null إن كانت بعيدة
  Map<String, dynamic>? get _cert => j['certExpiry'] as Map<String, dynamic>?;
  /// expired | urgent | soon
  String? get certLevel => _cert?['level'] as String?;
  int? get certDays => (_cert?['days'] as num?)?.toInt();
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
  /// الجهاز مربوط في الخادم بمفتاح على الجهاز، لكن المفتاح غير موجود هنا (إعادة تثبيت مثلًا)
  bool _keyMissing = false;
  final List<String> _steps = [];

  DeviceKeyVault get _vault => DeviceKeyVault(SecureSecretStore(), widget.sync.api.config.deviceId);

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
      final st = ZatcaState(j);
      var missing = false;
      if (st.linked && st.keyOnDevice && st.deviceKey != null) {
        try {
          missing = !await _vault.matches(base64Decode(st.deviceKey!));
        } catch (_) {
          missing = true;
        }
      }
      if (!mounted) return;
      setState(() {
        _state = st;
        _keyMissing = missing;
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
  Future<StaffUser?> _authorizedUser() => staffByPin(widget.sync.menu, _pin.text);

  Future<void> _submit() async {
    final otp = _otp.text.trim();
    if (!RegExp(r'^\d{6}$').hasMatch(otp)) {
      setState(() => _error = tr('رمز OTP من 6 أرقام'));
      return;
    }
    final u = await _authorizedUser();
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
    // الطلبات قبل الربط يصدر الخادم مستنداتها: يجب أن تصله قبل أن يبدأ الجهاز سلسلته
    await widget.sync.pushNow();
    final waiting = await widget.sync.db.pendingCount();
    if (waiting > 0) {
      setState(() => _error = tr('يوجد {0} عملية لم تُرسل للخادم بعد — تأكد من الاتصال وانتظر المزامنة ثم أعد المحاولة', [waiting]));
      return;
    }
    if (!mounted) return;
    setState(() {
      _busy = true;
      _error = null;
      _steps.clear();
    });
    try {
      final api = widget.sync.api;
      final db = widget.sync.db;
      final flow = DeviceOnboarding(
        start: (b) => api.zatcaOnboardStep('start', b),
        csr: (b) => api.zatcaOnboardStep('csr', b),
        finish: (b) => api.zatcaOnboardStep('finish', b),
        vault: _vault,
        onLinked: (c, icv, pih) async {
          await db.set(certificateKvKey(api.config.deviceId), jsonEncode(c.toJson()));
          await db.set(chainKvKey(api.config.deviceId), jsonEncode(ChainState(icv, pih).toJson()));
        },
      );
      final r = await flow.run(
        userId: u.id,
        pin: _pin.text,
        otp: otp,
        onStep: (s) {
          if (mounted) setState(() => _steps.add(s));
        },
      );
      if (!mounted) return;
      if (r.ok) {
        // من الآن يوقّع الجهاز فواتيره: نقرأ المفتاح والشهادة ونحدّث بيانات المنيو
        await widget.sync.zatcaSigner.reload();
        await widget.sync.pullMenu();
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
          _error = r.error;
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
    final linked = s?.linked == true && !_relink && !_keyMissing;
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
      if (s.keyOnDevice) ...[
        const SizedBox(height: 6),
        Row(children: [
          Icon(Icons.key, size: 16, color: green),
          const SizedBox(width: 6),
          Expanded(child: Text(tr('مفتاح التوقيع محفوظ على هذا الجهاز فقط'), style: TextStyle(color: green, fontSize: 12))),
        ]),
      ],
      const SizedBox(height: 12),
      if (s.onboardedAt != null) Text(tr('تاريخ الربط: {0}', [_d(s.onboardedAt!)])),
      if (s.expiresAt != null) Text(tr('الشهادة صالحة حتى: {0}', [_d(s.expiresAt!)])),
      if (s.certLevel != null) ...[
        const SizedBox(height: 10),
        Container(
          padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(
            color: (s.certLevel == 'soon' ? Colors.orange : Colors.red).withValues(alpha: 0.1),
            borderRadius: BorderRadius.circular(8),
          ),
          child: Row(children: [
            Icon(Icons.warning_amber, color: s.certLevel == 'soon' ? Colors.orange.shade800 : Colors.red.shade700),
            const SizedBox(width: 8),
            Expanded(
              child: Text(s.certLevel == 'expired'
                  ? tr('انتهت الشهادة — الفواتير لا تصل للهيئة. اضغط «إعادة الربط» وأدخل رمز OTP جديدًا من بوابة فاتورة.')
                  : tr('تنتهي الشهادة خلال {0} يوم. اضغط «إعادة الربط» وأدخل رمز OTP جديدًا من بوابة فاتورة قبل انتهائها.', [s.certDays ?? 0])),
            ),
          ]),
        ),
      ],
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
        const SizedBox(height: 14),
        for (var i = 0; i < _steps.length; i++)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 3),
            child: Row(children: [
              i < _steps.length - 1
                  ? Icon(Icons.check_circle, size: 18, color: Colors.green.shade700)
                  : const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
              const SizedBox(width: 10),
              Expanded(child: Text(_steps[i], style: TextStyle(color: i < _steps.length - 1 ? Colors.black54 : null))),
            ]),
          ),
        const SizedBox(height: 12),
        Text(tr('جارٍ الربط مع الهيئة… قد يستغرق حتى دقيقة. لا تغلق هذه النافذة.'),
            textAlign: TextAlign.center, style: Theme.of(context).textTheme.bodySmall),
      ]);
    }
    return Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
      if (_keyMissing && !_relink)
        Container(
          margin: const EdgeInsets.only(bottom: 10),
          padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(color: Colors.orange.withValues(alpha: .12), borderRadius: BorderRadius.circular(8)),
          child: Text(tr('الجهاز مربوط بالهيئة لكن مفتاح التوقيع غير موجود على هذا الجهاز (إعادة تثبيت أو جهاز بديل). أعد الربط برمز OTP جديد.')),
        ),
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
