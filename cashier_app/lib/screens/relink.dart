// «الجهاز غير مربوط» و«ربط من جديد»: حين يرفض الخادم الجهاز (قاعدة بيانات جديدة، جهاز موقوف، رمز جديد).
// الشروط: موافقة مدير بصلاحية «الفروع والأجهزة»، والوردية مغلقة، وما لم يُرفع يُعرض ويُطبع ملخصه
// ثم يُكتب عدده للتأكيد. البيانات القديمة لا تُمسح إلا بعد نجاح الاتصال بالبيانات الجديدة.
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';

import '../core/i18n.dart';
import '../core/money.dart';
import '../core/permissions.dart';
import '../data/device_config_store.dart';
import '../data/local_db.dart';
import '../models/cash.dart';
import '../printing/escpos.dart';
import '../printing/receipt.dart';
import '../sync/sync_service.dart';
import '../zatca/key_store.dart';
import 'shift_summary.dart';
import 'setup_screen.dart';

/// بيانات «ربط من جديد» لشاشة الإعداد
class Relink {
  const Relink({required this.serverUrl, this.sameDeviceId});
  final String serverUrl;

  /// نفس الجهاز برمز جديد من اللوحة: البيانات تبقى. null = جهاز أو فرع آخر: تُمسح.
  final String? sameDeviceId;
}

/// سبب الرفض كما يُعرض للمستخدم
String rejectReason(String? code) => switch (code) {
      'DEVICE_UNKNOWN' => tr('الخادم لا يعرف هذا الجهاز (قاعدة بيانات جديدة أو خادم آخر)'),
      'DEVICE_DISABLED' => tr('الجهاز موقوف من لوحة التحكم، أو فرعه مغلق'),
      'DEVICE_TOKEN_INVALID' => tr('رمز الجهاز تغيّر من لوحة التحكم'),
      'DEVICE_UNLINKED' => tr('فُك ارتباط الجهاز من لوحة التحكم'),
      _ => tr('بيانات ربط الجهاز غير مقبولة'),
    };

/// فصل الجهاز محليًا: رمزه ومفتاح الفوترة من المخزن الآمن، وبيانات الفرع من القاعدة.
/// تبقى تفضيلات الجهاز (اللغة والثيم والطابعة والجهاز الطرفي).
Future<void> unlinkDevice(LocalDb db, {SecretStore? store}) async {
  final s = store ?? SecureSecretStore();
  final raw = await db.get('device_config');
  String? id;
  try {
    id = raw == null ? null : (jsonDecode(raw) as Map<String, dynamic>)['deviceId'] as String?;
  } catch (_) {}
  if (id != null) {
    for (final k in ['zatca.key.$id', 'zatca.pending.$id']) {
      try {
        await s.delete(k);
      } catch (_) {}
    }
  }
  await DeviceConfigStore(db, store: s).clear();
  await db.wipeBranchData();
}

/// شريط أحمر ثابت حين يرفض الخادم الجهاز. [action] = زر «ربط من جديد» (في شاشة الدخول فقط).
class DeviceRejectedBanner extends StatelessWidget {
  const DeviceRejectedBanner({super.key, required this.sync, this.action = true});
  final SyncService sync;
  final bool action;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: sync,
      builder: (context, _) {
        if (!sync.deviceRejected) return const SizedBox.shrink();
        return Material(
          color: const Color(0xFFB91C1C),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
            child: Row(children: [
              const Icon(Icons.link_off, color: Colors.white),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  '${tr('هذا الجهاز غير مربوط بالخادم')}: ${rejectReason(sync.rejectCode)}. '
                  '${action ? tr('البيع مستمر، والطلبات تُحفظ على الجهاز.') : tr('أغلق الوردية ثم «ربط من جديد» من شاشة الدخول.')}',
                  style: const TextStyle(color: Colors.white),
                ),
              ),
              if (action)
                FilledButton.tonal(
                  onPressed: () => startRelink(context, sync),
                  child: Text(tr('ربط من جديد')),
                ),
            ]),
          ),
        );
      },
    );
  }
}

