import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:uuid/uuid.dart';

import '../core/money.dart';
import '../core/permissions.dart';
import '../models/order_build.dart';
import '../models/cart.dart';
import '../models/cash.dart';
import '../models/menu.dart';
import '../retail/catalog.dart';
import '../retail/measure.dart';
import '../retail/scan_buffer.dart';
import '../sync/sync_service.dart';
import 'lang_button.dart';
import '../core/flat_icon.dart';
import '../core/svg_icon.dart';
import 'relink.dart';
import '../printing/escpos.dart';
import '../printing/receipt.dart';
import '../payments/terminal.dart';
import 'terminal_settings_dialog.dart';
import 'orders_screen.dart';
import 'printer_settings_dialog.dart';
import 'supply_screen.dart';
import 'petty_purchase_screen.dart';
import 'shift_summary.dart';
import 'zatca_link_dialog.dart';
import '../core/i18n.dart';
import '../core/app_theme.dart';

part 'sales/sales_view.dart';
part 'sales/item_dialogs.dart';
part 'sales/payment_dialogs.dart';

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
  static const _all = '__all';
  final _search = TextEditingController();
  List<Map<String, dynamic>> _held = [];
  List<String> _pinned = [];
  List<String> _top = [];
  /// طلبات الدرايف ثرو المدفوعة بانتظار التسليم
  List<Map<String, dynamic>> _awaiting = [];
  /// يتغير مع كل سلة جديدة (لإعادة تهيئة حقول السيارة والجوال)
  int _cartGen = 0;
  /// الدفع رُفض لأن رقم السيارة مطلوب ولم يُدخل: يُظهر الخطأ تحت الحقل
  bool _plateError = false;

  bool get _plateRequired =>
      cart.type == OrderType.DRIVE_THRU && (widget.sync.menu?.store.driveThruPlateRequired ?? false);

  /// إعداد المنشأة «رقم السيارة إلزامي»: يمنع الدفع حتى يُدخل
  bool _plateOk() {
    if (!_plateRequired || cart.carPlate.trim().isNotEmpty) return true;
    setState(() => _plateError = true);
    _snack(tr('رقم السيارة مطلوب في الدرايف ثرو'));
    return false;
  }
  Timer? _tick;

  @override
  void initState() {
    super.initState();
    widget.sync.addListener(_onSync);
    HardwareKeyboard.instance.addHandler(_onKey);
    _applyOrderTypes();
    _loadQuick();
    _loadZatca();
    WidgetsBinding.instance.addPostFrameCallback((_) => _warnStaleShift());
    // تحديث عدّاد وقت الانتظار على شرائط التسليم
    // وتحديث مدة الوردية في الشريط العلوي
    _tick = Timer.periodic(const Duration(seconds: 15), (_) {
      if (mounted) setState(() {});
    });
    PrinterSettings.load(widget.sync.db).then((p) {
      if (mounted) setState(() => _printer = p);
    });
    TerminalSettings.load(widget.sync.db).then((t) {
      if (mounted) setState(() => _useTerminal(t));
    });
  }

  @override
  void dispose() {
    widget.sync.removeListener(_onSync);
    HardwareKeyboard.instance.removeHandler(_onKey);
    _tick?.cancel();
    super.dispose();
  }

  /// الموظف الداخل بصلاحياته الحالية: تعديل دوره في اللوحة يصل مع المنيو ويسري فورًا بلا خروج ودخول.
  /// إن لم يعد في قائمة الفرع (حُذف أو نُقل) تبقى صلاحيات لحظة دخوله حتى يقفل الشاشة.
  StaffUser get _user {
    final id = widget.user.id;
    for (final u in widget.sync.menu?.users ?? const <StaffUser>[]) {
      if (u.id == id) return u;
    }
    return widget.user;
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
      final raw = await widget.sync.api.zatcaStatus();
      try {
        await widget.sync.recoverZatcaLink(raw);
      } catch (_) {}
      final s = ZatcaState(raw);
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
    cart.keepType = widget.sync.menu?.store.keepOrderType ?? false;
    cart.promotions = widget.sync.menu?.promotions ?? const [];
    // سلة فارغة: إن عُطّل النوع الحالي يُستخدم الافتراضي
    if (cart.isEmpty && !types.contains(cart.type)) cart.setChannel(types.first, null);
  }

  /// الوردية مفتوحة من يوم عمل سابق (أكثر من 12 ساعة وقبل بداية اليوم الحالي): مبيعاتها تُنسب لليوم القديم فلا تظهر في لوحة اليوم
  bool get _shiftStale {
    final opened = DateTime.tryParse(widget.shift['openedAt'] as String? ?? '')?.toLocal();
    if (opened == null) return false;
    final cutoff = widget.sync.menu?.store.dayCutoffMinutes ?? 240;
    final now = DateTime.now();
    var start = DateTime(now.year, now.month, now.day).add(Duration(minutes: cutoff));
    if (now.isBefore(start)) start = start.subtract(const Duration(days: 1));
    return opened.isBefore(start) && now.difference(opened).inHours >= 12;
  }

  bool _staleWarned = false;

  /// تنبيه مرة واحدة عند دخول شاشة البيع بوردية قديمة
  void _warnStaleShift() {
    if (_staleWarned || !_shiftStale || !mounted) return;
    _staleWarned = true;
    final opened = DateTime.parse(widget.shift['openedAt'] as String).toLocal();
    showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        icon: Icon(Icons.warning_amber_rounded, color: Theme.of(ctx).colorScheme.error, size: 36),
        title: Text(tr('الوردية مفتوحة من يوم سابق')),
        content: Text(tr(
            'هذه الوردية فُتحت في {0}/{1}. ما تبيعه الآن يُسجَّل على ذلك اليوم ولن يظهر في مبيعات اليوم في لوحة القيادة. أغلق الوردية وافتح وردية جديدة.',
            [opened.day, opened.month])),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: Text(tr('حسنًا')))],
      ),
    );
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
      // تبدأ الشاشة بتبويب «الكل» (يُحسب في لوحة المنيو حين يكون _categoryId فارغًا)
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
      'id': _uuid.v7(),
      'label': name,
      'createdAt': DateTime.now().toIso8601String(),
      'userId': _user.id,
      'userName': _user.name,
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
      _plateError = false;
    });
    _snack(tr('عُلّق الطلب{0} — السلة جاهزة لعميل جديد', [name.isEmpty ? '' : ' «$name»']));
  }

  /// رقابة: كل وحدة تُحذف من طلب لم يُدفع تُسجَّل (من، متى، ماذا، وإجمالي السلة قبل الحذف) وتُرسل مع المزامنة
  void _logRemoval(CartLine l) {
    unawaited(widget.sync.logCartRemoval({
      'id': _uuid.v4(),
      'userId': _user.id,
      'shiftId': widget.shift['id'],
      'productId': l.product.id,
      'name': l.title,
      'unitPrice': l.unitGross,
      'quantity': 1,
      'cartTotal': cart.total,
      'at': DateTime.now().toUtc().toIso8601String(),
    }));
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
      _plateError = false;
    });
    if (missing.isNotEmpty) _snack(tr('أصناف لم تعد في المنيو ولم تُسترجع: {0}', [missing.join('، ')]));
  }

  // ───── التجزئة: قارئ الباركود ─────

  final _scan = ScanBuffer();

  /// يلتقط القارئ عندما لا يكون حقل نص في التركيز (الحقل يستقبل الكتابة بنفسه، والبحث يعالج المسح عند Enter).
  /// لا يعمل إلا للمنشأة المفعّلة لها التجزئة، فشاشة المطاعم كما هي.
  bool _onKey(KeyEvent e) {
    final menu = widget.sync.menu;
    if (menu?.retail == null || e is! KeyDownEvent || !mounted) return false;
    // نافذة مفتوحة فوق الشاشة (دفع، إضافات…): لا نضيف للسلة من خلفها
    if (!(ModalRoute.of(context)?.isCurrent ?? false)) return false;
    final focus = FocusManager.instance.primaryFocus?.context;
    if (focus != null && (focus.widget is EditableText || focus.findAncestorWidgetOfExactType<EditableText>() != null)) return false;
    final now = DateTime.now();
    if (e.logicalKey == LogicalKeyboardKey.enter || e.logicalKey == LogicalKeyboardKey.numpadEnter) {
      final code = _scan.enter(now);
      if (code == null) return false;
      unawaited(_onScan(code, menu!));
      return true; // لا يضغط Enter زرًا في التركيز
    }
    final ch = e.character;
    if (ch != null && ch.length == 1) _scan.add(ch, now);
    return false;
  }

  /// يضيف ما قرأه القارئ (أو ما كُتب في البحث) للسلة. يعيد true إن كان باركودًا (صالحًا أو لا)
  Future<bool> _onScan(String raw, Menu menu) async {
    final r = resolveScan(raw, menu);
    switch (r) {
      case ScanInvalid():
        _snack(tr('قراءة غير صالحة — أعد المسح'));
      case ScanUnknown(:final code):
        _snack(tr('باركود غير معروف: {0}', [code]));
      case ScanItem(:final product, :final quantity):
        setState(() => cart.addScanned(product, quantity));
        if (quantity > 1) _snack(tr('أُضيف «{0}» × {1}', [product.label, quantity]));
      case ScanMeasured(:final product, :final milli, :final code):
        if (!await _confirmRepeatLabel(code)) return true;
        setState(() => cart.addMeasured(product, milli, scanCode: code));
      case ScanPriced(:final product, :final price, :final code):
        if (!await _confirmRepeatLabel(code)) return true;
        setState(() => cart.addLabelPriced(product, price, code));
    }
    return true;
  }

  /// الملصق نفسه ممسوح بالفعل: غالبًا مسح مرتين بالخطأ، ونادرًا قطعتان بوزن وسعر متطابقين
  Future<bool> _confirmRepeatLabel(String code) async {
    if (!cart.hasLabel(code)) return true;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(tr('الملصق ممسوح بالفعل')),
        content: Text(tr('هذا الملصق موجود في السلة. هل هي قطعة ثانية فعلًا؟')),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(tr('لا، تجاهل'))),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(tr('نعم، أضفها'))),
        ],
      ),
    );
    return ok ?? false;
  }

  // ───── إضافة صنف ─────

  Future<void> _addProduct(Product p, Menu menu) async {
    // صنف بالقياس من الشاشة (بلا ملصق): يُكتب وزنه
    if (p.byMeasure && (menu.sizes[p.id] ?? const <Product>[]).isEmpty) {
      final milli = await showDialog<int>(
        context: context,
        builder: (_) => _MeasureDialog(product: p, unitPrice: cart.priceOf(p)),
      );
      if (milli != null && mounted) setState(() => cart.addMeasured(p, milli));
      return;
    }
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
    if (cart.isEmpty || !_plateOk()) return;
    if (t.requiresRef || (t.kind == 'CARD' && _terminal != null)) return _split(menu, only: t);
    await _pay([t.payment(_uuid.v7(), cart.total, DateTime.now().toUtc().toIso8601String())]);
  }

  /// تقسيم الدفع على أكثر من طريقة، مع النقد المستلم والباقي
  Future<void> _split(Menu menu, {Tender? only}) async {
    if (cart.isEmpty || !_plateOk()) return;
    final pays = await showDialog<List<Map<String, dynamic>>>(
      context: context,
      barrierDismissible: _terminal == null,
      builder: (_) => _PayDialog(
        terminal: _terminal,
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
    if (phone.isNotEmpty && !validPhone(phone)) {
      _snack(activeCountry.code == 'SA' ? tr('رقم الجوال غير صحيح (مثال: 0501234567)') : tr('رقم الجوال غير صحيح'));
      return;
    }
    final now = DateTime.now().toUtc().toIso8601String();
    final orderNumber = await widget.sync.db.nextOrderNumber();
    final invoice = await widget.sync.nextInvoice();
    final order = paidOrderMap(
      cart: cart, id: _uuid.v7(), invoice: invoice, shiftId: widget.shift['id'], userId: _user.id,
      orderNumber: orderNumber, payments: payments, now: now, phone: phone,
    );
    final change = payments.fold<int>(0, (s, p) => s + ((p['tendered'] as int?) ?? (p['amount'] as int)) - (p['amount'] as int));

    // الحفظ المحلي أولًا — لا ننتظر الشبكة (والفاتورة تُوقَّع على الجهاز إن كان مربوطًا بالهيئة)
    await widget.sync.saveOrder(order, zatca: 'INVOICE');
    widget.sync.pushNow(); // بدون await: المزامنة في الخلفية
    final tableName = cart.table?.name;
    if (!mounted) return;
    setState(() {
      cart.clear();
      _cartGen++;
      _plateError = false;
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
        cashierName: _user.name,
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

  // ───── جهاز الشبكة ─────

  TerminalSettings _terminalSettings = TerminalSettings();
  PaymentTerminal? _terminal;

  void _useTerminal(TerminalSettings t) {
    _terminalSettings = t;
    _terminal = t.create(db: widget.sync.db);
  }

  Future<void> _terminalSetup() async {
    final s = await showDialog<TerminalSettings>(
      context: context,
      builder: (_) => TerminalSettingsDialog(db: widget.sync.db, settings: _terminalSettings),
    );
    if (s != null) setState(() => _useTerminal(s));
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
      current: _user,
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
      builder: (_) => _CashMoveDialog(available: expected, blind: widget.sync.menu?.store.blindCashCount ?? false),
    );
    if (m == null || !mounted) return;
    final approver = await authorize(
      context,
      sync: widget.sync,
      current: _user,
      permission: Perm.cashMove,
      action: '${cashReasons[m['reason']]} ${formatSar(m['amount'] as int)}',
    );
    if (approver == null || !mounted) return;
    final move = {
      ...m,
      'id': _uuid.v7(),
      'shiftId': widget.shift['id'],
      'userId': _user.id,
      if (approver.id != _user.id) 'approvedById': approver.id,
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
    // العدّ الأعمى: لا يُكشف المتوقع (حركة نقد بهللة كانت تكفي لمعرفته قبل الإغلاق)
    _snack((widget.sync.menu?.store.blindCashCount ?? false)
        ? tr('{0}: {1}', [tr(cashReasons[m['reason']] ?? ''), formatSar(m['amount'] as int)])
        : tr('{0}: {1} — المتوقع في الدرج الآن {2}', [tr(cashReasons[m['reason']] ?? ''), formatSar(m['amount'] as int), formatSar(now)]));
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
      if (!cart.isEmpty) await _hold(label: tr('من وردية {0}', [_user.name]));
      if (!mounted) return;
    }
    final blind = widget.sync.menu?.store.blindCashCount ?? false;
    final c = TextEditingController();
    var endsDay = false;
    int? counted;
    // المعدود إلزامي (الفراغ ليس صفرًا)، وعند وجود فرق: تأكيد أو رجوع للعدّ قبل الإغلاق النهائي
    while (true) {
      counted = await showDialog<int>(
        context: context,
        builder: (ctx) => StatefulBuilder(
          builder: (ctx, setD) {
            final value = double.tryParse(c.text.replaceAll(',', '.').trim());
            return AlertDialog(
              title: Text(tr('إغلاق الوردية')),
              content: Column(mainAxisSize: MainAxisSize.min, children: [
                Text(blind
                    ? tr('عُدّ النقد في الدرج وأدخل المبلغ. يظهر الفرق بعد الإدخال.')
                    : tr('النقد المتوقع في الدرج: {0}', [formatSar(expected)])),
                TextField(
                  controller: c,
                  autofocus: true,
                  keyboardType: const TextInputType.numberWithOptions(decimal: true),
                  decoration: InputDecoration(labelText: tr('النقد المعدود فعليًا (ريال)')),
                  onChanged: (_) => setD(() {}),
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
                  onPressed: value != null && value >= 0 ? () => Navigator.pop(ctx, (value * 100).round()) : null,
                  child: Text(endsDay ? tr('إغلاق وإقفال اليوم') : tr('إغلاق')),
                ),
              ],
            );
          },
        ),
      );
      if (counted == null || !mounted) return;
      final diff = counted - expected;
      // العدّ الأعمى: المعدود الأول نهائي بلا كشف المتوقع (وإلا يرى الكاشير المتوقع ثم يعيد العدّ ليطابقه)
      if (blind) {
        final countedNow = counted;
        final sure = await showDialog<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: Text(tr('تأكيد المبلغ المعدود')),
            content: Text(tr('سيُسجَّل {0} مبلغًا معدودًا نهائيًا، ويظهر الفرق في تقرير الإغلاق.', [formatSar(countedNow)])),
            actions: [
              TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(tr('تعديل المبلغ'))),
              FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(tr('تأكيد الإغلاق'))),
            ],
          ),
        );
        if (sure == true) break;
        if (!mounted) return;
        continue;
      }
      if (diff == 0) break;
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          icon: Icon(Icons.warning_amber, color: diff < 0 ? Colors.red.shade700 : Colors.orange.shade800, size: 36),
          title: Text(diff < 0 ? tr('عجز في الصندوق: {0}', [formatSar(-diff)]) : tr('زيادة في الصندوق: {0}', [formatSar(diff)])),
          content: Text(tr('المعدود {0} والمتوقع {1}. أعد عدّ النقد قبل الإغلاق — بعد الإغلاق لا يُصحَّح المبلغ إلا من لوحة التحكم.', [formatSar(counted!), formatSar(expected)])),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(tr('رجوع للعدّ'))),
            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(tr('تأكيد الإغلاق'))),
          ],
        ),
      );
      if (confirmed == true) break;
      if (!mounted) return;
    }
    await widget.sync.db.saveShift({
      ...widget.shift,
      'closedAt': DateTime.now().toUtc().toIso8601String(),
      'closingCash': counted,
      'expectedCash': expected,
      if (endsDay) 'endsDay': true,
    });
    // تقرير Z قبل الخروج لشاشة الدخول: أرقام الوردية والفرق، وحالة إرسالها للخادم
    final totals = await ShiftTotals.load(widget.sync, widget.shift);
    widget.sync.pushNow();
    if (!mounted) return;
    await showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => AlertDialog(
        title: Text(tr('تقرير إغلاق الوردية (Z)')),
        content: SizedBox(
          width: 380,
          child: SingleChildScrollView(
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              Align(alignment: AlignmentDirectional.centerStart, child: Text(_shiftLabel(), style: Theme.of(ctx).textTheme.bodySmall)),
              const SizedBox(height: 8),
              ShiftSummary(totals, counted: counted),
              const Divider(),
              SyncLine(widget.sync),
            ]),
          ),
        ),
        actions: [FilledButton(onPressed: () => Navigator.pop(ctx), child: Text(tr('تم')))],
      ),
    );
    if (!mounted) return;
    Navigator.of(context).pop();
  }

  void _snack(String msg) =>
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));

  // ───── الواجهة ─────

  /// التصميم مرسوم على لوحة 1920 بكسل. على الشاشات الأضيق (مثل ويندوز بتكبير 125% فيصير العرض المنطقي 1536)
  /// نرسم الشاشة على لوحة 1920 ثم نصغّرها بنسبة واحدة فتبقى كل الأحجام بنفس نسب التصميم.
  @override
  Widget build(BuildContext context) {
    final mq = MediaQuery.of(context);
    final w = mq.size.width, h = mq.size.height;
    final s = w >= 1400 ? (w / 1920).clamp(0.7, 1.0) : 1.0;
    if (s > 0.999) return _scaffold(context);
    final vw = w / s, vh = h / s;
    return ClipRect(
      child: FittedBox(
        fit: BoxFit.fill,
        child: SizedBox(
          width: vw,
          height: vh,
          child: MediaQuery(data: mq.copyWith(size: Size(vw, vh)), child: Builder(builder: _scaffold)),
        ),
      ),
    );
  }

  Widget _scaffold(BuildContext context) {
    final menu = widget.sync.menu;
    final d = PosDesign.of(context);
    final pc = PosColors.of(context);
    final wide = !_compactBar(context);
    return Scaffold(
      appBar: AppBar(
        toolbarHeight: 76,
        backgroundColor: Colors.transparent,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        scrolledUnderElevation: 0,
        flexibleSpace: DecoratedBox(decoration: BoxDecoration(gradient: pc.pageBg)),
        // الرجوع لشاشة الرمز لتبديل الكاشير؛ الوردية لا تُغلق (الإغلاق من زر القفل)
        leadingWidth: 76,
        leading: FlatIconButton(
          bare: true,
          svg: PosSvg.back,
          strokeWidth: 2,
          tooltip: tr('تبديل الكاشير — الوردية تبقى مفتوحة'),
          onPressed: () => Navigator.maybePop(context),
        ),
        titleSpacing: 0,
        title: Row(children: [
          if (widget.sync.logo != null) ...[
            Image.memory(widget.sync.logo!, height: 36, fit: BoxFit.contain),
            const SizedBox(width: 12),
          ],
          Flexible(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
              // الفرع ثم الكاشير: في المكتب الواحد عدة أجهزة لفروع مختلفة أحيانًا
              Text.rich(
                TextSpan(children: [
                  if ((widget.sync.menu?.store.branchName ?? '').isNotEmpty) TextSpan(text: '${widget.sync.menu!.store.branchName} • '),
                  TextSpan(text: _user.name),
                ]),
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: wide ? 26 : 18, fontWeight: FontWeight.w700, color: d.text),
              ),
              // بداية الوردية ومدتها بخط صغير
              Text(_shiftStale ? '⚠ ${_shiftLabel()}' : _shiftLabel(),
                  style: TextStyle(fontSize: 15, color: _shiftStale ? Theme.of(context).colorScheme.error : d.sub, fontWeight: _shiftStale ? FontWeight.w700 : null)),
            ]),
          ),
        ]),
        actions: [
          _SyncBadge(sync: widget.sync),
          // «الطلبات» مع عدّاد الطلبات المعلّقة للرفع
          FlatIconButton(
            tooltip: tr('الطلبات'),
            svg: PosSvg.orders,
            badge: widget.sync.pending,
            onPressed: () => Navigator.of(context).push(MaterialPageRoute(
              builder: (_) => OrdersScreen(sync: widget.sync, user: _user, shift: widget.shift),
            )),
          ),
          const BarDivider(),
          // على الشاشات الضيقة (آيباد عمودي، نافذة صغيرة) تُجمع الأدوات الثانوية في «المزيد»
          // حتى لا يُقص منها شيء؛ حالة الهيئة تبقى ظاهرة لأنها تنبيه
          if (_compactBar(context))
            PopupMenuButton<VoidCallback>(
              tooltip: tr('المزيد'),
              icon: Badge(
                isLabelVisible: !_printer.configured,
                backgroundColor: Colors.orange,
                smallSize: 8,
                child: const Icon(Icons.more_vert),
              ),
              onSelected: (fn) => fn(),
              itemBuilder: (_) => [
                for (final a in _toolActions())
                  PopupMenuItem(value: a.onTap, child: ListTile(leading: SvgIcon(a.svg, size: 24, color: d.text), title: Text(a.label), dense: true, contentPadding: EdgeInsets.zero)),
              ],
            )
          else ...[
            // التوريد، حركة النقد، المشتريات | جهاز الشبكة، الطابعة (بنقاط الحالة)
            for (final a in _toolActions().where((a) => !a.status)) FlatIconButton(tooltip: a.label, svg: a.svg, onPressed: a.onTap),
            const BarDivider(),
            for (final a in _toolActions().where((a) => a.status)) FlatIconButton(tooltip: a.label, svg: a.svg, dot: a.color, onPressed: a.onTap),
          ],
          if (_zatca?.enabled == true)
            FlatIconButton(
              tooltip: _zatca!.certLevel != null
                  ? tr('شهادة الهيئة تحتاج تجديدًا — اضغط لإعادة الربط')
                  : _zatca!.linked ? tr('الجهاز مربوط بالهيئة') : tr('ربط الجهاز بالهيئة (فاتورة)'),
              svg: _zatca!.certLevel == null && _zatca!.linked ? PosSvg.shield : PosSvg.shieldWarn,
              dot: _zatca!.certLevel == null && _zatca!.linked
                  ? const Color(0xFF22C55E)
                  : switch (_zatca!.certLevel) {
                      'expired' || 'urgent' => const Color(0xFFEF4444),
                      _ => const Color(0xFFF59E0B),
                    },
              onPressed: _zatcaLink,
            ),
          const BarDivider(),
          // تبديل الثيم ثم اللغة ثم قفل الوردية (بترتيب التصميم)
          ValueListenableBuilder<String>(
            valueListenable: appTheme,
            builder: (_, name, __) => FlatIconButton(
              tooltip: name == 'violet' ? tr('الثيم الفاتح') : tr('الثيم البنفسجي'),
              svg: name == 'violet' ? PosSvg.sun : PosSvg.moon,
              onPressed: () => setAppTheme(widget.sync.db, name == 'violet' ? 'light' : 'violet'),
            ),
          ),
          LangButton(db: widget.sync.db, compact: true),
          FlatIconButton(tooltip: tr('إغلاق الوردية'), svg: PosSvg.lock, onPressed: _closeShift),
          const SizedBox(width: 18),
        ],
      ),
      body: Column(children: [
        DeviceRejectedBanner(sync: widget.sync, action: false),
        UnlinkRequestBanner(sync: widget.sync, showCode: false),
        Expanded(child: menu == null
          ? Center(child: Text(tr('لا يوجد منيو محفوظ بعد — اتصل بالإنترنت مرة واحدة لتحميله')))
          : DecoratedBox(
              decoration: BoxDecoration(gradient: PosColors.of(context).pageBg),
              child: Column(children: [
                Expanded(
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(24, 4, 24, 0),
                    child: LayoutBuilder(builder: (context, c) {
                      // السلة 580 بكسل في 1920 (نحو 31%)، وتضيق حتى 372 على الشاشات الصغيرة
                      final cartW = (c.maxWidth * 0.31).clamp(372.0, 580.0);
                      return Row(children: [
                        Expanded(child: _menuPanel(menu)),
                        const SizedBox(width: 20),
                        SizedBox(width: cartW, child: _cartCard(_cartPanel(menu))),
                      ]);
                    }),
                  ),
                ),
                _payBar(menu),
              ]),
            )),
      ]),
    );
  }

  /// شريط الأدوات المختصر تحت 1200 بكسل
  bool _compactBar(BuildContext context) => MediaQuery.sizeOf(context).width < 1200;

  /// أدوات الشريط الثانوية بترتيب ثابت
  List<({IconData icon, SvgIconData svg, bool status, String label, Color? color, VoidCallback onTap})> _toolActions() => [
        if (_user.can(Perm.supplyRequest) || _user.can(Perm.supplyReceive))
          (
            icon: Icons.local_shipping_outlined,
            svg: PosSvg.truck, status: false,
            label: tr('التوريد من المستودع'),
            color: null,
            onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => SupplyScreen(sync: widget.sync, user: _user))),
          ),
        (icon: Icons.currency_exchange, svg: PosSvg.cashMove, status: false, label: tr('حركة نقد: إيداع، مصروف نثري، فكة'), color: null, onTap: _cashMove),
        if (_user.can(Perm.cashMove))
          (
            icon: Icons.shopping_basket_outlined,
            svg: PosSvg.basket, status: false,
            label: tr('مشتريات نقدية للفرع (بقالة)'),
            color: null,
            onTap: () => Navigator.of(context).push(MaterialPageRoute(
                  builder: (_) => PettyPurchaseScreen(
                    sync: widget.sync,
                    user: _user,
                    shift: widget.shift,
                    openDrawer: () async {
                      if (_printer.configured) await EscPosPrinter(_printer.host!, port: _printer.port).openDrawer();
                    },
                  ),
                )),
          ),
        (icon: Icons.contactless_outlined, svg: PosSvg.terminal, status: true, label: tr('جهاز الشبكة'), color: _terminal == null ? null : const Color(0xFF22C55E), onTap: _terminalSetup),
        (icon: Icons.print_outlined, svg: PosSvg.printer, status: true, label: tr('إعدادات الطابعة'), color: _printer.configured ? const Color(0xFF22C55E) : const Color(0xFFF59E0B), onTap: _printerSettings),
      ];

  /// setState للعرض في sales/sales_view.dart (setState محمي لا يُستدعى من extension)
  void _update(VoidCallback fn) => setState(fn);
}
