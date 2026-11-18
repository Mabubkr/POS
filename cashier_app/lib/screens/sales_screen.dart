import 'dart:async';

import 'package:flutter/material.dart';
import 'package:uuid/uuid.dart';

import '../core/money.dart';
import '../core/permissions.dart';
import '../models/cart.dart';
import '../models/cash.dart';
import '../models/menu.dart';
import '../sync/sync_service.dart';
import '../printing/escpos.dart';
import '../printing/receipt.dart';
import 'orders_screen.dart';
import 'printer_settings_dialog.dart';
import 'zatca_link_dialog.dart';
import '../core/i18n.dart';

const _uuid = Uuid();

/// شاشة البيع الرئيسية. كل عملية بيع تُحفظ محليًا أولًا ثم تُزامن في الخلفية.
class SalesScreen extends StatefulWidget {
  const SalesScreen({super.key, required this.sync, required this.user, required this.shift});
  final SyncService sync;
  final StaffUser user;
  final Map<String, dynamic> shift;

  @override
  State<SalesScreen> createState() => _SalesScreenState();
}

class _SalesScreenState extends State<SalesScreen> {
  final cart = Cart();
  String? _categoryId;
  static const _fav = '__fav';
  final _search = TextEditingController();
  List<Map<String, dynamic>> _held = [];
  List<String> _pinned = [];
  List<String> _top = [];
  /// طلبات الدرايف ثرو المدفوعة بانتظار التسليم
  List<Map<String, dynamic>> _awaiting = [];
  /// يتغير مع كل سلة جديدة (لإعادة تهيئة حقول السيارة والجوال)
  int _cartGen = 0;
  Timer? _tick;

  @override
  void initState() {
    super.initState();
    widget.sync.addListener(_onSync);
    _applyOrderTypes();
    _loadQuick();
    _loadZatca();
    // تحديث عدّاد وقت الانتظار على شرائط التسليم
    // وتحديث مدة الوردية في الشريط العلوي
    _tick = Timer.periodic(const Duration(seconds: 15), (_) {
      if (mounted) setState(() {});
    });
    PrinterSettings.load(widget.sync.db).then((p) {
      if (mounted) setState(() => _printer = p);
    });
  }

  @override
  void dispose() {
    widget.sync.removeListener(_onSync);
    _tick?.cancel();
    super.dispose();
  }

  void _onSync() {
    setState(_applyOrderTypes);
    // حالة ربط الهيئة: تُحدَّث كل 10 دقائق على الأكثر (لا تُجلب مع كل مزامنة)
    if (_zatcaAt == null || DateTime.now().difference(_zatcaAt!) > const Duration(minutes: 10)) _loadZatca();
  }

  // ───── ربط الجهاز بالهيئة ─────

  ZatcaState? _zatca;
  DateTime? _zatcaAt;

  Future<void> _loadZatca() async {
    _zatcaAt = DateTime.now();
    try {
      final s = ZatcaState(await widget.sync.api.zatcaStatus());
      if (mounted) setState(() => _zatca = s);
    } catch (_) {
      // بدون إنترنت أو خادم أقدم: يبقى آخر وضع معروف
    }
  }

  Future<void> _zatcaLink() async {
    await showDialog(context: context, builder: (_) => ZatcaLinkDialog(sync: widget.sync, initial: _zatca));
    _loadZatca();
  }

  /// أنواع الطلب المفعّلة في إعدادات المنشأة بالترتيب؛ الأول افتراضي لكل طلب جديد
  List<OrderType> get _types {
    final names = widget.sync.menu?.store.orderTypes ?? const ['TAKEAWAY', 'DINE_IN', 'DELIVERY'];
    final list = [for (final n in names) ...OrderType.values.where((t) => t.name == n)];
    return list.isEmpty ? [OrderType.TAKEAWAY] : list;
  }

  void _applyOrderTypes() {
    final types = _types;
    cart.defaultType = types.first;
    cart.promotions = widget.sync.menu?.promotions ?? const [];
    // سلة فارغة: إن عُطّل النوع الحالي يُستخدم الافتراضي
    if (cart.isEmpty && !types.contains(cart.type)) cart.setChannel(types.first, null);
  }

  /// «الوردية منذ 9:05 ص · 2 س 15 د»
  String _shiftLabel() {
    final opened = DateTime.parse(widget.shift['openedAt'] as String).toLocal();
    final h12 = opened.hour % 12 == 0 ? 12 : opened.hour % 12;
    final at = '$h12:${opened.minute.toString().padLeft(2, '0')} ${opened.hour < 12 ? 'ص' : 'م'}';
    final d = DateTime.now().difference(opened);
    final dur = d.inHours > 0 ? tr('{0} س {1} د', [d.inHours, d.inMinutes % 60]) : tr('{0} د', [d.inMinutes]);
    final day = DateTime.now().day != opened.day ? ' (${opened.day}/${opened.month})' : '';
    return tr('الوردية منذ {0}{1} · {2}', [at, day, dur]);
  }

  /// يوم العمل الحالي على الجهاز (للطلبات بانتظار التسليم)
  String get _dayStartIso {
    final now = DateTime.now();
    final cutoff = widget.sync.menu?.store.dayCutoffMinutes ?? 240;
    var start = DateTime(now.year, now.month, now.day).add(Duration(minutes: cutoff));
    if (now.isBefore(start)) start = start.subtract(const Duration(days: 1));
    // طلب الليلة السابقة قد يبقى بانتظار التسليم بعد بداية اليوم: نوسّع ساعتين للخلف
    return start.subtract(const Duration(hours: 2)).toUtc().toIso8601String();
  }

  Future<void> _deliver(Map<String, dynamic> o) async {
    await widget.sync.db.markDelivered(o);
    widget.sync.pushNow();
    await _loadQuick();
    final car = [o['carColor'], o['carPlate']].whereType<String>().join(' ');
    _snack(tr('سُلّم الطلب {0}{1}', [o['orderNumber'], car.isEmpty ? '' : ' — $car']));
  }

  /// الطلبات المعلّقة + المفضلة المثبتة + الأكثر بيعًا آخر 14 يومًا (من هذا الجهاز)
  Future<void> _loadQuick() async {
    final db = widget.sync.db;
    final since = DateTime.now().subtract(const Duration(days: 14)).toUtc().toIso8601String();
    final held = await db.heldOrders();
    final pinned = await db.pinnedProducts();
    final top = await db.topProducts(since);
    final awaiting = await db.awaitingDelivery(_dayStartIso);
    if (!mounted) return;
    setState(() {
      _awaiting = awaiting;
      _held = held;
      _pinned = pinned;
      _top = top;
      // تبدأ الشاشة بالمفضلة إن وُجدت
      _categoryId ??= (pinned.isNotEmpty || top.isNotEmpty) ? _fav : null;
    });
  }

  Future<void> _togglePin(Product p) async {
    final list = [..._pinned];
    list.contains(p.id) ? list.remove(p.id) : list.add(p.id);
    await widget.sync.db.savePinnedProducts(list);
    setState(() => _pinned = list);
    _snack(list.contains(p.id) ? tr('أُضيف «{0}» للمفضلة', [p.label]) : tr('أُزيل «{0}» من المفضلة', [p.label]));
  }

  // ───── تعليق الطلب ─────

