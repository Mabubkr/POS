import 'package:flutter/material.dart';

import '../core/i18n.dart';
import '../core/permissions.dart';
import '../data/api_client.dart';
import '../models/menu.dart';
import '../sync/sync_service.dart';

/// الكمية بوحدة التخزين إن وُجدت (3 كرتون + 200 مل)، وإلا بالوحدة الأساسية
String packLabel(num qty, String base, String? pack, num factor) {
  String f(num n) => n == n.roundToDouble() ? n.toInt().toString() : n.toStringAsFixed(2).replaceFirst(RegExp(r'\.?0+$'), '');
  if (pack == null || factor <= 1) return '${f(qty)} $base';
  final packs = (qty / factor + 1e-9).floor();
  final rest = qty - packs * factor;
  if (packs == 0) return '${f(qty)} $base';
  return rest.abs() > 1e-6 ? '${f(packs)} $pack + ${f(rest)} $base' : '${f(packs)} $pack';
}

num _n(dynamic v) => v == null ? 0 : (v is num ? v : num.tryParse('$v') ?? 0);

const _statusLabel = {
  'DRAFT': 'مسودة',
  'SUBMITTED': 'بانتظار المراجعة',
  'REVIEWED': 'بانتظار الاعتماد',
  'APPROVED': 'بانتظار الصرف',
  'ISSUED': 'وصل — بانتظار الاستلام',
  'RECEIVED': 'مستلم',
  'REJECTED': 'مرفوض',
  'CANCELLED': 'ملغى',
};

/// التوريد من المستودع على جهاز الفرع: طلب بالكميات المقترحة، واستلام ما وصل
class SupplyScreen extends StatefulWidget {
  const SupplyScreen({super.key, required this.sync, required this.user, ApiClient? api}) : _api = api;
  final SyncService sync;
  final StaffUser user;
  final ApiClient? _api;
  ApiClient get api => _api ?? sync.api;

  @override
  State<SupplyScreen> createState() => _SupplyScreenState();
}

