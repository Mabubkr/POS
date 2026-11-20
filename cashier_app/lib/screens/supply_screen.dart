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
      builder: (_) => _ReceiveDialog(request: req),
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
      length: 2,
      child: Scaffold(
        appBar: AppBar(
          title: Text(tr('التوريد من المستودع')),
          actions: [IconButton(tooltip: tr('تحديث'), icon: const Icon(Icons.refresh), onPressed: _busy ? null : _load)],
          bottom: TabBar(tabs: [
            Tab(text: tr('طلب جديد')),
            Tab(text: _data == null ? tr('الطلبات') : tr('الطلبات ({0})', [(_data!['open'] as List).length])),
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
                : TabBarView(children: [_newTab(), _requestsTab()]),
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
                      SizedBox(width: 72, child: Text('${q == q.roundToDouble() ? q.toInt() : q.toStringAsFixed(1)} ${_unit(i)}', textAlign: TextAlign.center)),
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

/// كميات ما وصل فعلًا: المصروف جاهز، والنقص يحتاج سببًا
class _ReceiveDialog extends StatefulWidget {
  const _ReceiveDialog({required this.request});
  final Map<String, dynamic> request;

  @override
  State<_ReceiveDialog> createState() => _ReceiveDialogState();
}

class _ReceiveDialogState extends State<_ReceiveDialog> {
  late final List<Map> _lines = (widget.request['lines'] as List).cast<Map>().where((l) => _n(l['issuedQty']) > 0).toList();
  late final _qty = {for (final l in _lines) l['id'] as String: TextEditingController(text: _fmt(_n(l['issuedQty'])))};
  late final _reason = {for (final l in _lines) l['id'] as String: TextEditingController()};
  String? _error;

  static String _fmt(num n) => n == n.roundToDouble() ? n.toInt().toString() : n.toString();

  void _done() {
    final out = <Map<String, dynamic>>[];
    for (final l in _lines) {
      final id = l['id'] as String;
      final got = num.tryParse(_qty[id]!.text.trim());
      final issued = _n(l['issuedQty']);
      if (got == null || got < 0 || got > issued) {
        return setState(() => _error = tr('كمية {0} بين صفر والمصروف', [l['name']]));
      }
      if (got < issued && _reason[id]!.text.trim().isEmpty) {
        return setState(() => _error = tr('اكتب سبب النقص في {0}', [l['name']]));
      }
      out.add({'lineId': id, 'receivedQty': got.toString(), if (got < issued) 'shortReason': _reason[id]!.text.trim()});
    }
    Navigator.pop(context, out);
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
              Text(tr('المصروف {0}', [packLabel(_n(l['issuedQty']), l['baseUnit'], l['storageUnit'], _n(l['storageFactor']))]),
                  style: theme.textTheme.bodySmall),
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
                Expanded(
                  child: TextField(
                    controller: _reason[l['id']],
                    enabled: (num.tryParse(_qty[l['id']]!.text) ?? 0) < _n(l['issuedQty']),
                    decoration: InputDecoration(labelText: tr('سبب النقص'), isDense: true),
                  ),
                ),
              ]),
              const SizedBox(height: 14),
            ],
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