  Future<void> _hold({String? label}) async {
    if (cart.isEmpty) return;
    var name = label;
    if (name == null) {
      final c = TextEditingController();
      name = await showDialog<String>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(tr('تعليق الطلب')),
          content: TextField(
            controller: c,
            autofocus: true,
            decoration: InputDecoration(
              labelText: tr('اسم العميل أو ملاحظة (اختياري)'),
              hintText: tr('مثال: أحمد — ينتظر صديقه'),
            ),
            onSubmitted: (v) => Navigator.pop(ctx, v.trim()),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: Text(tr('رجوع'))),
            FilledButton.icon(
              icon: const Icon(Icons.pause_circle),
              onPressed: () => Navigator.pop(ctx, c.text.trim()),
              label: Text(tr('تعليق')),
            ),
          ],
        ),
      );
      if (name == null) return;
    }
    final entry = {
      'id': _uuid.v4(),
      'label': name,
      'createdAt': DateTime.now().toIso8601String(),
      'userId': widget.user.id,
      'userName': widget.user.name,
      'total': cart.total,
      'count': cart.lines.fold<int>(0, (s, l) => s + l.quantity),
      'tableName': cart.table?.name,
      'cart': cart.toHeld(),
    };
    final list = [..._held, entry];
    await widget.sync.db.saveHeldOrders(list);
    if (!mounted) return;
    setState(() {
      _held = list;
      cart.clear();
      _cartGen++;
    });
    _snack(tr('عُلّق الطلب{0} — السلة جاهزة لعميل جديد', [name.isEmpty ? '' : ' «$name»']));
  }

  Future<void> _showHeld(Menu menu) async {
    final picked = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (_) => _HeldDialog(
        held: _held,
        onDelete: (h) async {
          final list = _held.where((x) => x['id'] != h['id']).toList();
          await widget.sync.db.saveHeldOrders(list);
          setState(() => _held = list);
          return list;
        },
      ),
    );
    if (picked == null || !mounted) return;
    // السلة الحالية ليست فارغة: تُعلّق تلقائيًا كي لا تضيع
    if (!cart.isEmpty) await _hold(label: tr('معلّق تلقائيًا {0}', [TimeOfDay.now().format(context)]));
    final list = _held.where((x) => x['id'] != picked['id']).toList();
    await widget.sync.db.saveHeldOrders(list);
    late List<String> missing;
    setState(() {
      _held = list;
      missing = cart.restore((picked['cart'] as Map).cast<String, dynamic>(), menu);
      _cartGen++;
    });
    if (missing.isNotEmpty) _snack(tr('أصناف لم تعد في المنيو ولم تُسترجع: {0}', [missing.join('، ')]));
  }

  // ───── إضافة صنف ─────

  Future<void> _addProduct(Product p, Menu menu) async {
    final sizes = menu.sizes[p.id] ?? const <Product>[];
    // إضافات المقاس = إضافات المنتج الأب + الخاصة بالمقاس
    List<ModifierGroup> groupsOf(Product x) => {...p.modifierGroupIds, ...x.modifierGroupIds}
        .map((id) => menu.modifierGroups[id])
        .whereType<ModifierGroup>()
        .toList();
    if (sizes.length == 1) {
      // مقاس واحد متاح في الفرع: لا داعي للاختيار
      return _addProduct(sizes.first, menu);
    }
    if (sizes.isEmpty && groupsOf(p).isEmpty) {
      setState(() => cart.add(p, const []));
      return;
    }
    final picked = await showDialog<(Product, List<Modifier>)>(
      context: context,
      builder: (_) => _ModifierDialog(
        product: p,
        sizes: sizes,
        groupsOf: groupsOf,
        priceOf: cart.priceOf,
      ),
    );
    if (picked == null) return;
    setState(() => cart.add(picked.$1, picked.$2));
  }

  // ───── الدفع ─────

  /// ضغطة على طريقة: تدفع الإجمالي كاملًا بها، إلا إن طلبت رقم العملية فتفتح نافذة الدفع
  Future<void> _payWith(Tender t, Menu menu) async {
    if (cart.isEmpty) return;
    if (t.requiresRef) return _split(menu, only: t);
    await _pay([t.payment(_uuid.v4(), cart.total, DateTime.now().toUtc().toIso8601String())]);
  }

  /// تقسيم الدفع على أكثر من طريقة، مع النقد المستلم والباقي
  Future<void> _split(Menu menu, {Tender? only}) async {
    if (cart.isEmpty) return;
    final pays = await showDialog<List<Map<String, dynamic>>>(
      context: context,
      builder: (_) => _PayDialog(
        total: cart.total,
        tenders: only != null ? [only] : menu.tenders.where((t) => t.kind != 'ONLINE' || cart.provider != null).toList(),
        newId: _uuid.v4,
      ),
    );
    if (pays != null) await _pay(pays);
  }

  Future<void> _pay(List<Map<String, dynamic>> payments) async {
    if (cart.isEmpty) return;
    if (cart.type == OrderType.DINE_IN && cart.table == null) {
      _snack(tr('اختر الطاولة أولًا'));
      return;
    }
    final phone = cart.customerPhone.replaceAll(RegExp(r'\s'), '');
    if (phone.isNotEmpty && !RegExp(r'^(\+?966|0)?5\d{8}$').hasMatch(phone)) {
      _snack(tr('رقم الجوال غير صحيح (مثال: 0501234567)'));
      return;
    }
    final now = DateTime.now().toUtc().toIso8601String();
    final orderNumber = await widget.sync.db.nextOrderNumber();
    final invoice = await widget.sync.nextInvoice();
    final order = <String, dynamic>{
      'id': _uuid.v4(),
      ...invoice,
      'shiftId': widget.shift['id'],
      'userId': widget.user.id,
      if (cart.table != null) 'tableId': cart.table!.id,
      'orderNumber': orderNumber,
      'type': cart.type.name,
      if (cart.provider != null) 'deliveryProviderId': cart.provider!.id,
      'status': 'PAID',
      'subtotal': cart.subtotal,
      'discount': cart.discountNet,
      if (cart.discountById != null && cart.hasManualDiscount) 'discountById': cart.discountById,
      if (!cart.promo.isEmpty) 'promotions': cart.promo.snapshot,
      'vatAmount': cart.vat,
      'total': cart.total,
      'createdAt': now,
      'paidAt': now,
      if (cart.startedAt != null) 'startedAt': cart.startedAt!.toUtc().toIso8601String(),
      if (cart.carPlate.trim().isNotEmpty) 'carPlate': cart.carPlate.trim(),
      if (cart.carColor != null) 'carColor': cart.carColor,
      if (phone.isNotEmpty) 'customerPhone': phone,
      'items': [
        for (final l in cart.lines)
          {
            'id': l.id,
            'productId': l.product.id,
            'nameSnapshot': l.title,
            'quantity': l.quantity,
            'unitPrice': l.unitGross,
            'taxRateBp': l.product.taxRateBp,
            'lineTotal': l.lineNet,
            'modifiers': l.modifiers.map((m) => m.toJson()).toList(),
            if (l.notes != null) 'notes': l.notes,
          }
      ],
      'payments': payments,
    };
    final change = payments.fold<int>(0, (s, p) => s + ((p['tendered'] as int?) ?? (p['amount'] as int)) - (p['amount'] as int));

    // الحفظ المحلي أولًا — لا ننتظر الشبكة (والفاتورة تُوقَّع على الجهاز إن كان مربوطًا بالهيئة)
    await widget.sync.saveOrder(order, zatca: 'INVOICE');
    widget.sync.pushNow(); // بدون await: المزامنة في الخلفية
    final tableName = cart.table?.name;
    if (!mounted) return;
    setState(() {
      cart.clear();
      _cartGen++;
    });
    _loadQuick();
    if (change > 0) _snack(tr('الباقي للعميل: {0}', [formatSar(change)]));

    // TODO: توجيه الأصناف لطابعات الأقسام حسب kitchenStation
    // TODO (ZATCA المرحلة 2): تجزئة الفاتورة وتوقيعها قبل الطباعة
    await showDialog<void>(
      context: context,
      builder: (_) => ReceiptDialog(
        order: order,
        store: widget.sync.menu!.store,
        cashierName: widget.user.name,
        tableName: tableName,
        logo: widget.sync.logo,
        printer: _printer,
        openDrawer: payments.any((p) => p['method'] == 'CASH'),
      ),
    );
  }

  // ───── الطابعة ─────

  PrinterSettings _printer = PrinterSettings();

  Future<void> _printerSettings() async {
    final s = await showDialog<PrinterSettings>(
      context: context,
      builder: (_) => PrinterSettingsDialog(db: widget.sync.db, settings: _printer),
    );
    if (s != null) setState(() => _printer = s);
  }

  // ───── الخصم ─────

  Future<void> _discount() async {
    if (cart.isEmpty) return;
    final result = await showDialog<_DiscountChoice>(
      context: context,
      builder: (_) => _DiscountDialog(gross: cart.grossAfterPromo, hasDiscount: cart.hasManualDiscount),
    );
    if (result == null || !mounted) return;
    if (result.remove) {
      setState(cart.clearDiscount);
      return;
    }
    final approver = await authorize(
      context,
      sync: widget.sync,
      current: widget.user,
      permission: Perm.discount,
      action: result.percent != null
          ? tr('خصم {0}%', [result.percent])
          : tr('خصم {0}', [formatSar(result.fixed)]),
    );
    if (approver == null) return;
    setState(() => cart.setDiscount(
          percent: result.percent,
          fixed: result.fixed,
          approvedBy: approver.id,
        ));
  }

  // ───── حركات النقد ─────

  /// إخراج نقد من الدرج (إيداع بنكي، مصروف نثري) أو إدخاله (فكة)
  Future<void> _cashMove() async {
    final expected = await widget.sync.db.expectedCash(widget.shift);
    if (!mounted) return;
    final m = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (_) => _CashMoveDialog(available: expected),
    );
    if (m == null || !mounted) return;
    final approver = await authorize(
      context,
      sync: widget.sync,
      current: widget.user,
      permission: Perm.cashMove,
      action: '${cashReasons[m['reason']]} ${formatSar(m['amount'] as int)}',
    );
    if (approver == null || !mounted) return;
    final move = {
      ...m,
      'id': _uuid.v4(),
      'shiftId': widget.shift['id'],
      'userId': widget.user.id,
      if (approver.id != widget.user.id) 'approvedById': approver.id,
      'createdAt': DateTime.now().toUtc().toIso8601String(),
    };
    await widget.sync.db.saveCashMovement(move);
    widget.sync.pushNow();
    // فتح الدرج لإخراج النقد أو إدخاله
    if (_printer.configured) {
      try {
        await EscPosPrinter(_printer.host!, port: _printer.port).openDrawer();
      } catch (_) {}
    }
    if (!mounted) return;
    final now = await widget.sync.db.expectedCash(widget.shift);
    _snack(tr('{0}: {1} — المتوقع في الدرج الآن {2}', [tr(cashReasons[m['reason']] ?? ''), formatSar(m['amount'] as int), formatSar(now)]));
  }

  // ───── إغلاق الوردية ─────

  Future<void> _closeShift() async {
    final expected = await widget.sync.db.expectedCash(widget.shift);
    if (!mounted) return;
    if (!cart.isEmpty || _held.isNotEmpty) {
      final go = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(tr('طلبات غير مدفوعة')),
          content: Text([
            if (!cart.isEmpty) tr('في السلة طلب لم يُدفع ({0}).', [formatSar(cart.total)]),
            if (_held.isNotEmpty) tr('يوجد {0} طلب معلّق — يبقى محفوظًا على الجهاز للوردية التالية.', [_held.length]),
          ].join('\n')),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(tr('رجوع'))),
            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(tr('متابعة الإغلاق'))),
          ],
        ),
      );
      if (go != true || !mounted) return;
      if (!cart.isEmpty) await _hold(label: tr('من وردية {0}', [widget.user.name]));
      if (!mounted) return;
    }
    final c = TextEditingController();
    var endsDay = false;
    final counted = await showDialog<int>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setD) => AlertDialog(
          title: Text(tr('إغلاق الوردية')),
          content: Column(mainAxisSize: MainAxisSize.min, children: [
            Text(tr('النقد المتوقع في الدرج: {0}', [formatSar(expected)])),
            TextField(
              controller: c,
              keyboardType: TextInputType.number,
              decoration: InputDecoration(labelText: tr('النقد المعدود فعليًا (ريال)')),
            ),
            const SizedBox(height: 8),
            CheckboxListTile(
              contentPadding: EdgeInsets.zero,
              value: endsDay,
              onChanged: (v) => setD(() => endsDay = v ?? false),
              title: Text(tr('آخر وردية اليوم — إقفال يوم العمل')),
              subtitle: Text(tr('يُقفل اليوم فور الإغلاق ولو بعد منتصف الليل، وأي وردية تُفتح بعدها تتبع اليوم التالي.')),
            ),
          ]),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: Text(tr('إلغاء'))),
            FilledButton(
              onPressed: () => Navigator.pop(ctx, ((double.tryParse(c.text) ?? 0) * 100).round()),
              child: Text(endsDay ? tr('إغلاق وإقفال اليوم') : tr('إغلاق')),
            ),
          ],
        ),
      ),
    );
    if (counted == null) return;
    await widget.sync.db.saveShift({
      ...widget.shift,
      'closedAt': DateTime.now().toUtc().toIso8601String(),
      'closingCash': counted,
      'expectedCash': expected,
      if (endsDay) 'endsDay': true,
    });
    widget.sync.pushNow();
    if (!mounted) return;
    final diff = counted - expected;
    _snack(diff == 0 ? tr('الصندوق مطابق') : tr('فرق الصندوق: {0}', [formatSar(diff)]));
    Navigator.of(context).pop();
  }

  void _snack(String msg) =>
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));

  // ───── الواجهة ─────

  @override
  Widget build(BuildContext context) {
    final menu = widget.sync.menu;
    return Scaffold(
      appBar: AppBar(
        title: Row(children: [
          if (widget.sync.logo != null) ...[
            Image.memory(widget.sync.logo!, height: 36, fit: BoxFit.contain),
            const SizedBox(width: 12),
          ],
          Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            Text(widget.user.name),
            // بداية الوردية ومدتها بخط صغير
            Text(_shiftLabel(), style: Theme.of(context).textTheme.bodySmall?.copyWith(color: Theme.of(context).colorScheme.outline)),
          ]),
        ]),
        actions: [
          _SyncBadge(sync: widget.sync),
          TextButton.icon(
            icon: const Icon(Icons.receipt_long),
            label: Text(tr('الطلبات')),
            onPressed: () => Navigator.of(context).push(MaterialPageRoute(
              builder: (_) => OrdersScreen(sync: widget.sync, user: widget.user, shift: widget.shift),
            )),
          ),
          IconButton(
            tooltip: tr('حركة نقد: إيداع، مصروف نثري، فكة'),
            icon: const Icon(Icons.currency_exchange),
            onPressed: _cashMove,
          ),
          // يظهر فقط عند تفعيل الربط المباشر؛ برتقالي حتى يُربط الجهاز
          // م8: أحمر عند انتهاء الشهادة أو قربه الشديد، وبرتقالي قبل 30 يومًا
          if (_zatca?.enabled == true)
            IconButton(
              tooltip: _zatca!.certLevel != null
                  ? tr('شهادة الهيئة تحتاج تجديدًا — اضغط لإعادة الربط')
                  : _zatca!.linked ? tr('الجهاز مربوط بالهيئة') : tr('ربط الجهاز بالهيئة (فاتورة)'),
              icon: Icon(
                  _zatca!.certLevel != null ? Icons.gpp_maybe : _zatca!.linked ? Icons.verified : Icons.shield_outlined,
                  color: switch (_zatca!.certLevel) {
                    'expired' || 'urgent' => Colors.red.shade700,
                    'soon' => Colors.orange,
                    _ => _zatca!.linked ? Colors.green.shade700 : Colors.orange,
                  }),
              onPressed: _zatcaLink,
            ),
          IconButton(
            tooltip: tr('إعدادات الطابعة'),
            icon: Icon(Icons.print, color: _printer.configured ? null : Colors.orange),
            onPressed: _printerSettings,
          ),
          IconButton(
            tooltip: tr('إغلاق الوردية'),
            icon: const Icon(Icons.lock_clock),
            onPressed: _closeShift,
          ),
        ],
      ),
      body: menu == null
          ? Center(child: Text(tr('لا يوجد منيو محفوظ بعد — اتصل بالإنترنت مرة واحدة لتحميله')))
          : Row(children: [
              Expanded(flex: 3, child: _menuPanel(menu)),
              const VerticalDivider(width: 1),
              SizedBox(width: 360, child: _cartPanel(menu)),
            ]),
    );
  }

  static String _norm(String s) => s
      .replaceAll(RegExp('[أإآ]'), 'ا')
      .replaceAll('ة', 'ه')
      .replaceAll('ى', 'ي')
      .toLowerCase();

  Widget _menuPanel(Menu menu) {
    final hasFav = _pinned.isNotEmpty || _top.isNotEmpty;
    var catId = _categoryId ?? (menu.categories.isEmpty ? null : menu.categories.first.id);
    if (catId == _fav && !hasFav) catId = menu.categories.isEmpty ? null : menu.categories.first.id;
    final q = _norm(_search.text.trim());
    final List<Product> products;
    if (q.isNotEmpty) {
      final words = q.split(RegExp(r'\s+'));
      products = menu.gridProducts.where((p) => words.every(_norm(p.name).contains)).toList();
    } else if (catId == _fav) {
      // المثبتة أولًا بترتيب تثبيتها، ثم الأكثر بيعًا (المقاس المبيع يظهر بمنتجه الأب)
      final seen = <String>{};
      products = [
        for (final id in [..._pinned, ..._top])
          if (menu.shown(id) case final p? when seen.add(p.id)) p
      ];
    } else {
      products = menu.gridProducts.where((p) => p.categoryId == catId).toList();
    }
    return Column(children: [
      SizedBox(
        height: 56,
        child: ListView(
          scrollDirection: Axis.horizontal,
          padding: const EdgeInsets.all(8),
          children: [
            SizedBox(
              width: 190,
              child: TextField(
                controller: _search,
                onChanged: (_) => setState(() {}),
                decoration: InputDecoration(
                  isDense: true,
                  hintText: tr('بحث عن صنف'),
                  prefixIcon: const Icon(Icons.search, size: 20),
                  suffixIcon: _search.text.isEmpty
                      ? null
                      : IconButton(
                          icon: const Icon(Icons.close, size: 18),
                          onPressed: () => setState(_search.clear),
                        ),
                  border: const OutlineInputBorder(),
                ),
              ),
            ),
            const SizedBox(width: 4),
            if (hasFav)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4),
                child: ChoiceChip(
                  avatar: const Icon(Icons.star, size: 18, color: Colors.amber),
                  label: Text(tr('المفضلة')),
                  selected: q.isEmpty && catId == _fav,
                  onSelected: (_) => setState(() {
                    _categoryId = _fav;
                    _search.clear();
                  }),
                ),
              ),
            for (final c in menu.categories)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4),
                child: ChoiceChip(
                  label: Text(c.label),
                  selected: q.isEmpty && c.id == catId,
                  selectedColor: _hexColor(c.color)?.withValues(alpha: 0.25),
                  side: _hexColor(c.color) == null ? null : BorderSide(color: _hexColor(c.color)!),
                  onSelected: (_) => setState(() {
                    _categoryId = c.id;
                    _search.clear();
                  }),
                ),
              ),
          ],
        ),
      ),
      if (products.isEmpty)
        Expanded(
          child: Center(
            child: Text(q.isNotEmpty ? tr('لا يوجد صنف بهذا الاسم') : tr('لا أصناف هنا'),
                style: TextStyle(color: Theme.of(context).colorScheme.outline)),
          ),
        )
      else
      Expanded(
        child: GridView.extent(
          maxCrossAxisExtent: 170,
          padding: const EdgeInsets.all(8),
          mainAxisSpacing: 8,
          crossAxisSpacing: 8,
          childAspectRatio: 0.85,
          children: [
            for (final p in products) _productCard(p, menu),
          ],
        ),
      ),
    ]);
  }

  Widget _productCard(Product p, Menu menu) {
    Widget fallback() => Container(
          color: Theme.of(context).colorScheme.surfaceContainerHighest,
          alignment: Alignment.center,
          child: Text(p.label.characters.first,
              style: TextStyle(fontSize: 40, color: Theme.of(context).colorScheme.outline)),
        );
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () => _addProduct(p, menu),
        // ضغطة مطوّلة: تثبيت الصنف في المفضلة أو إزالته
        onLongPress: () => _togglePin(p),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Expanded(
            child: Stack(fit: StackFit.expand, children: [
              p.imageUrl == null
                  ? fallback()
                  : Image.network(
                      widget.sync.api.fileUrl(p.imageUrl!),
                      fit: BoxFit.cover,
                      // بدون إنترنت: تظهر الحرف الأول بدل الصورة، والبيع مستمر
                      errorBuilder: (_, __, ___) => fallback(),
                    ),
              if (_pinned.contains(p.id))
                const PositionedDirectional(
                  top: 4,
                  end: 4,
                  child: Icon(Icons.star, color: Colors.amber, size: 22, shadows: [Shadow(blurRadius: 3)]),
                ),
            ]),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(8, 6, 8, 8),
            child: Column(children: [
              Text(p.label,
                  textAlign: TextAlign.center,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600)),
              Text(_cardPrice(p, menu), style: TextStyle(color: Theme.of(context).colorScheme.primary)),
            ]),
          ),
        ]),
      ),
    );
  }

  /// سعر البطاقة: للمنتج ذي المقاسات «من» أقل سعر
  String _cardPrice(Product p, Menu menu) {
    final sizes = menu.sizes[p.id];
    if (sizes == null || sizes.isEmpty) return formatSar(cart.priceOf(p));
    final prices = sizes.map(cart.priceOf).toList()..sort();
    return prices.first == prices.last ? formatSar(prices.first) : tr('من {0}', [formatSar(prices.first)]);
  }

  static Color? _hexColor(String? hex) {
    if (hex == null || hex.length != 7) return null;
    final v = int.tryParse(hex.substring(1), radix: 16);
    return v == null ? null : Color(0xFF000000 | v);
  }

  static const _carColors = <String, Color>{
    'أبيض': Color(0xFFFFFFFF),
    'أسود': Color(0xFF111111),
    'فضي': Color(0xFFC0C4C8),
    'رمادي': Color(0xFF6B7075),
    'أحمر': Color(0xFFC62828),
    'أزرق': Color(0xFF1E5AA8),
    'أخضر': Color(0xFF2E7D32),
    'بيج': Color(0xFFD8C7A3),
  };

  String _waited(Map<String, dynamic> o) {
    final s = DateTime.now().difference(DateTime.parse(o['paidAt'] ?? o['createdAt'])).inSeconds;
    return '${s ~/ 60}:${(s % 60).toString().padLeft(2, '0')}';
  }

  /// شريط الطلبات المدفوعة بانتظار التسليم: ضغطة = تم التسليم
  Widget _awaitingStrip() {
    final theme = Theme.of(context);
    return Container(
      color: theme.colorScheme.secondaryContainer.withValues(alpha: 0.4),
      padding: const EdgeInsets.fromLTRB(8, 6, 8, 6),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(tr('بانتظار التسليم ({0}) — اضغط عند التسليم', [_awaiting.length]), style: theme.textTheme.labelMedium),
        const SizedBox(height: 4),
        SizedBox(
          height: 40,
          child: ListView(scrollDirection: Axis.horizontal, children: [
            for (final o in _awaiting)
              Padding(
                padding: const EdgeInsetsDirectional.only(end: 6),
                child: ActionChip(
                  avatar: CircleAvatar(
                    backgroundColor: _carColors[o['carColor']] ?? theme.colorScheme.surfaceContainerHighest,
                    child: const Icon(Icons.directions_car, size: 14, color: Colors.grey),
                  ),
                  label: Text([
                    '#${o['orderNumber']}',
                    if (o['carPlate'] != null) o['carPlate'],
                    _waited(o),
                  ].join(' · ')),
                  onPressed: () => _deliver(o),
                ),
              ),
          ]),
        ),
      ]),
    );
  }

  /// بيانات الدرايف ثرو: رقم السيارة ولونها وجوال العميل (اختيارية)
  Widget _driveThruFields() {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(8, 0, 8, 4),
      child: Column(children: [
        Row(children: [
          Expanded(
            child: TextFormField(
              key: ValueKey('plate$_cartGen'),
              initialValue: cart.carPlate,
              maxLength: 12,
              decoration: InputDecoration(isDense: true, counterText: '', labelText: tr('رقم السيارة'), prefixIcon: Icon(Icons.directions_car, size: 18)),
              onChanged: (v) => cart.carPlate = v,
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: TextFormField(
              key: ValueKey('phone$_cartGen'),
              initialValue: cart.customerPhone,
              keyboardType: TextInputType.phone,
              maxLength: 13,
              decoration: InputDecoration(isDense: true, counterText: '', labelText: tr('جوال العميل'), prefixIcon: Icon(Icons.phone, size: 18)),
              onChanged: (v) => cart.customerPhone = v,
            ),
          ),
        ]),
        const SizedBox(height: 6),
        Wrap(spacing: 6, runSpacing: 4, children: [
          for (final e in _carColors.entries)
            Tooltip(
              message: tr(e.key),
              child: InkWell(
                customBorder: const CircleBorder(),
                onTap: () => setState(() => cart.carColor = cart.carColor == e.key ? null : e.key),
                child: Container(
                  width: 30,
                  height: 30,
                  decoration: BoxDecoration(
                    color: e.value,
                    shape: BoxShape.circle,
                    border: Border.all(
                      color: cart.carColor == e.key ? theme.colorScheme.primary : theme.colorScheme.outlineVariant,
                      width: cart.carColor == e.key ? 3 : 1,
                    ),
                  ),
                  child: cart.carColor == e.key
                      ? Icon(Icons.check, size: 16, color: e.value.computeLuminance() > 0.5 ? Colors.black : Colors.white)
                      : null,
                ),
              ),
            ),
          if (cart.carColor != null) Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text(cart.carColor!, style: theme.textTheme.bodySmall),
          ),
        ]),
      ]),
    );
  }

  Widget _cartPanel(Menu menu) {
    final types = _types;
    return Column(children: [
      if (_awaiting.isNotEmpty) _awaitingStrip(),
      Padding(
        padding: const EdgeInsets.fromLTRB(8, 8, 8, 0),
        child: Row(children: [
          Expanded(
            child: OutlinedButton.icon(
              icon: const Icon(Icons.pause_circle_outline),
              label: Text(tr('تعليق')),
              onPressed: cart.isEmpty ? null : () => _hold(),
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Badge(
              isLabelVisible: _held.isNotEmpty,
              label: Text('${_held.length}'),
              child: SizedBox(
                width: double.infinity,
                child: OutlinedButton.icon(
                  icon: const Icon(Icons.playlist_play),
                  label: Text(tr('المعلّقة')),
                  onPressed: _held.isEmpty ? null : () => _showHeld(menu),
                ),
              ),
            ),
          ),
        ]),
      ),
      Padding(
        padding: const EdgeInsets.all(8),
        child: SegmentedButton<OrderType>(
          showSelectedIcon: false,
          segments: [
            for (final t in {...types, cart.type}) ButtonSegment(value: t, label: Text(tr(orderTypeLabels[t]!))),
          ],
          selected: {cart.type},
          onSelectionChanged: (s) => setState(() => cart.setChannel(s.first, cart.provider)),
        ),
      ),
      if (cart.type == OrderType.DRIVE_THRU) _driveThruFields(),
      if (cart.type == OrderType.DELIVERY)
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8),
          child: Wrap(spacing: 6, runSpacing: 6, children: [
            ChoiceChip(
              label: Text(tr('توصيل خاص')),
              selected: cart.provider == null,
              onSelected: (_) => setState(() => cart.setChannel(OrderType.DELIVERY, null)),
            ),
            for (final p in menu.deliveryProviders)
              ChoiceChip(
                label: Text(p.name),
                selected: cart.provider == p,
                onSelected: (_) => setState(() => cart.setChannel(OrderType.DELIVERY, p)),
              ),
          ]),
        ),
      if (cart.type == OrderType.DINE_IN)
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8),
          child: DropdownButton<DiningTable>(
            isExpanded: true,
            hint: Text(tr('اختر الطاولة')),
            value: cart.table,
            items: [for (final t in menu.tables) DropdownMenuItem(value: t, child: Text(t.name))],
            onChanged: (t) => setState(() => cart.table = t),
          ),
        ),
      Expanded(
        child: ListView(children: [
          for (final l in cart.lines)
            ListTile(
              dense: true,
              title: Text(l.label),
              subtitle: _lineSubtitle(l),
              trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                IconButton(
                  icon: const Icon(Icons.remove_circle_outline),
                  onPressed: () => setState(() {
                    if (--l.quantity == 0) cart.lines.remove(l);
                  }),
                ),
                Text('${l.quantity}'),
                IconButton(
                  icon: const Icon(Icons.add_circle_outline),
                  onPressed: () => setState(() => l.quantity++),
                ),
              ]),
            ),
        ]),
      ),
      const Divider(height: 1),
      Padding(
        padding: const EdgeInsets.all(12),
        child: Column(children: [
          if (cart.hasDiscount) ...[
            _totalRow(tr('قبل الخصم'), cart.grossBeforeDiscount),
            // العروض التلقائية: سطر لكل عرض باسمه
            for (final e in cart.promo.byPromo.entries)
              if (e.value.amount > 0)
                _totalRow(tr('عرض: {0}', [e.value.name]), -e.value.amount, color: Colors.green.shade700),
            if (cart.hasManualDiscount)
              _totalRow(
                cart.discountPercent != null ? tr('الخصم {0}%', [cart.discountPercent]) : tr('الخصم'),
                -cart.manualGross,
              ),
          ],
          _totalRow(tr('الصافي'), cart.subtotal),
          _totalRow(tr('ضريبة القيمة المضافة 15%'), cart.vat),
          _totalRow(tr('الإجمالي'), cart.total, bold: true),
          const SizedBox(height: 8),
          SizedBox(
            width: double.infinity,
            child: OutlinedButton.icon(
              icon: const Icon(Icons.percent),
              label: Text(cart.hasManualDiscount ? tr('تعديل الخصم') : tr('خصم')),
              onPressed: cart.isEmpty || cart.grossAfterPromo <= 0 ? null : _discount,
            ),
          ),
          const SizedBox(height: 8),
          _payButtons(menu),
        ]),
      ),
    ]);
  }

  static const _tenderIcons = {
    'CASH': Icons.payments,
    'CARD': Icons.credit_card,
    'ONLINE': Icons.phone_iphone,
    'OTHER': Icons.card_giftcard,
  };

  /// أزرار الدفع: الطرق المفعّلة (ضغطة = الإجمالي كاملًا) + تقسيم الدفع
  Widget _payButtons(Menu menu) {
    final off = cart.isEmpty;
    // أونلاين يظهر فقط لطلب مزود توصيل (المبلغ يُحصَّل عبر التطبيق)
    final shown = menu.tenders.where((t) => t.kind != 'ONLINE').toList();
    final online = menu.tenders.where((t) => t.kind == 'ONLINE').firstOrNull;
    Widget btn(Tender t, {bool primary = false, String? label}) {
      final child = FittedBox(child: Text(label ?? t.label));
      final icon = Icon(_tenderIcons[t.kind] ?? Icons.payment, size: 20);
      final onPressed = off ? null : () => _payWith(t, menu);
      return primary
          ? FilledButton.icon(icon: icon, label: child, onPressed: onPressed)
          : FilledButton.tonalIcon(icon: icon, label: child, onPressed: onPressed);
    }
    final buttons = <Widget>[
      if (cart.provider != null && online != null) btn(online, primary: true, label: tr('عبر {0}', [cart.provider!.name])),
      for (final (i, t) in shown.indexed) btn(t, primary: i == 0 && cart.provider == null),
      OutlinedButton.icon(
        icon: const Icon(Icons.call_split, size: 20),
        label: FittedBox(child: Text(tr('تقسيم الدفع'))),
        onPressed: off ? null : () => _split(menu),
      ),
    ];
    // صفوف من زرّين أو ثلاثة حسب العدد
    final perRow = buttons.length <= 4 ? 2 : 3;
    return Column(children: [
      for (var r = 0; r < buttons.length; r += perRow)
        Padding(
          padding: const EdgeInsets.only(bottom: 6),
          child: Row(children: [
            for (var k = r; k < r + perRow; k++) ...[
              if (k > r) const SizedBox(width: 6),
              Expanded(child: k < buttons.length ? SizedBox(height: 44, child: buttons[k]) : const SizedBox()),
            ],
          ]),
        ),
    ]);
  }

  /// سعر الوحدة، وتحته اسم العرض المطبّق على السطر وقيمة خصمه
  Widget _lineSubtitle(CartLine l) {
    final d = cart.promo.byLine[l.id] ?? 0;
    if (d <= 0) return Text(formatSar(l.unitGross));
    final names = (cart.promo.namesByLine[l.id] ?? const <String>[]).join(isEn ? ', ' : '، ');
    final green = Colors.green.shade700;
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text(formatSar(l.unitGross)),
      Row(children: [
        Icon(Icons.local_offer, size: 13, color: green),
        const SizedBox(width: 4),
        Flexible(child: Text('$names  ${formatSar(-d)}', style: TextStyle(color: green, fontWeight: FontWeight.w600, fontSize: 12))),
      ]),
    ]);
  }

  Widget _totalRow(String label, int amount, {bool bold = false, Color? color}) {
    final style = bold
        ? const TextStyle(fontSize: 20, fontWeight: FontWeight.bold)
        : (color != null ? TextStyle(color: color) : null);
    return Row(children: [
      Text(label, style: style),
      const Spacer(),
      Text(formatSar(amount), style: style),
    ]);
  }
}