class _SupplyScreenState extends State<SupplyScreen> {
  Map<String, dynamic>? _data;
  /// أسباب النقص من إعدادات المنشأة (تصل مع نظرة التوريد العامة)
  List<Map>? get _shortReasons => (_data?['shortReasons'] as List?)?.cast<Map>();
  String? _error;
  bool _busy = false;
  /// الكمية المطلوبة بالوحدات (كرتون إن وُجد) لكل صنف
  final _packs = <String, num>{};
  bool _all = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final d = await widget.api.supplyOverview();
      _packs.clear();
      for (final i in (d['suggestion']['items'] as List)) {
        final s = _n(i['suggested']);
        if (s > 0) _packs[i['itemId']] = s / _factor(i);
      }
      if (mounted) setState(() => _data = d);
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (_) {
      if (mounted) setState(() => _error = tr('تعذّر الاتصال بالخادم. التوريد يحتاج اتصالًا بالإنترنت.'));
    }
  }

  num _factor(Map i) => i['packUnit'] != null ? (_n(i['packFactor']) > 0 ? _n(i['packFactor']) : 1) : 1;
  String _unit(Map i) => (i['packUnit'] ?? i['baseUnit']) as String;

  static String _fmtQty(num q) => q == q.roundToDouble() ? q.toInt().toString() : q.toStringAsFixed(2).replaceFirst(RegExp(r'\.?0+$'), '');

  /// يقبل الأرقام العربية والفاصلة العربية من لوحة المفاتيح
  static num? _parseQty(String s) {
    const ar = '٠١٢٣٤٥٦٧٨٩';
    final t = s.trim().replaceAll('٫', '.').replaceAll(',', '.').split('').map((c) {
      final k = ar.indexOf(c);
      return k < 0 ? c : '$k';
    }).join();
    return num.tryParse(t);
  }

  /// كتابة الكمية مباشرة بوحدة الصنف المعروضة (كرتون إن وُجد وإلا الوحدة الأساسية)
  Future<void> _editQty(Map i) async {
    final id = i['itemId'] as String;
    final c = TextEditingController(text: (_packs[id] ?? 0) > 0 ? _fmtQty(_packs[id]!) : '');
    final v = await showDialog<num>(
      context: context,
      builder: (ctx) {
        void ok() => Navigator.pop(ctx, _parseQty(c.text) ?? 0);
        return AlertDialog(
          title: Text(i['name']),
          content: TextField(
            controller: c,
            autofocus: true,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            textDirection: TextDirection.ltr,
            decoration: InputDecoration(labelText: tr('الكمية'), suffixText: _unit(i)),
            onSubmitted: (_) => ok(),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: Text(tr('إلغاء'))),
            FilledButton(onPressed: ok, child: Text(tr('تم'))),
          ],
        );
      },
    );
    if (v != null && mounted) setState(() => _packs[id] = v < 0 ? 0 : (v > 9999999 ? 9999999 : v));
  }

  Future<StaffUser?> _approve(String perm, String action) =>
      authorize(context, sync: widget.sync, current: widget.user, permission: perm, action: action);

  void _snack(String m) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(m)));

  Future<void> _send() async {
    final items = (_data!['suggestion']['items'] as List).cast<Map>();
    final lines = <Map<String, dynamic>>[
      for (final i in items)
        if ((_packs[i['itemId']] ?? 0) > 0)
          {
            'itemId': i['itemId'],
            'quantity': (_packs[i['itemId']]! * _factor(i)).toString(),
            'suggestedQty': i['suggested'],
          },
    ];
    if (lines.isEmpty) return _snack(tr('أضف كمية لصنف واحد على الأقل'));
    final who = await _approve(Perm.supplyRequest, tr('طلب توريد'));
    if (who == null || !mounted) return;
    setState(() => _busy = true);
    try {
      final r = await widget.api.supplyCreate({'userId': who.id, 'lines': lines});
      if (!mounted) return;
      _snack(tr('أُرسل الطلب {0}', [r['number']]));
      await _load();
    } on ApiException catch (e) {
      _snack(e.message);
    } catch (_) {
      _snack(tr('تعذّر الاتصال بالخادم'));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _receive(Map row) async {
    Map<String, dynamic> req;
    try {
      req = await widget.api.supplyRequest(row['id']);
    } on ApiException catch (e) {
      return _snack(e.message);
    } catch (_) {
      return _snack(tr('تعذّر الاتصال بالخادم'));
    }
    if (!mounted) return;
    final lines = await showDialog<List<Map<String, dynamic>>>(
      context: context,
      barrierDismissible: false,
      builder: (_) => _ReceiveDialog(
        request: req,
        reasons: _shortReasons,
        franchise: req['franchiseeId'] != null,
        receivePrice: (req['receivePrice'] as Map?)?.cast<String, dynamic>(),
      ),
    );
    if (lines == null || !mounted) return;
    final who = await _approve(Perm.supplyReceive, tr('استلام توريد'));
    if (who == null || !mounted) return;
    setState(() => _busy = true);
    try {
      await widget.api.supplyReceive(row['id'], {'userId': who.id, 'lines': lines});
      if (!mounted) return;
      _snack(tr('تم الاستلام وتحدّث رصيد الفرع'));
      await _load();
    } on ApiException catch (e) {
      _snack(e.message);
    } catch (_) {
      _snack(tr('تعذّر الاتصال بالخادم'));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return DefaultTabController(
      length: 3,
      child: Scaffold(
        appBar: AppBar(
          title: Text(tr('التوريد من المستودع')),
          actions: [IconButton(tooltip: tr('تحديث'), icon: const Icon(Icons.refresh), onPressed: _busy ? null : _load)],
          bottom: TabBar(tabs: [
            Tab(text: tr('طلب جديد')),
            Tab(text: _data == null ? tr('الطلبات') : tr('الطلبات ({0})', [(_data!['open'] as List).length])),
            Tab(text: _data == null ? tr('من المورّدين') : tr('من المورّدين ({0})', [_waitingDeliveries])),
          ]),
        ),
        body: _error != null
            ? Center(
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  Text(_error!, textAlign: TextAlign.center),
                  const SizedBox(height: 12),
                  FilledButton(onPressed: _load, child: Text(tr('إعادة المحاولة'))),
                ]),
              )
            : _data == null
                ? const Center(child: CircularProgressIndicator())
                : TabBarView(children: [_newTab(), _requestsTab(), _deliveriesTab()]),
      ),
    );
  }

  Widget _newTab() {
    final all = (_data!['suggestion']['items'] as List).cast<Map>();
    final shown = all.where((i) => _all || _n(i['suggested']) > 0 || i['minQty'] != null || (_packs[i['itemId']] ?? 0) > 0).toList();
    return Column(children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
        child: Row(children: [
          Expanded(child: Text(tr('الكميات المقترحة من مستويات الفرع واستهلاكه، ناقص الرصيد وما في الطريق.'), style: Theme.of(context).textTheme.bodySmall)),
          FilterChip(label: Text(tr('كل الأصناف')), selected: _all, onSelected: (v) => setState(() => _all = v)),
        ]),
      ),
      Expanded(
        child: shown.isEmpty
            ? Center(child: Text(tr('لا يحتاج الفرع شيئًا الآن')))
            : ListView.separated(
                padding: const EdgeInsets.all(16),
                itemCount: shown.length,
                separatorBuilder: (_, __) => const Divider(height: 1),
                itemBuilder: (_, k) {
                  final i = shown[k];
                  final id = i['itemId'] as String;
                  final q = _packs[id] ?? 0;
                  final f = _factor(i);
                  return ListTile(
                    title: Text(i['name']),
                    subtitle: Text(tr('الرصيد {0} · المقترح {1}', [
                      packLabel(_n(i['onHand']), i['baseUnit'], i['packUnit'], f),
                      _n(i['suggested']) > 0 ? packLabel(_n(i['suggested']), i['baseUnit'], i['packUnit'], f) : '—',
                    ])),
                    trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                      IconButton(
                        tooltip: tr('إنقاص'),
                        icon: const Icon(Icons.remove_circle_outline),
                        onPressed: q <= 0 ? null : () => setState(() => _packs[id] = (q - 1).clamp(0, 9999)),
                      ),
                      // اضغط الرقم لكتابة الكمية مباشرة (مثل 10000 جم) بدل الضغط على + مرارًا
                      Tooltip(
                        message: tr('اضغط لكتابة الكمية'),
                        child: InkWell(
                          borderRadius: BorderRadius.circular(8),
                          onTap: () => _editQty(i),
                          child: Container(
                            constraints: const BoxConstraints(minWidth: 88),
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 8),
                            decoration: BoxDecoration(
                              border: Border.all(color: Theme.of(context).colorScheme.outlineVariant),
                              borderRadius: BorderRadius.circular(8),
                            ),
                            child: Text('${_fmtQty(q)} ${_unit(i)}', textAlign: TextAlign.center, style: const TextStyle(fontWeight: FontWeight.w600)),
                          ),
                        ),
                      ),
                      IconButton(
                        tooltip: tr('زيادة'),
                        icon: const Icon(Icons.add_circle_outline),
                        onPressed: () => setState(() => _packs[id] = q.floor() + 1),
                      ),
                    ]),
                  );
                },
              ),
      ),
      SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: SizedBox(
            width: double.infinity,
            child: FilledButton.icon(
              onPressed: _busy ? null : _send,
              icon: const Icon(Icons.send),
              label: Text(tr('إرسال الطلب ({0} صنف)', [_packs.values.where((v) => v > 0).length])),
            ),
          ),
        ),
      ),
    ]);
  }

  List<Map> get _deliveries => ((_data?['deliveries'] as List?) ?? const []).cast<Map>();
  bool _received(Map d) => (d['lines'] as List).every((l) => l['receivedQty'] != null);
  int get _waitingDeliveries => _deliveries.where((d) => d['status'] == 'SENT' && !_received(d)).length;

  /// أسطر الأمر بصيغة نافذة الاستلام (المطلوب مكان المصروف)
  Map<String, dynamic> _asReceipt(Map d) => {
        'number': d['number'],
        'lines': [for (final l in (d['lines'] as List).cast<Map>()) {...l, 'issuedQty': l['quantity']}],
      };

  Future<void> _receiveDelivery(Map d) async {
    final lines = await showDialog<List<Map<String, dynamic>>>(
      context: context,
      barrierDismissible: false,
      builder: (_) => _ReceiveDialog(request: _asReceipt(d), fromSupplier: true, reasons: _shortReasons, receivePrice: (_data?['receivePrice'] as Map?)?.cast<String, dynamic>()),
    );
    if (lines == null || !mounted) return;
    final who = await _approve(Perm.supplyReceive, tr('استلام توريد'));
    if (who == null || !mounted) return;
    await _run(() => widget.api.deliveryReceive(d['id'], {'userId': who.id, 'lines': lines}), tr('تم الاستلام وتحدّث رصيد الفرع'));
  }

  Future<void> _adjustDelivery(Map d) async {
    final lines = await showDialog<List<Map<String, dynamic>>>(context: context, builder: (_) => _AdjustDialog(order: d));
    if (lines == null || !mounted) return;
    final who = await _approve(Perm.supplyRequest, tr('تعديل كميات التوريد'));
    if (who == null || !mounted) return;
    await _run(() => widget.api.deliveryAdjust(d['id'], {'userId': who.id, 'lines': lines}), tr('حُفظت الكميات'));
  }

  Future<void> _run(Future<void> Function() fn, String done) async {
    setState(() => _busy = true);
    try {
      await fn();
      if (!mounted) return;
      _snack(done);
      await _load();
    } on ApiException catch (e) {
      _snack(e.message);
    } catch (_) {
      _snack(tr('تعذّر الاتصال بالخادم'));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _deliveriesTab() {
    final rows = _deliveries;
    if (rows.isEmpty) return Center(child: Text(tr('لا توريد من المورّدين حول اليوم')));
    return ListView.separated(
      padding: const EdgeInsets.all(16),
      itemCount: rows.length,
      separatorBuilder: (_, __) => const Divider(height: 1),
      itemBuilder: (_, k) {
        final d = rows[k];
        final done = _received(d);
        final waiting = d['status'] == 'SENT' && !done;
        final lines = (d['lines'] as List).cast<Map>();
        final summary = lines.map((l) => '${l['name']} ${packLabel(_n(done ? l['receivedQty'] : l['quantity']), l['baseUnit'], l['storageUnit'], _n(l['storageFactor']))}').join('، ');
        return ListTile(
          leading: Icon(done ? Icons.check_circle : Icons.storefront_outlined, color: done ? Colors.green.shade700 : Colors.orange.shade800),
          title: Text('${d['supplierName']} · ${(d['deliveryDate'] as String).substring(0, 10)}'),
          subtitle: Text('${d['number']} · ${done ? tr('مستلم') : tr('بانتظار التوصيل')}\n$summary'),
          isThreeLine: true,
          trailing: waiting
              ? Row(mainAxisSize: MainAxisSize.min, children: [
                  if (d['canAdjust'] == true)
                    TextButton(onPressed: _busy ? null : () => _adjustDelivery(d), child: Text(tr('تعديل'))),
                  FilledButton(onPressed: _busy ? null : () => _receiveDelivery(d), child: Text(tr('استلام'))),
                ])
              : null,
        );
      },
    );
  }

  Widget _requestsTab() {
    final open = (_data!['open'] as List).cast<Map>();
    final recent = (_data!['recent'] as List).cast<Map>();
    final rows = [...open, ...recent];
    if (rows.isEmpty) return Center(child: Text(tr('لا طلبات مفتوحة')));
    return ListView.separated(
      padding: const EdgeInsets.all(16),
      itemCount: rows.length,
      separatorBuilder: (_, __) => const Divider(height: 1),
      itemBuilder: (_, k) {
        final r = rows[k];
        final arrived = r['status'] == 'ISSUED';
        return ListTile(
          leading: Icon(arrived ? Icons.local_shipping : r['status'] == 'RECEIVED' ? Icons.check_circle : Icons.schedule,
              color: arrived ? Colors.orange.shade800 : r['status'] == 'RECEIVED' ? Colors.green.shade700 : null),
          title: Text('${r['number']} · ${tr('{0} صنف', [r['lines']])}'),
          subtitle: Text('${tr(_statusLabel[r['status']] ?? r['status'])} · ${r['sourceName']}'),
          trailing: arrived
              ? FilledButton(onPressed: _busy ? null : () => _receive(r), child: Text(tr('استلام')))
              : null,
        );
      },
    );
  }
}

/// تعديل كميات الفرع في أمر المورّد قبل الموعد
class _AdjustDialog extends StatefulWidget {
  const _AdjustDialog({required this.order});
  final Map order;

  @override
  State<_AdjustDialog> createState() => _AdjustDialogState();
}

class _AdjustDialogState extends State<_AdjustDialog> {
  late final List<Map> _lines = (widget.order['lines'] as List).cast<Map>();
  late final _qty = {for (final l in _lines) l['id'] as String: TextEditingController(text: _ReceiveDialogState._fmt(_n(l['quantity'])))};
  String? _error;

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(tr('كميات {0}', [widget.order['number']])),
      content: SizedBox(
        width: 420,
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          for (final l in _lines)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: TextField(
                controller: _qty[l['id']],
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                textDirection: TextDirection.ltr,
                decoration: InputDecoration(labelText: l['name'], suffixText: l['baseUnit'], isDense: true),
              ),
            ),
          if (_error != null) Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
        ]),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('إلغاء'))),
        FilledButton(
          onPressed: () {
            final out = <Map<String, dynamic>>[];
            for (final l in _lines) {
              final q = num.tryParse(_qty[l['id']]!.text.trim());
              if (q == null || q < 0) return setState(() => _error = tr('كمية {0} غير صحيحة', [l['name']]));
              out.add({'lineId': l['id'], 'quantity': q.toString()});
            }
            Navigator.pop(context, out);
          },
          child: Text(tr('حفظ')),
        ),
      ],
    );
  }
}

