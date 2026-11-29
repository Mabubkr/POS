import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:uuid/uuid.dart';

import '../core/i18n.dart';
import '../core/money.dart';
import '../core/permissions.dart';
import '../models/cash.dart';
import '../models/menu.dart';
import '../sync/sync_service.dart';

num _n(dynamic v) => v == null ? 0 : (v is num ? v : num.tryParse('$v') ?? 0);

const _statusLabel = {'APPROVED': 'دخلت المخزون', 'PENDING': 'بانتظار المحاسب', 'REJECTED': 'مرفوضة'};
const _pendingLabel = {'OVER_LIMIT': 'فوق حد الاعتماد', 'NO_RECEIPT': 'بانتظار صورة الإيصال', 'INVALID': 'بيانات تحتاج مراجعة'};

class _Line {
  String? itemId;
  bool pack = false;
  final qty = TextEditingController();
  final total = TextEditingController();
  void dispose() {
    qty.dispose();
    total.dispose();
  }
}

/// مشتريات الفرع النقدية (نعناع، حليب…): تُدفع من الدرج وتدخل المخزون بسعرها.
/// تعمل بلا اتصال: تُحفظ حركة نقد مع أصنافها وتُزامن، وصورة الإيصال تُرفع بعدها.
class PettyPurchaseScreen extends StatefulWidget {
  const PettyPurchaseScreen({super.key, required this.sync, required this.user, required this.shift, this.openDrawer});
  final SyncService sync;
  final StaffUser user;
  final Map<String, dynamic> shift;
  final Future<void> Function()? openDrawer;

  @override
  State<PettyPurchaseScreen> createState() => _PettyPurchaseScreenState();
}