class _SyncBadge extends StatelessWidget {
  const _SyncBadge({required this.sync});
  final SyncService sync;

  @override
  Widget build(BuildContext context) {
    final (icon, label, color) = switch (sync.state) {
      SyncState.online => (Icons.cloud_done, tr('متصل'), Colors.green),
      SyncState.syncing => (Icons.sync, tr('مزامنة…'), Colors.blue),
      SyncState.offline => (Icons.cloud_off, tr('بدون إنترنت'), Colors.orange),
    };
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12),
      child: Row(children: [
        Icon(icon, color: color),
        const SizedBox(width: 4),
        Text(sync.pending > 0 ? tr('{0} · {1} معلّق', [label, sync.pending]) : label),
      ]),
    );
  }
}

class _ModifierDialog extends StatefulWidget {
  const _ModifierDialog({required this.product, required this.sizes, required this.groupsOf, required this.priceOf});
  final Product product;
  /// مقاسات المنتج (فارغة = يُباع بنفسه)
  final List<Product> sizes;
  final List<ModifierGroup> Function(Product) groupsOf;
  final int Function(Product) priceOf;

  @override
  State<_ModifierDialog> createState() => _ModifierDialogState();
}

class _ModifierDialogState extends State<_ModifierDialog> {
  final Map<String, Set<Modifier>> _picked = {};
  Product? _size;