/// طلب فك الارتباط من اللوحة: شريط كهرماني، والرمز بخط كبير حين يصدر.
/// [showCode] في شاشة الدخول فقط (شاشة البيع تذكّر بإغلاق الوردية).
class UnlinkRequestBanner extends StatelessWidget {
  const UnlinkRequestBanner({super.key, required this.sync, this.showCode = true});
  final SyncService sync;
  final bool showCode;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: sync,
      builder: (context, _) {
        if (!sync.unlinkRequested || sync.unlinked) return const SizedBox.shrink();
        final code = sync.unlinkCode;
        return Material(
          color: const Color(0xFFB45309),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
            child: Row(children: [
              const Icon(Icons.link_off, color: Colors.white),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  code != null && showCode
                      ? tr('مطلوب فك ارتباط هذا الجهاز من لوحة التحكم. اكتب هذا الرمز في اللوحة للتأكيد:')
                      : '${tr('مطلوب فك ارتباط هذا الجهاز من لوحة التحكم: لا يمكن فتح وردية جديدة.')} ${sync.unlinkWaiting ?? ''}',
                  style: const TextStyle(color: Colors.white),
                ),
              ),
              if (code != null && showCode)
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                  decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(10)),
                  child: Text(
                    '${code.substring(0, 3)} ${code.substring(3)}',
                    key: const ValueKey('unlink-code'),
                    textDirection: TextDirection.ltr,
                    style: const TextStyle(fontSize: 28, fontWeight: FontWeight.bold, letterSpacing: 4, color: Color(0xFF7C2D12)),
                  ),
                ),
            ]),
          ),
        );
      },
    );
  }
}

/// اكتمل فك الارتباط من اللوحة: كل شيء رُفع (شرط إصدار الرمز)، فتُمسح بيانات الفرع ويعود الجهاز لشاشة الربط.
/// إن وُجد على الجهاز ما لم يُرفع (لا يُفترض) لا يُمسح شيء ويبقى مسار «ربط من جديد».
Future<bool> completeUnlink(BuildContext context, SyncService sync) async {
  final n = await sync.db.unsentCounts();
  if (n.orders + n.cash + n.shifts > 0 || (await sync.db.openShifts()).isNotEmpty) return false;
  final url = sync.api.config.serverUrl;
  sync.dispose();
  if (identical(runningSync, sync)) runningSync = null;
  await unlinkDevice(sync.db);
  if (!context.mounted) return true;
  await Navigator.of(context).pushAndRemoveUntil(
    MaterialPageRoute(builder: (_) => SetupScreen(db: sync.db, initialUrl: url)),
    (_) => false,
  );
  return true;
}

Future<void> _info(BuildContext context, String title, String body) => showDialog<void>(
      context: context,
      builder: (c) => AlertDialog(
        title: Text(title),
        content: Text(body),
        actions: [FilledButton(onPressed: () => Navigator.pop(c), child: Text(tr('حسنًا')))],
      ),
    );

/// خطوات «ربط من جديد» من شاشة الدخول
Future<void> startRelink(BuildContext context, SyncService sync) async {
  // 1) موافقة مدير (إن وُجد موظفون محفوظون؛ جهاز لم يُحمَّل له منيو قط لا يحمل بيانات أحد)
  if ((sync.menu?.users ?? const []).isNotEmpty) {
    final ok = await askManager(context, sync: sync, permission: Perm.deviceRelink, action: tr('ربط الجهاز من جديد'));
    if (ok == null || !context.mounted) return;
  }
  final url = sync.api.config.serverUrl;

  // 2) الجهاز موجود على الخادم (موقوف أو رمزه تغيّر): رمز جديد لنفس الجهاز يحفظ كل شيء
  if (sync.rejectCode == 'DEVICE_DISABLED' || sync.rejectCode == 'DEVICE_TOKEN_INVALID') {
    final same = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: Text(tr('ربط الجهاز من جديد')),
        content: Text(tr('الجهاز ما زال مسجّلًا على الخادم. أنشئ له «رمزًا جديدًا» من لوحة التحكم ← الفروع والأجهزة، وأدخله هنا: تبقى طلبات الجهاز وتُرفع.\n\nأو اربطه بجهاز أو فرع آخر (تُمسح بيانات الربط الحالي).')),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c), child: Text(tr('إلغاء'))),
          OutlinedButton(onPressed: () => Navigator.pop(c, false), child: Text(tr('جهاز أو فرع آخر'))),
          FilledButton(onPressed: () => Navigator.pop(c, true), child: Text(tr('رمز جديد لنفس الجهاز'))),
        ],
      ),
    );
    if (same == null || !context.mounted) return;
    if (same) {
      await Navigator.of(context).push(MaterialPageRoute(
        builder: (_) => SetupScreen(db: sync.db, relink: Relink(serverUrl: url, sameDeviceId: sync.api.config.deviceId)),
      ));
      return;
    }
  }

  // 3) الوردية مغلقة: لا مبيعات جديدة أثناء الفصل، وتقرير الإغلاق يُطبع كالعادة
  if ((await sync.db.openShifts()).isNotEmpty) {
    if (!context.mounted) return;
    await _info(context, tr('أغلق الوردية أولًا'), tr('توجد وردية مفتوحة على هذا الجهاز. ادخل برمزك وأغلقها (تقرير الإغلاق)، ثم ارجع إلى «ربط من جديد».'));
    return;
  }

  // 4) ما لم يُرفع: يُعرض ويُطبع ملخصه، ويُكتب عدده للتأكيد
  final n = await sync.db.unsentCounts();
  if (!context.mounted) return;
  if (n.orders + n.cash + n.shifts > 0) {
    final ok = await Navigator.of(context).push<bool>(MaterialPageRoute(builder: (_) => UnsentScreen(sync: sync)));
    if (ok != true || !context.mounted) return;
  }

  // 5) بيانات الجهاز الجديد: تُختبر أولًا، ثم يُمسح القديم
  await Navigator.of(context).push(MaterialPageRoute(
    builder: (_) => SetupScreen(db: sync.db, relink: Relink(serverUrl: url)),
  ));
}