class _PettyPurchaseScreenState extends State<PettyPurchaseScreen> {
  static const _cacheKey = 'petty_cache';
  Map<String, dynamic>? _data;
  bool _offline = false;
  bool _busy = false;
  final _vendor = TextEditingController();
  final _lines = <_Line>[_Line()];
  List<int>? _photo;
  String _photoMime = 'image/jpeg';

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _vendor.dispose();
    for (final l in _lines) {
      l.dispose();
    }
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final d = await widget.sync.api.supplyOverview();
      final cache = {'items': d['suggestion']['items'], 'pettyPurchase': d['pettyPurchase'], 'petty': d['petty']};
      await widget.sync.db.set(_cacheKey, jsonEncode(cache));
      if (mounted) {
        setState(() {
          _data = cache;
          _offline = false;
        });
      }
    } catch (_) {
      final raw = await widget.sync.db.get(_cacheKey);
      if (mounted) {
        setState(() {
          _data = raw == null ? null : (jsonDecode(raw) as Map).cast<String, dynamic>();
          _offline = true;
        });
      }
    }
  }

  List<Map> get _items => ((_data?['items'] as List?) ?? const []).cast<Map>();
  Map? _item(String? id) => id == null ? null : _items.where((i) => i['itemId'] == id).firstOrNull;
  num _factor(Map i) => i['packUnit'] != null && _n(i['packFactor']) > 0 ? _n(i['packFactor']) : 1;
  int get _limit => _n((_data?['pettyPurchase'] as Map?)?['autoLimit']).toInt();
  bool get _needReceipt => (_data?['pettyPurchase'] as Map?)?['requireReceipt'] == true;

  int _money(TextEditingController c) => ((double.tryParse(c.text.replaceAll(',', '.').trim()) ?? 0) * 100).round();
  num _qty(_Line l) => num.tryParse(l.qty.text.replaceAll(',', '.').trim()) ?? 0;
  int get _total => _lines.fold(0, (s, l) => s + _money(l.total));

  String? get _problem {
    final filled = _lines.where((l) => l.itemId != null || l.qty.text.isNotEmpty || l.total.text.isNotEmpty).toList();
    if (filled.isEmpty) return tr('أضف صنفًا واحدًا على الأقل');
    for (final l in filled) {
      if (l.itemId == null) return tr('اختر الصنف في كل سطر');
      if (_qty(l) <= 0) return tr('أدخل الكمية في كل سطر');
      if (_money(l.total) <= 0) return tr('أدخل المبلغ المدفوع في كل سطر');
    }
    return null;
  }

  void _snack(String m) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(m)));

  Future<void> _pickPhoto(ImageSource source) async {
    try {
      final x = await ImagePicker().pickImage(source: source, maxWidth: 1600, imageQuality: 70);
      if (x == null) return;
      final bytes = await x.readAsBytes();
      setState(() {
        _photo = bytes;
        _photoMime = (x.mimeType ?? '').startsWith('image/') ? x.mimeType! : (x.name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg');
      });
    } catch (_) {
      _snack(tr('تعذّر فتح الكاميرا أو الصور'));
    }
  }

  Future<void> _save() async {
    final problem = _problem;
    if (problem != null) return _snack(problem);
    final amount = _total;
    final available = await widget.sync.db.expectedCash(widget.shift);
    if (!mounted) return;
    if (amount > available) {
      final blind = widget.sync.menu?.store.blindCashCount ?? false;
      return _snack(blind ? tr('المبلغ أكبر من النقد المتوقع في الدرج') : tr('المبلغ أكبر من النقد المتوقع في الدرج ({0})', [formatSar(available)]));
    }
    final approver = await authorize(
      context,
      sync: widget.sync,
      current: widget.user,
      permission: Perm.cashMove,
      action: '${tr(cashReasons[pettyPurchaseReason]!)} ${formatSar(amount)}',
    );
    if (approver == null || !mounted) return;
    setState(() => _busy = true);
    final lines = [
      for (final l in _lines.where((l) => l.itemId != null))
        {
          'itemId': l.itemId,
          'quantity': (_qty(l) * (l.pack ? _factor(_item(l.itemId)!) : 1)).toString(),
          'total': _money(l.total),
        },
    ];
    final vendor = _vendor.text.trim();
    final id = const Uuid().v7();
    final move = {
      'id': id,
      'type': 'OUT',
      'reason': pettyPurchaseReason,
      'amount': amount,
      if (vendor.isNotEmpty) 'note': vendor,
      'shiftId': widget.shift['id'],
      'userId': widget.user.id,
      if (approver.id != widget.user.id) 'approvedById': approver.id,
      'createdAt': DateTime.now().toUtc().toIso8601String(),
      'purchase': {if (vendor.isNotEmpty) 'vendorName': vendor, 'lines': lines},
    };
    await widget.sync.db.saveCashMovement(move);
    if (_photo != null) await widget.sync.savePettyReceipt(id, _photo!, _photoMime);
    await widget.sync.pushNow();
    try {
      await widget.openDrawer?.call();
    } catch (_) {}
    if (!mounted) return;
    _snack(amount > _limit
        ? tr('سُجّلت ({0}) — فوق حد الاعتماد، تدخل المخزون بعد مراجعة المحاسب', [formatSar(amount)])
        : _needReceipt && _photo == null
            ? tr('سُجّلت ({0}) — تدخل المخزون بعد إرفاق صورة الإيصال', [formatSar(amount)])
            : tr('سُجّلت ({0}) ودخلت المخزون', [formatSar(amount)]));
    setState(() {
      for (final l in _lines) {
        l.dispose();
      }
      _lines
        ..clear()
        ..add(_Line());
      _vendor.clear();
      _photo = null;
      _busy = false;
    });
    await _load();
  }

  @override
  Widget build(BuildContext context) {
    final enabled = (_data?['pettyPurchase'] as Map?)?['enabled'] != false;
    return Scaffold(
      appBar: AppBar(
        title: Text(tr('مشتريات نقدية للفرع')),
        actions: [IconButton(tooltip: tr('تحديث'), icon: const Icon(Icons.refresh), onPressed: _busy ? null : _load)],
      ),
      body: _data == null
          ? Center(child: _offline ? Text(tr('قائمة الأصناف تحتاج اتصالًا بالإنترنت أول مرة.'), textAlign: TextAlign.center) : const CircularProgressIndicator())
          : !enabled
              ? Center(child: Text(tr('المشتريات النقدية غير مفعّلة لهذه المنشأة')))
              : LayoutBuilder(builder: (context, c) {
                  final wide = c.maxWidth >= 900;
                  final form = _form();
                  final recent = _recent();
                  return wide
                      ? Row(crossAxisAlignment: CrossAxisAlignment.start, children: [Expanded(flex: 3, child: form), const VerticalDivider(width: 1), Expanded(flex: 2, child: recent)])
                      : ListView(children: [form, const Divider(), SizedBox(height: 360, child: recent)]);
                }),
    );
  }

  Widget _form() {
    final problem = _problem;
    final theme = Theme.of(context);
    return SingleChildScrollView(
      padding: const EdgeInsets.all(16),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        if (_offline)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Text(tr('بلا اتصال: تُحفظ المشتريات وتُرسل عند عودة الإنترنت'), style: TextStyle(color: Colors.orange.shade800)),
          ),
        Text(
          _limit > 0
              ? tr('ما يُدفع من الدرج لشراء أصناف المخزون. حتى {0} تدخل المخزون فورًا، وما فوقها يراجعه المحاسب.', [formatSar(_limit)])
              : tr('ما يُدفع من الدرج لشراء أصناف المخزون. كل المشتريات يراجعها المحاسب قبل دخولها المخزون.'),
          style: theme.textTheme.bodySmall,
        ),
        const SizedBox(height: 12),
        TextField(controller: _vendor, maxLength: 80, decoration: InputDecoration(labelText: tr('المحل / البائع (اختياري)'), border: const OutlineInputBorder())),
        for (var k = 0; k < _lines.length; k++) _lineRow(k),
        Align(
          alignment: AlignmentDirectional.centerStart,
          child: TextButton.icon(onPressed: _lines.length >= 30 ? null : () => setState(() => _lines.add(_Line())), icon: const Icon(Icons.add), label: Text(tr('صنف آخر'))),
        ),
        const SizedBox(height: 8),
        Row(children: [
          OutlinedButton.icon(onPressed: () => _pickPhoto(ImageSource.camera), icon: const Icon(Icons.photo_camera_outlined), label: Text(tr('تصوير الإيصال'))),
          const SizedBox(width: 8),
          TextButton(onPressed: () => _pickPhoto(ImageSource.gallery), child: Text(tr('من الصور'))),
          const SizedBox(width: 12),
          if (_photo != null) ...[
            const Icon(Icons.check_circle, color: Colors.green),
            const SizedBox(width: 4),
            Text(tr('أُرفقت الصورة')),
            IconButton(tooltip: tr('إزالة'), icon: const Icon(Icons.close), onPressed: () => setState(() => _photo = null)),
          ] else if (_needReceipt)
            Expanded(child: Text(tr('الصورة مطلوبة لدخول المخزون'), style: TextStyle(color: Colors.orange.shade800))),
        ]),
        const SizedBox(height: 16),
        FilledButton.icon(
          onPressed: _busy || problem != null ? null : _save,
          icon: const Icon(Icons.point_of_sale),
          label: Text(tr('تسجيل وصرف {0} من الدرج', [formatSar(_total)])),
        ),
        if (problem != null && _total > 0)
          Padding(padding: const EdgeInsets.only(top: 6), child: Text(problem, style: TextStyle(color: theme.colorScheme.error))),
      ]),
    );
  }

  Widget _lineRow(int k) {
    final l = _lines[k];
    final item = _item(l.itemId);
    final hasPack = item != null && item['packUnit'] != null && _factor(item) > 1;
    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Expanded(
          flex: 4,
          child: Autocomplete<Map>(
            key: ValueKey('item-$k-${l.itemId}'),
            initialValue: TextEditingValue(text: item?['name'] ?? ''),
            displayStringForOption: (i) => i['name'] as String,
            optionsBuilder: (v) {
              final q = v.text.trim();
              return q.isEmpty ? _items.take(30) : _items.where((i) => (i['name'] as String).contains(q)).take(30);
            },
            onSelected: (i) => setState(() {
              l.itemId = i['itemId'] as String;
              l.pack = false;
            }),
            fieldViewBuilder: (context, ctrl, focus, onSubmit) => TextField(
              controller: ctrl,
              focusNode: focus,
              decoration: InputDecoration(labelText: tr('الصنف'), border: const OutlineInputBorder(), isDense: true),
            ),
          ),
        ),
        const SizedBox(width: 8),
        SizedBox(
          width: 90,
          child: TextField(
            controller: l.qty,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(labelText: tr('الكمية'), border: const OutlineInputBorder(), isDense: true),
          ),
        ),
        const SizedBox(width: 6),
        SizedBox(
          width: 96,
          child: hasPack
              ? DropdownButtonFormField<bool>(
                  initialValue: l.pack,
                  isDense: true,
                  decoration: const InputDecoration(border: OutlineInputBorder(), isDense: true),
                  items: [
                    DropdownMenuItem(value: false, child: Text(item['baseUnit'] as String, overflow: TextOverflow.ellipsis)),
                    DropdownMenuItem(value: true, child: Text(item['packUnit'] as String, overflow: TextOverflow.ellipsis)),
                  ],
                  onChanged: (v) => setState(() => l.pack = v ?? false),
                )
              : Padding(padding: const EdgeInsets.only(top: 12), child: Text(item?['baseUnit'] as String? ?? '', textAlign: TextAlign.center)),
        ),
        const SizedBox(width: 8),
        SizedBox(
          width: 110,
          child: TextField(
            controller: l.total,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(labelText: tr('المبلغ ({0})', [currencySymbol()]), border: const OutlineInputBorder(), isDense: true),
          ),
        ),
        IconButton(
          tooltip: tr('حذف'),
          icon: const Icon(Icons.delete_outline),
          onPressed: _lines.length == 1
              ? null
              : () => setState(() {
                    _lines.removeAt(k).dispose();
                  }),
        ),
      ]),
    );
  }

  Widget _recent() {
    final rows = ((_data?['petty'] as List?) ?? const []).cast<Map>();
    if (rows.isEmpty) return Center(child: Text(tr('لا مشتريات نقدية مسجّلة بعد')));
    return ListView.separated(
      padding: const EdgeInsets.all(16),
      itemCount: rows.length,
      separatorBuilder: (_, __) => const Divider(height: 1),
      itemBuilder: (_, k) {
        final p = rows[k];
        final st = p['status'] as String;
        final color = st == 'APPROVED' ? Colors.green.shade700 : st == 'REJECTED' ? Colors.red.shade700 : Colors.orange.shade800;
        final why = st == 'PENDING' ? _pendingLabel[p['pendingReason']] : st == 'REJECTED' ? p['decisionNote'] : null;
        return ListTile(
          leading: Icon(st == 'APPROVED' ? Icons.check_circle : st == 'REJECTED' ? Icons.cancel : Icons.schedule, color: color),
          title: Text('${p['number']} · ${formatSar(_n(p['total']).toInt())}${p['vendorName'] != null ? ' · ${p['vendorName']}' : ''}'),
          subtitle: Text('${tr(_statusLabel[st] ?? st)}${why != null ? ' — ${tr('$why')}' : ''}\n${(p['lines'] as List).join('، ')}'),
          isThreeLine: true,
          trailing: p['hasReceipt'] == true ? const Icon(Icons.receipt_long, size: 18) : null,
        );
      },
    );
  }
}