  Product? get _item => widget.sizes.isEmpty ? widget.product : _size;
  List<ModifierGroup> get _groups => widget.groupsOf(_item ?? widget.product);
  bool get _valid => _item != null && _groups.every((g) => (_picked[g.id]?.length ?? 0) >= g.minSelect);

  void _toggle(ModifierGroup g, Modifier m) {
    final set = _picked.putIfAbsent(g.id, () => <Modifier>{});
    setState(() {
      if (set.contains(m)) {
        set.remove(m);
      } else {
        if (g.maxSelect == 1) set.clear();
        if (set.length < g.maxSelect) set.add(m);
      }
    });
  }

  void _done() {
    final groups = {for (final g in _groups) g.id};
    Navigator.pop(context, (_item!, [
      for (final e in _picked.entries)
        if (groups.contains(e.key)) ...e.value
    ]));
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return AlertDialog(
      title: Text(widget.product.label),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (widget.sizes.isNotEmpty) ...[
              Text(tr('المقاس'), style: TextStyle(fontWeight: FontWeight.bold)),
              const SizedBox(height: 6),
              Wrap(spacing: 8, runSpacing: 8, children: [
                for (final z in widget.sizes)
                  ChoiceChip(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                    label: Column(mainAxisSize: MainAxisSize.min, children: [
                      Text(z.sizeName != null ? tr(z.sizeName!) : z.label, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600)),
                      Text(formatSar(widget.priceOf(z)), style: TextStyle(fontSize: 12, color: theme.colorScheme.primary)),
                    ]),
                    selected: _size == z,
                    onSelected: (_) {
                      setState(() => _size = z);
                      // مقاس بلا إضافات: الضغطة تكفي للإضافة
                      if (widget.groupsOf(z).isEmpty) _done();
                    },
                  ),
              ]),
              const SizedBox(height: 14),
            ],
            for (final g in _groups) ...[
              Text(g.minSelect > 0 ? tr('{0} (إلزامي)', [g.label]) : g.label,
                  style: const TextStyle(fontWeight: FontWeight.bold)),
              Wrap(spacing: 8, children: [
                for (final m in g.modifiers)
                  FilterChip(
                    label: Text(m.price > 0 ? '${m.label} +${formatSar(m.price)}' : m.label),
                    selected: _picked[g.id]?.contains(m) ?? false,
                    onSelected: (_) => _toggle(g, m),
                  ),
              ]),
              const SizedBox(height: 12),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('إلغاء'))),
        FilledButton(
          onPressed: _valid ? _done : null,
          child: Text(_item == null ? tr('اختر المقاس') : tr('إضافة {0}', [formatSar(widget.priceOf(_item!) + [for (final g in _groups) ...?_picked[g.id]].fold<int>(0, (s, m) => s + m.price))])),
        ),
      ],
    );
  }
}