/// ما لم يصل الخادم ولن يصله: قائمة، وطباعة ملخص، وتأكيد بكتابة العدد. يُرجع true عند التأكيد.
class UnsentScreen extends StatefulWidget {
  const UnsentScreen({super.key, required this.sync});
  final SyncService sync;

  @override
  State<UnsentScreen> createState() => _UnsentScreenState();
}

class _UnsentScreenState extends State<UnsentScreen> {
  final _key = GlobalKey();
  final _count = TextEditingController();
  List<Map<String, dynamic>>? _orders;
  List<Map<String, dynamic>> _cash = const [];
  PrinterSettings? _printer;
  bool _printed = false;
  bool _printing = false;
  String? _status;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final db = widget.sync.db;
    final orders = await db.unsentOrders();
    final cash = await db.pendingCashMovements();
    final printer = await PrinterSettings.load(db);
    if (!mounted) return;
    setState(() {
      _orders = orders;
      _cash = cash;
      _printer = printer;
    });
  }

  String _cashier(String? id) =>
      (widget.sync.menu?.users ?? const []).where((u) => u.id == id).map((u) => u.name).firstOrNull ?? '';

  Future<void> _print() async {
    setState(() {
      _printing = true;
      _status = tr('جارٍ الطباعة…');
    });
    try {
      final boundary = _key.currentContext!.findRenderObject() as RenderRepaintBoundary;
      await EscPosPrinter(_printer!.host!, port: _printer!.port).printBoundary(boundary, widthDots: _printer!.widthDots);
      if (!mounted) return;
      setState(() {
        _printed = true;
        _status = tr('تمت الطباعة');
      });
    } catch (e) {
      if (mounted) setState(() => _status = tr('فشلت الطباعة: {0}', [e]));
    } finally {
      if (mounted) setState(() => _printing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final orders = _orders;
    final canPrint = _printer?.configured ?? false;
    final total = orders == null ? 0 : orders.length;
    // بلا طابعة: يكفي كتابة العدد. مع طابعة: الملخص يُطبع أولًا.
    final confirmed = orders != null && (_printed || !canPrint) && _count.text.trim() == '$total';
    return Scaffold(
      appBar: AppBar(title: Text(tr('طلبات لن تُرفع للخادم'))),
      body: orders == null
          ? const Center(child: CircularProgressIndicator())
          : Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Expanded(
                child: ListView(padding: const EdgeInsets.all(16), children: [
                  Text(
                    tr('هذه العمليات محفوظة على الجهاز ولم تصل للخادم، ولن تصل بعد فصله. اطبع الملخص لتسجيلها يدويًا.'),
                    style: Theme.of(context).textTheme.titleMedium,
                  ),
                  const SizedBox(height: 12),
                  if (orders.isEmpty) Text(tr('لا طلبات — فقط وردية أو حركات نقد لم تُرفع')),
                  for (final o in orders)
                    ListTile(
                      dense: true,
                      title: Text('${o['invoiceNumber'] ?? '#${o['orderNumber']}'} — ${formatSar(o['total'] as int)}'),
                      subtitle: Text('${_time(o['createdAt'] as String)} · ${_cashier(o['userId'] as String?)} · ${_methods(o)}'),
                    ),
                  for (final m in _cash)
                    ListTile(
                      dense: true,
                      leading: const Icon(Icons.payments_outlined),
                      title: Text('${m['type'] == 'OUT' ? tr('إخراج نقد') : tr('إدخال نقد')} — ${formatSar(m['amount'] as int)}'),
                      subtitle: Text('${_time(m['createdAt'] as String)} ${tr(cashReasons[m['reason']] ?? '')}'),
                    ),
                ]),
              ),
              SizedBox(
                width: 400,
                child: SingleChildScrollView(
                  padding: const EdgeInsets.all(16),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                    FittedBox(
                      child: RepaintBoundary(key: _key, child: UnsentSummary(orders: orders, cash: _cash, cashier: _cashier)),
                    ),
                    const SizedBox(height: 12),
                    if (canPrint)
                      FilledButton.icon(
                        icon: const Icon(Icons.print),
                        label: Text(_printed ? tr('طباعة مرة أخرى') : tr('طباعة الملخص')),
                        onPressed: _printing ? null : _print,
                      )
                    else
                      Text(tr('لا توجد طابعة معدّة على الجهاز: صوّر الملخص أو انسخه قبل المتابعة.'),
                          style: TextStyle(color: Theme.of(context).colorScheme.error)),
                    if (_status != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text(_status!)),
                    const SizedBox(height: 16),
                    TextField(
                      controller: _count,
                      keyboardType: TextInputType.number,
                      onChanged: (_) => setState(() {}),
                      decoration: InputDecoration(labelText: tr('للتأكيد اكتب عدد الطلبات: {0}', [total])),
                    ),
                    const SizedBox(height: 12),
                    FilledButton(
                      style: FilledButton.styleFrom(backgroundColor: const Color(0xFFB91C1C)),
                      onPressed: confirmed ? () => Navigator.pop(context, true) : null,
                      child: Text(tr('متابعة الفصل')),
                    ),
                  ]),
                ),
              ),
            ]),
    );
  }

  static String _time(String iso) {
    final t = DateTime.parse(iso).toLocal();
    String two(int n) => n.toString().padLeft(2, '0');
    return '${t.year}/${two(t.month)}/${two(t.day)} ${two(t.hour)}:${two(t.minute)}';
  }

  static String _method(Map p) => (p['name'] ?? ShiftTotals.methodLabels[p['method']] ?? p['method']) as String;

  static String _methods(Map<String, dynamic> o) =>
      [for (final p in (o['payments'] as List? ?? const [])) _method(p as Map)].join(' + ');
}

