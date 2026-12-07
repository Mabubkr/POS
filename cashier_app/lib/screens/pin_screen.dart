import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:uuid/uuid.dart';

import '../core/money.dart';
import '../models/menu.dart';
import '../sync/sync_service.dart';
import 'lang_button.dart';
import 'relink.dart';
import 'sales_screen.dart';
import '../core/i18n.dart';
import '../core/pin.dart';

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
  bool _unlinking = false;

  void _refresh() {
    setState(() {});
    // فك الارتباط من اللوحة اكتمل: مسح بيانات الفرع والعودة لشاشة الربط (إن تعذّر يبقى «ربط من جديد»)
    if (widget.sync.unlinked && !_unlinking) {
      _unlinking = true;
      completeUnlink(context, widget.sync).then((done) {
        if (!done && mounted) setState(() => _unlinking = false);
      });
    }
  }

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

  void _back() => setState(() => _pin = _pin.isEmpty ? '' : _pin.substring(0, _pin.length - 1));

  /// لوحة المفاتيح (أرقام الصف العلوي أو اللوحة الرقمية) تعمل كلوحة الشاشة
  KeyEventResult _onKey(FocusNode _, KeyEvent e) {
    if (e is! KeyDownEvent && e is! KeyRepeatEvent) return KeyEventResult.ignored;
    final k = e.logicalKey;
    if (k == LogicalKeyboardKey.backspace) {
      _back();
    } else if (k == LogicalKeyboardKey.enter || k == LogicalKeyboardKey.numpadEnter) {
      if (_pin.isNotEmpty) _submit();
    } else {
      final d = _digitOf(e);
      if (d == null) return KeyEventResult.ignored;
      _tap(d);
    }
    return KeyEventResult.handled;
  }

  static final _digitKeys = <LogicalKeyboardKey, String>{
    for (var i = 0; i < 10; i++) ...{
      [LogicalKeyboardKey.digit0, LogicalKeyboardKey.digit1, LogicalKeyboardKey.digit2, LogicalKeyboardKey.digit3, LogicalKeyboardKey.digit4,
          LogicalKeyboardKey.digit5, LogicalKeyboardKey.digit6, LogicalKeyboardKey.digit7, LogicalKeyboardKey.digit8, LogicalKeyboardKey.digit9][i]: '$i',
      [LogicalKeyboardKey.numpad0, LogicalKeyboardKey.numpad1, LogicalKeyboardKey.numpad2, LogicalKeyboardKey.numpad3, LogicalKeyboardKey.numpad4,
          LogicalKeyboardKey.numpad5, LogicalKeyboardKey.numpad6, LogicalKeyboardKey.numpad7, LogicalKeyboardKey.numpad8, LogicalKeyboardKey.numpad9][i]: '$i',
    },
  };

  /// رقم المفتاح: الصف العلوي أو اللوحة الرقمية، أو حرف رقمي (ومنه العربي الهندي من لوحة مفاتيح عربية)
  static String? _digitOf(KeyEvent e) {
    final byKey = _digitKeys[e.logicalKey];
    if (byKey != null) return byKey;
    final ch = e.character;
    if (ch == null || ch.length != 1) return null;
    const ar = '٠١٢٣٤٥٦٧٨٩';
    if (ar.contains(ch)) return '${ar.indexOf(ch)}';
    return RegExp(r'^[0-9]$').hasMatch(ch) ? ch : null;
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
    final user = await staffByPin(widget.sync.menu, _pin);
    if (!mounted) return;
    if (user == null) {
      setState(() {
        _pin = '';
        _error = users.isEmpty ? tr('لم يُحمَّل المنيو بعد — تحقق من الاتصال') : tr('رمز غير صحيح');
      });
      return;
    }
    final StaffUser staff = user;
    setState(() => _pin = '');

    // وردية واحدة مفتوحة على الجهاز: وردية الموظف نفسه تُستأنف، وورديات غيره تُغلق أولًا
    final open = await widget.sync.db.openShifts();
    final own = open.where((s) => s['userId'] == staff.id).toList();
    final others = open.where((s) => s['userId'] != staff.id).toList();
    for (final s in [...others, ...own.take(own.isEmpty ? 0 : own.length - 1)]) {
      if (!mounted) return;
      if (!await _closeStale(s, users)) return;
    }
    if (own.isNotEmpty) {
      if (!mounted) return;
      await Navigator.of(context).push(MaterialPageRoute(
        builder: (_) => SalesScreen(sync: widget.sync, user: staff, shift: own.last),
      ));
      return;
    }
    // طلب فك الارتباط من اللوحة: لا ورديات جديدة (الوردية المفتوحة تُستأنف لإغلاقها)
    if (widget.sync.unlinkRequested) {
      setState(() => _error = tr('الجهاز قيد فك الارتباط من لوحة التحكم — لا يمكن فتح وردية جديدة'));
      return;
    }
    final openingCash = await _askOpeningCash();
    if (openingCash == null || !mounted) return;

    final Map<String, dynamic> shift = {
      'id': const Uuid().v7(),
      'userId': staff.id,
      'openedAt': DateTime.now().toUtc().toIso8601String(),
      'openingCash': openingCash,
    };
    await widget.sync.db.saveShift(shift);
    if (!mounted) return;
    await Navigator.of(context).push(MaterialPageRoute(
      builder: (_) => SalesScreen(sync: widget.sync, user: staff, shift: shift),
    ));
  }

  /// إغلاق وردية موظف آخر بقيت مفتوحة على الجهاز (بعدّ النقد إن أمكن). false = أُلغي الدخول.
  Future<bool> _closeStale(Map<String, dynamic> s, List<StaffUser> users) async {
    final name = users.where((u) => u.id == s['userId']).map((u) => u.name).firstOrNull ?? 'موظف';
    final expected = await widget.sync.db.expectedCash(s);
    if (!mounted) return false;
    final opened = DateTime.parse(s['openedAt'] as String).toLocal();
    final c = TextEditingController();
    final counted = await showDialog<int?>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => AlertDialog(
        title: Text(tr('وردية {0} ما زالت مفتوحة', [name])),
        content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(tr('فُتحت {0}/{1} {2}:{3}. لا تُفتح وردية جديدة على الجهاز قبل إغلاقها.', [opened.day, opened.month, opened.hour.toString().padLeft(2, '0'), opened.minute.toString().padLeft(2, '0')])),
          const SizedBox(height: 8),
          if (!(widget.sync.menu?.store.blindCashCount ?? false)) Text(tr('النقد المتوقع في الدرج: {0}', [formatSar(expected)])),
          TextField(
            controller: c,
            keyboardType: TextInputType.number,
            decoration: InputDecoration(labelText: tr('النقد المعدود فعليًا (ريال) — اتركه فارغًا إن لم يُعدّ')),
          ),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, -1), child: Text(tr('رجوع'))),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, c.text.trim().isEmpty ? -2 : ((double.tryParse(c.text) ?? 0) * 100).round()),
            child: Text(tr('إغلاق الوردية')),
          ),
        ],
      ),
    );
    if (counted == null || counted == -1) return false;
    await widget.sync.db.saveShift({
      ...s,
      'closedAt': DateTime.now().toUtc().toIso8601String(),
      'expectedCash': expected,
      if (counted >= 0) 'closingCash': counted,
    });
    widget.sync.pushNow();
    return true;
  }

  Future<int?> _askOpeningCash() {
    final c = TextEditingController(text: '0');
    return showDialog<int>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(tr('فتح الوردية')),
        content: TextField(
          controller: c,
          keyboardType: TextInputType.number,
          decoration: InputDecoration(labelText: tr('النقد الافتتاحي في الدرج (ريال)')),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text(tr('إلغاء'))),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, ((double.tryParse(c.text) ?? 0) * 100).round()),
            child: Text(tr('فتح')),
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
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        automaticallyImplyLeading: false,
        actions: [Padding(padding: const EdgeInsets.symmetric(horizontal: 12), child: LangButton(db: widget.sync.db))],
      ),
      body: Column(children: [
        DeviceRejectedBanner(sync: widget.sync),
        UnlinkRequestBanner(sync: widget.sync),
        Expanded(child: Focus(
        autofocus: true,
        onKeyEvent: _onKey,
        child: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (widget.sync.logo != null) ...[
              Image.memory(widget.sync.logo!, height: 96, fit: BoxFit.contain),
              const SizedBox(height: 12),
            ] else if (widget.sync.menu != null) ...[
              Text(widget.sync.menu!.store.brandName, style: Theme.of(context).textTheme.headlineMedium),
              const SizedBox(height: 12),
            ] else ...[
              // قبل أول مزامنة: لا توجد بيانات منشأة بعد، فالشعار الظاهر شعار زمام
              Image.asset('assets/brand/zimam-icon.png', height: 96, fit: BoxFit.contain),
              const SizedBox(height: 12),
            ],
            Text(tr('أدخل رمز الدخول'), style: Theme.of(context).textTheme.headlineSmall),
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
                  key('⌫', _back),
                  key('0', () => _tap('0')),
                  key('✓', _submit),
                ]),
              ]),
            ),
          ],
        ),
      ),
      )),
      ]),
    );
  }
}