class _DiscountChoice {
  const _DiscountChoice({this.percent, this.fixed = 0, this.remove = false});
  final int? percent;
  final int fixed;
  final bool remove;
}

class _DiscountDialog extends StatefulWidget {
  const _DiscountDialog({required this.gross, required this.hasDiscount});
  final int gross;
  final bool hasDiscount;

  @override
  State<_DiscountDialog> createState() => _DiscountDialogState();
}

class _DiscountDialogState extends State<_DiscountDialog> {
  final _amount = TextEditingController();
  String? _error;

  void _fixed() {
    final v = ((double.tryParse(_amount.text) ?? 0) * 100).round();
    if (v <= 0 || v > widget.gross) {
      setState(() => _error = tr('المبلغ بين 0.01 و {0}', [formatSar(widget.gross)]));
      return;
    }
    Navigator.pop(context, _DiscountChoice(fixed: v));
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(tr('خصم على الطلب')),
      content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(tr('نسبة مئوية')),
        const SizedBox(height: 8),
        Wrap(spacing: 8, runSpacing: 8, children: [
          for (final p in const [5, 10, 15, 20, 25, 50, 100])
            ActionChip(
              label: Text('$p%'),
              onPressed: () => Navigator.pop(context, _DiscountChoice(percent: p)),
            ),
        ]),
        const SizedBox(height: 16),
        Text(tr('أو مبلغ ثابت (شامل الضريبة)')),
        Row(children: [
          Expanded(
            child: TextField(
              controller: _amount,
              keyboardType: const TextInputType.numberWithOptions(decimal: true),
              decoration: InputDecoration(suffixText: tr('ر.س'), errorText: _error),
              onSubmitted: (_) => _fixed(),
            ),
          ),
          const SizedBox(width: 8),
          FilledButton(onPressed: _fixed, child: Text(tr('تطبيق'))),
        ]),
      ]),
      actions: [
        if (widget.hasDiscount)
          TextButton(
            onPressed: () => Navigator.pop(context, const _DiscountChoice(remove: true)),
            child: Text(tr('إزالة الخصم')),
          ),
        TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('إغلاق'))),
      ],
    );
  }
}