/// كميات ما وصل فعلًا: المصروف جاهز، والنقص يحتاج سببًا
class _ReceiveDialog extends StatefulWidget {
  const _ReceiveDialog({required this.request, this.fromSupplier = false, this.franchise = false, this.receivePrice, this.reasons});
  final Map<String, dynamic> request;
  /// أسباب النقص من إعدادات المنشأة: [{code, label, requiresNote}] — بدونها قائمة افتراضية
  /// توريد المورّد: الكمية المرجعية هي المطلوبة لا المصروفة
  final bool fromSupplier;
  /// طلب فرع امتياز: فاتورة بسعر، والفرع يسجّل السعر بعد الخصم إن اختلف (لا يتجاوز سعر الفاتورة)
  final bool franchise;
  /// إعداد سعر الاستلام من الخادم: {mode: OFF|DIRECT|APPROVAL, tolerancePct}
  final Map<String, dynamic>? receivePrice;
  final List<Map>? reasons;

  @override
  State<_ReceiveDialog> createState() => _ReceiveDialogState();
}

class _ReceiveDialogState extends State<_ReceiveDialog> {
  late final List<Map> _lines = (widget.request['lines'] as List).cast<Map>().where((l) => _n(l['issuedQty']) > 0).toList();
  late final _qty = {for (final l in _lines) l['id'] as String: TextEditingController(text: _fmt(_n(l['issuedQty'])))};
  late final _reason = {for (final l in _lines) l['id'] as String: TextEditingController()};
  // سعر الوحدة (ر.س قبل الضريبة) بوحدة الشراء إن وُجدت (كرتون…) وإلا الوحدة الأساسية
  late final _price = {for (final l in _lines) l['id'] as String: TextEditingController(text: _fmtSar(_orderSar(l)))};
  late final _priceReason = {for (final l in _lines) l['id'] as String: TextEditingController()};
  String? _error;