/// ملخص الطباعة: كل طلب، ومجموع كل طريقة دفع، وحركات النقد (أسود على أبيض بعرض الإيصال)
class UnsentSummary extends StatelessWidget {
  const UnsentSummary({super.key, required this.orders, required this.cash, required this.cashier});
  final List<Map<String, dynamic>> orders;
  final List<Map<String, dynamic>> cash;
  final String Function(String?) cashier;

  @override
  Widget build(BuildContext context) {
    const base = TextStyle(fontSize: 13, color: Colors.black);
    final bold = base.copyWith(fontWeight: FontWeight.bold);
    String sar(int v) => formatSar(v, arabic: true);
    final byMethod = <String, int>{};
    var sum = 0;
    for (final o in orders) {
      final sign = o['status'] == 'REFUNDED' ? -1 : 1;
      sum += sign * (o['total'] as int);
      for (final p in (o['payments'] as List? ?? const [])) {
        final k = _UnsentScreenState._method(p as Map);
        byMethod[k] = (byMethod[k] ?? 0) + sign * ((p['amount'] ?? 0) as int);
      }
    }
    Widget row(String a, String b, [TextStyle? s]) =>
        Row(children: [Expanded(child: Text(a, style: s ?? base)), Text(b, style: s ?? base)]);
    return Container(
      width: ReceiptView.width,
      color: Colors.white,
      padding: const EdgeInsets.all(8),
      child: Directionality(
        textDirection: TextDirection.rtl,
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text('عمليات لم تُرفع للخادم', textAlign: TextAlign.center, style: bold.copyWith(fontSize: 16)),
          Text('قبل فصل الجهاز ${UnsentScreenTime.now()}', textAlign: TextAlign.center, style: base),
          const Divider(color: Colors.black),
          for (final o in orders) ...[
            row('${o['invoiceNumber'] ?? 'طلب ${o['orderNumber']}'}${o['status'] == 'REFUNDED' ? ' (مسترد)' : ''}', sar(o['total'] as int), bold),
            Text('${_UnsentScreenState._time(o['createdAt'] as String)} ${cashier(o['userId'] as String?)} — ${_UnsentScreenState._methods(o)}', style: base),
          ],
          const Divider(color: Colors.black),
          row('عدد الطلبات', '${orders.length}', bold),
          for (final e in byMethod.entries) row(e.key, sar(e.value)),
          row('الإجمالي', sar(sum), bold),
          if (cash.isNotEmpty) ...[
            const Divider(color: Colors.black),
            Text('حركات النقد', style: bold),
            for (final m in cash) row('${m['type'] == 'OUT' ? 'إخراج' : 'إدخال'} ${cashReasons[m['reason']] ?? ''}', sar(m['amount'] as int)),
          ],
        ]),
      ),
    );
  }
}

/// وقت الطباعة (منفصل ليسهل اختباره)
class UnsentScreenTime {
  static String Function() now = () => _UnsentScreenState._time(DateTime.now().toUtc().toIso8601String());
}