/// قائمة الطلبات المعلّقة على هذا الجهاز
class _HeldDialog extends StatefulWidget {
  const _HeldDialog({required this.held, required this.onDelete});
  final List<Map<String, dynamic>> held;
  final Future<List<Map<String, dynamic>>> Function(Map<String, dynamic>) onDelete;

  @override
  State<_HeldDialog> createState() => _HeldDialogState();
}

class _HeldDialogState extends State<_HeldDialog> {
  late List<Map<String, dynamic>> _list = widget.held;

  String _ago(String iso) {
    final m = DateTime.now().difference(DateTime.parse(iso)).inMinutes;
    if (m < 1) return tr('الآن');
    if (m < 60) return tr('منذ {0} د', [m]);
    if (m < 24 * 60) return tr('منذ {0} س', [m ~/ 60]);
    return tr('منذ {0} يوم', [m ~/ (24 * 60)]);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return AlertDialog(
      title: Text(tr('الطلبات المعلّقة ({0})', [_list.length])),
      content: SizedBox(
        width: 480,
        child: _list.isEmpty
            ? Text(tr('لا توجد طلبات معلّقة'))
            : ListView(shrinkWrap: true, children: [
                for (final h in _list.reversed)
                  Card(
                    child: ListTile(
                      onTap: () => Navigator.pop(context, h),
                      leading: const Icon(Icons.pause_circle),
                      title: Text((h['label'] as String?)?.isNotEmpty == true ? h['label'] : tr('بدون اسم')),
                      subtitle: Text([
                        ((h['cart'] as Map)['lines'] as List).map((l) => '${l['quantity']}× ${l['name']}').join(tr('، ')),
                        '${_ago(h['createdAt'])} · ${h['userName'] ?? ''}${h['tableName'] != null ? ' · ${h['tableName']}' : ''}',
                      ].join('\n')),
                      isThreeLine: true,
                      trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                        Text(formatSar(h['total'] as int), style: theme.textTheme.titleMedium),
                        IconButton(
                          tooltip: tr('حذف الطلب المعلّق'),
                          icon: Icon(Icons.delete_outline, color: theme.colorScheme.error),
                          onPressed: () async {
                            final ok = await showDialog<bool>(
                              context: context,
                              builder: (ctx) => AlertDialog(
                                title: Text(tr('حذف الطلب المعلّق؟')),
                                content: Text(tr('العميل لن يكمل الطلب. لا يُسجَّل كبيع ولا يُخصم من المخزون.')),
                                actions: [
                                  TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(tr('رجوع'))),
                                  FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(tr('حذف'))),
                                ],
                              ),
                            );
                            if (ok != true) return;
                            final list = await widget.onDelete(h);
                            setState(() => _list = list);
                          },
                        ),
                      ]),
                    ),
                  ),
              ]),
      ),
      actions: [TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('إغلاق')))],
    );
  }
}