  // أسباب النقص من «الإعدادات ← قوائم الأسباب»: اختيار بلمسة؛ السبب الذي يتطلب توضيحًا يفتح حقل كتابة
  late final Map<String, String?> _pick = {for (final l in _lines) l['id'] as String: null};
  static const _fallback = [
    {'code': 'DAMAGED', 'label': 'تالف أو مكسور', 'requiresNote': false},
    {'code': 'EXPIRED', 'label': 'منتهي الصلاحية أو قريب الانتهاء', 'requiresNote': false},
    {'code': 'SPEC', 'label': 'مخالف للمواصفات', 'requiresNote': false},
    {'code': 'SHORT_SUPPLY', 'label': 'نقص من المورّد / لم يصل ضمن الشحنة', 'requiresNote': false},
    {'code': 'TEMPERATURE', 'label': 'حرارة تخزين أو نقل غير مناسبة', 'requiresNote': false},
    {'code': 'OTHER', 'label': 'أخرى', 'requiresNote': true},
  ];
  List<Map> get _reasons => (widget.reasons?.isNotEmpty ?? false) ? widget.reasons! : _fallback;
  bool _needsNote(String? code) => code != null && _reasons.any((r) => r['code'] == code && r['requiresNote'] == true);

  Widget _reasonField(Map l) {
    final id = l['id'] as String;
    final short = (num.tryParse(_qty[id]!.text) ?? 0) < _n(l['issuedQty']);
    final pick = short ? _pick[id] : null;
    return Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
      DropdownButtonFormField<String>(
        key: ValueKey('$id-$short'),
        initialValue: pick,
        isExpanded: true,
        decoration: InputDecoration(labelText: tr('سبب النقص'), isDense: true),
        items: [
          for (final r in _reasons)
            DropdownMenuItem(value: r['code'] as String, child: Text(tr(r['label'] as String), overflow: TextOverflow.ellipsis)),
        ],
        onChanged: short
            ? (v) => setState(() {
                  _pick[id] = v;
                  _reason[id]!.text = '';
                })
            : null,
      ),
      if (_needsNote(pick))
        Padding(
          padding: const EdgeInsets.only(top: 6),
          child: TextField(
            controller: _reason[id],
            autofocus: true,
            decoration: InputDecoration(labelText: tr('اكتب السبب'), isDense: true),
          ),
        ),
    ]);
  }

  static String _fmt(num n) => n == n.roundToDouble() ? n.toInt().toString() : n.toString();
  static String _fmtSar(num n) => n == n.roundToDouble() ? n.toInt().toString() : n.toStringAsFixed(2).replaceFirst(RegExp(r'0$'), '');

  String get _mode => (widget.receivePrice?['mode'] as String?) ?? 'OFF';
  /// حقل السعر: لتوريد المورّد فقط، ومع تفعيل التعديل وسطر بسعر
  bool _priced(Map l) => (widget.fromSupplier || widget.franchise) && _mode != 'OFF' && l['unitPrice'] != null;
  /// عدد الوحدات الأساسية في وحدة السعر: وحدة الشراء للمورّد، ووحدة التخزين لطلب المستودع
  num _factor(Map l) {
    if (l['purchaseUnit'] != null && _n(l['purchaseFactor']) > 1) return _n(l['purchaseFactor']);
    if (widget.franchise && l['storageUnit'] != null && _n(l['storageFactor']) > 1) return _n(l['storageFactor']);
    return 1;
  }
  String _priceUnit(Map l) => _factor(l) > 1 ? (l['purchaseUnit'] ?? l['storageUnit']) as String : l['baseUnit'] as String;
  /// سعر الأمر: هللة لكل وحدة أساسية ← ريال لكل وحدة سعر
  num _orderSar(Map l) => l['unitPrice'] == null ? 0 : _n(l['unitPrice']) * _factor(l) / 100;
  bool _priceChanged(Map l) {
    final p = num.tryParse(_price[l['id']]!.text.trim());
    return p != null && (p - _orderSar(l)).abs() >= 0.005;
  }

  void _done() {
    final out = <Map<String, dynamic>>[];
    for (final l in _lines) {
      final id = l['id'] as String;
      final got = num.tryParse(_qty[id]!.text.trim());
      final issued = _n(l['issuedQty']);
      if (got == null || got < 0 || got > issued) {
        return setState(() => _error = tr('كمية {0} بين صفر والمصروف', [l['name']]));
      }
      final code = _pick[id];
      if (got < issued && (code == null || (_needsNote(code) && _reason[id]!.text.trim().isEmpty))) {
        return setState(() => _error = tr('اكتب سبب النقص في {0}', [l['name']]));
      }
      final line = <String, dynamic>{
        'lineId': id,
        'receivedQty': got.toString(),
        if (got < issued) 'shortReasonCode': code,
        if (got < issued && _reason[id]!.text.trim().isNotEmpty) 'shortReason': _reason[id]!.text.trim(),
      };
      if (_priced(l) && got > 0) {
        final p = num.tryParse(_price[id]!.text.trim());
        if (p == null || p < 0) return setState(() => _error = tr('سعر {0} غير صحيح', [l['name']]));
        if (widget.franchise && p > _orderSar(l) + 0.005) {
          return setState(() => _error = tr('سعر {0} لا يتجاوز سعر الفاتورة', [l['name']]));
        }
        if (_priceChanged(l)) {
          if (_priceReason[id]!.text.trim().isEmpty) {
            return setState(() => _error = tr('اكتب سبب اختلاف السعر في {0} (مثل: خصم على الفاتورة)', [l['name']]));
          }
          // للخادم: هللة لكل وحدة أساسية
          line['unitPrice'] = (p * 100 / _factor(l)).toStringAsFixed(6);
          line['priceReason'] = _priceReason[id]!.text.trim();
        }
      }
      out.add(line);
    }
    Navigator.pop(context, out);
  }

  /// إجمالي السطر بالسعر المكتوب (ر.س قبل الضريبة)
  String _lineTotal(Map l) {
    final got = num.tryParse(_qty[l['id']]!.text.trim()) ?? 0;
    final p = num.tryParse(_price[l['id']]!.text.trim()) ?? 0;
    return (got / _factor(l) * p).toStringAsFixed(2);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return AlertDialog(
      title: Text(tr('استلام {0}', [widget.request['number']])),
      content: SizedBox(
        width: 560,
        child: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(tr('عدّ ما وصل فعلًا. أي نقص عن المصروف يحتاج سببًا.'), style: theme.textTheme.bodySmall),
            const SizedBox(height: 12),
            for (final l in _lines) ...[
              Text(l['name'], style: const TextStyle(fontWeight: FontWeight.w600)),
              Text(tr(widget.fromSupplier ? 'المطلوب {0}' : 'المصروف {0}', [packLabel(_n(l['issuedQty']), l['baseUnit'], l['storageUnit'], _n(l['storageFactor']))]),
                  style: theme.textTheme.bodySmall),
              // أقرب دفعة صُرفت: تاريخها يُسجّل لما يُستلم، فيُستهلك قبل غيره
              if (firstExpiry(l) case final exp?)
                Text(tr('أقرب انتهاء {0}', [exp]), style: theme.textTheme.bodySmall?.copyWith(color: Colors.orange.shade800)),
              const SizedBox(height: 6),
              Row(children: [
                SizedBox(
                  width: 150,
                  child: TextField(
                    controller: _qty[l['id']],
                    keyboardType: const TextInputType.numberWithOptions(decimal: true),
                    textDirection: TextDirection.ltr,
                    decoration: InputDecoration(labelText: tr('المستلم'), suffixText: l['baseUnit'], isDense: true),
                    onChanged: (_) => setState(() {}),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(child: _reasonField(l)),
              ]),
              // فرع مملوك: يستلم بتكلفة المستودع (لا فاتورة تُعدَّل)، تُعرض للعلم فقط
              if (!widget.fromSupplier && !widget.franchise && _n(l['issuedValue']) > 0 && _n(l['issuedQty']) > 0) ...[
                const SizedBox(height: 4),
                Text(
                  tr('تكلفة الوحدة {0} {1} · إجمالي المصروف {2} ر.س', [
                    _fmtSar(_n(l['issuedValue']) / _n(l['issuedQty']) / 100),
                    l['baseUnit'],
                    _fmtSar(_n(l['issuedValue']) / 100),
                  ]),
                  style: theme.textTheme.bodySmall,
                ),
              ],
              if (_priced(l)) ...[
                const SizedBox(height: 8),
                Row(children: [
                  SizedBox(
                    width: 150,
                    child: TextField(
                      controller: _price[l['id']],
                      keyboardType: const TextInputType.numberWithOptions(decimal: true),
                      textDirection: TextDirection.ltr,
                      decoration: InputDecoration(labelText: tr('سعر {0}', [_priceUnit(l)]), suffixText: tr('ر.س'), isDense: true),
                      onChanged: (_) => setState(() {}),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: TextField(
                      controller: _priceReason[l['id']],
                      enabled: _priceChanged(l),
                      decoration: InputDecoration(labelText: tr('سبب اختلاف السعر'), isDense: true),
                    ),
                  ),
                ]),
                const SizedBox(height: 4),
                Text(
                  tr('الإجمالي {0} ر.س قبل الضريبة', [_lineTotal(l)]) +
                      (_priceChanged(l) ? ' · ${tr(widget.franchise ? 'سعر الفاتورة {0}' : 'سعر الأمر {0}', [_fmtSar(_orderSar(l))])}' : ''),
                  style: theme.textTheme.bodySmall?.copyWith(color: _priceChanged(l) ? Colors.orange.shade800 : null),
                ),
              ],
              const SizedBox(height: 14),
            ],
            if ((widget.fromSupplier || widget.franchise) && _mode == 'APPROVAL')
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Text(
                  _n(widget.receivePrice?['tolerancePct']) > 0
                      ? tr('السعر المختلف بأكثر من {0}٪ عن سعر الأمر يحتاج اعتماد الإدارة، ويدخل المخزون بسعر الأمر حتى يُعتمد.', [_fmt(_n(widget.receivePrice?['tolerancePct']))])
                      : tr('أي سعر مختلف عن سعر الأمر يحتاج اعتماد الإدارة، ويدخل المخزون بسعر الأمر حتى يُعتمد.'),
                  style: theme.textTheme.bodySmall,
                ),
              ),
            if (_error != null) Text(_error!, style: TextStyle(color: theme.colorScheme.error)),
          ]),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('إلغاء'))),
        FilledButton(onPressed: _done, child: Text(tr('تأكيد الاستلام'))),
      ],
    );
  }
}

/// أقرب تاريخ انتهاء بين الدفعات المصروفة لسطر
String? firstExpiry(Map l) {
  final dates = [for (final x in (l['issueLots'] as List?) ?? const []) (x as Map)['expiryDate'] as String?].whereType<String>().toList()..sort();
  return dates.isEmpty ? null : dates.first;
}