/// نافذة الدفع المختلط: مبلغ لكل طريقة، والنقد بالمستلم من العميل (يُحسب الباقي)
class _PayDialog extends StatefulWidget {
  const _PayDialog({required this.total, required this.tenders, required this.newId});
  final int total;
  final List<Tender> tenders;
  final String Function() newId;

  @override
  State<_PayDialog> createState() => _PayDialogState();
}

class _PayDialogState extends State<_PayDialog> {
  late final _amount = {for (final t in widget.tenders) t: TextEditingController()};
  late final _ref = {for (final t in widget.tenders) t: TextEditingController()};

  @override
  void initState() {
    super.initState();
    // طريقة واحدة (تطلب رقم العملية): المبلغ كامل جاهز
    if (widget.tenders.length == 1) _amount[widget.tenders.first]!.text = _fmt(widget.total);
  }

  @override
  void dispose() {
    for (final c in [..._amount.values, ..._ref.values]) {
      c.dispose();
    }
    super.dispose();
  }

  static String _fmt(int h) => (h / 100).toStringAsFixed(2);
  int _val(Tender t) => ((double.tryParse(_amount[t]!.text.replaceAll(',', '.').trim()) ?? 0) * 100).round();

  int get _nonCash => widget.tenders.where((t) => !t.isCash).fold<int>(0, (s, t) => s + _val(t));
  int get _cashIn => widget.tenders.where((t) => t.isCash).fold<int>(0, (s, t) => s + _val(t));
  /// المتبقي على العميل (سالب = باقٍ له من النقد)
  int get _remaining => widget.total - _nonCash - _cashIn;
  int get _change => _remaining < 0 && _nonCash <= widget.total ? -_remaining : 0;

  String? get _problem {
    if (_nonCash > widget.total) return tr('مبالغ البطاقات أكبر من الإجمالي');
    if (_remaining > 0) return tr('المتبقي {0}', [formatSar(_remaining)]);
    for (final t in widget.tenders) {
      if (t.requiresRef && _val(t) > 0 && _ref[t]!.text.trim().isEmpty) return tr('أدخل رقم العملية لـ {0}', [t.label]);
    }
    if (widget.tenders.every((t) => _val(t) == 0)) return tr('أدخل المبالغ');
    return null;
  }

  void _fill(Tender t) {
    final rest = widget.total - widget.tenders.where((x) => x != t).fold<int>(0, (s, x) => s + _val(x));
    setState(() => _amount[t]!.text = _fmt(rest < 0 ? 0 : rest));
  }

  void _done() {
    final now = DateTime.now().toUtc().toIso8601String();
    // النقد المحتسب = الإجمالي − البطاقات، والزيادة باقٍ يُعاد للعميل
    var cashLeft = widget.total - _nonCash;
    final out = <Map<String, dynamic>>[];
    for (final t in widget.tenders) {
      final v = _val(t);
      if (v <= 0) continue;
      if (t.isCash) {
        final applied = v < cashLeft ? v : cashLeft;
        cashLeft -= applied;
        if (applied > 0) out.add(t.payment(widget.newId(), applied, now, tendered: v));
      } else {
        out.add(t.payment(widget.newId(), v, now, reference: _ref[t]!.text));
      }
    }
    Navigator.pop(context, out);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final problem = _problem;
    return AlertDialog(
      title: Text(tr('الدفع — {0}', [formatSar(widget.total)])),
      content: SizedBox(
        width: 420,
        child: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            for (final t in widget.tenders)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: Column(children: [
                  Row(children: [
                    SizedBox(width: 110, child: Text(t.label, style: const TextStyle(fontWeight: FontWeight.w600))),
                    Expanded(
                      child: TextField(
                        controller: _amount[t],
                        keyboardType: const TextInputType.numberWithOptions(decimal: true),
                        textDirection: TextDirection.ltr,
                        decoration: InputDecoration(
                          isDense: true,
                          border: const OutlineInputBorder(),
                          hintText: '0.00',
                          helperText: t.isCash ? tr('المستلم من العميل') : null,
                        ),
                        onChanged: (_) => setState(() {}),
                      ),
                    ),
                    const SizedBox(width: 6),
                    TextButton(onPressed: () => _fill(t), child: Text(tr('الباقي'))),
                  ]),
                  if (t.requiresRef && _val(t) > 0)
                    Padding(
                      padding: const EdgeInsetsDirectional.only(start: 110, top: 6),
                      child: TextField(
                        controller: _ref[t],
                        textDirection: TextDirection.ltr,
                        decoration: InputDecoration(isDense: true, border: OutlineInputBorder(), labelText: tr('رقم العملية')),
                        onChanged: (_) => setState(() {}),
                      ),
                    ),
                ]),
              ),
            const Divider(),
            Row(children: [
              Text(_change > 0 ? tr('الباقي للعميل') : tr('المتبقي'), style: theme.textTheme.titleMedium),
              const Spacer(),
              Text(
                formatSar(_change > 0 ? _change : (_remaining > 0 ? _remaining : 0)),
                style: theme.textTheme.titleLarge?.copyWith(
                  fontWeight: FontWeight.bold,
                  color: _change > 0 ? Colors.green.shade700 : (_remaining > 0 ? theme.colorScheme.error : null),
                ),
              ),
            ]),
            if (problem != null && _remaining <= 0)
              Align(alignment: AlignmentDirectional.centerStart, child: Text(problem, style: TextStyle(color: theme.colorScheme.error))),
          ]),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('إلغاء'))),
        FilledButton(onPressed: problem == null ? _done : null, child: Text(tr('تأكيد الدفع'))),
      ],
    );
  }
}

class _CashMoveDialog extends StatefulWidget {
  const _CashMoveDialog({required this.available});
  /// النقد المتوقع في الدرج الآن (لا يُخرج أكثر منه)
  final int available;

  @override
  State<_CashMoveDialog> createState() => _CashMoveDialogState();
}

class _CashMoveDialogState extends State<_CashMoveDialog> {
  String _type = 'OUT';
  String _reason = 'BANK_DEPOSIT';
  final _amount = TextEditingController();
  final _ref = TextEditingController();
  final _note = TextEditingController();

  @override
  void dispose() {
    _amount.dispose();
    _ref.dispose();
    _note.dispose();
    super.dispose();
  }

  int get _value => ((double.tryParse(_amount.text.replaceAll(',', '.').trim()) ?? 0) * 100).round();

  String? get _problem {
    if (_value <= 0) return tr('أدخل المبلغ');
    if (_type == 'OUT' && _value > widget.available) return tr('أكبر من النقد المتوقع في الدرج ({0})', [formatSar(widget.available)]);
    if (_reason.startsWith('OTHER') && _note.text.trim().isEmpty) return tr('اكتب سبب الحركة في الملاحظة');
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final reasons = _type == 'OUT' ? cashOutReasons : cashInReasons;
    final problem = _problem;
    return AlertDialog(
      title: Text(tr('حركة نقد في الدرج')),
      content: SizedBox(
        width: 420,
        child: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            SegmentedButton<String>(
              showSelectedIcon: false,
              segments: [
                ButtonSegment(value: 'OUT', icon: Icon(Icons.north_east), label: Text(tr('إخراج من الدرج'))),
                ButtonSegment(value: 'IN', icon: Icon(Icons.south_west), label: Text(tr('إدخال للدرج'))),
              ],
              selected: {_type},
              onSelectionChanged: (s) => setState(() {
                _type = s.first;
                _reason = _type == 'OUT' ? 'BANK_DEPOSIT' : 'FLOAT_IN';
              }),
            ),
            const SizedBox(height: 12),
            Wrap(spacing: 8, runSpacing: 8, children: [
              for (final e in reasons.entries)
                ChoiceChip(label: Text(tr(e.value)), selected: _reason == e.key, onSelected: (_) => setState(() => _reason = e.key)),
            ]),
            const SizedBox(height: 12),
            TextField(
              controller: _amount,
              autofocus: true,
              keyboardType: const TextInputType.numberWithOptions(decimal: true),
              textDirection: TextDirection.ltr,
              decoration: InputDecoration(
                labelText: tr('المبلغ (ريال)'),
                border: const OutlineInputBorder(),
                helperText: tr('المتوقع في الدرج الآن: {0}', [formatSar(widget.available)]),
              ),
              onChanged: (_) => setState(() {}),
            ),
            const SizedBox(height: 10),
            if (_reason != 'FLOAT_IN') ...[
              TextField(
                controller: _ref,
                textDirection: TextDirection.ltr,
                decoration: InputDecoration(
                  labelText: _reason == 'BANK_DEPOSIT' ? tr('رقم إيصال الإيداع') : tr('رقم الفاتورة أو الإيصال (اختياري)'),
                  border: const OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 10),
            ],
            TextField(
              controller: _note,
              decoration: InputDecoration(
                labelText: _reason.startsWith('OTHER') ? tr('السبب *') : tr('ملاحظة (اختياري)'),
                hintText: _reason == 'PETTY_EXPENSE' ? tr('مثل: شراء ثلج، أدوات تنظيف') : null,
                border: const OutlineInputBorder(),
              ),
              onChanged: (_) => setState(() {}),
            ),
            if (problem != null && _value > 0) ...[
              const SizedBox(height: 8),
              Text(problem, style: TextStyle(color: Theme.of(context).colorScheme.error)),
            ],
          ]),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('إلغاء'))),
        FilledButton(
          onPressed: problem != null
              ? null
              : () => Navigator.pop(context, <String, dynamic>{
                    'type': _type,
                    'reason': _reason,
                    'amount': _value,
                    if (_ref.text.trim().isNotEmpty) 'reference': _ref.text.trim(),
                    if (_note.text.trim().isNotEmpty) 'note': _note.text.trim(),
                  }),
          child: Text(_type == 'OUT' ? tr('إخراج') : tr('إدخال')),
        ),
      ],
    );
  }
}
