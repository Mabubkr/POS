import 'package:uuid/uuid.dart';
import '../core/money.dart';
import 'menu.dart';
import '../core/i18n.dart';

const _uuid = Uuid();

enum OrderType { DRIVE_THRU, DINE_IN, TAKEAWAY, DELIVERY }

const orderTypeLabels = {
  OrderType.DRIVE_THRU: 'درايف ثرو',
  OrderType.TAKEAWAY: 'سفري',
  OrderType.DINE_IN: 'محلي',
  OrderType.DELIVERY: 'توصيل',
};

class CartLine {
  final String id = _uuid.v4();
  final Product product;
  final List<Modifier> modifiers;
  int quantity;
  String? notes;
  /// الكمية التي أُرسلت للمطبخ (للطلبات المفتوحة: يُرسل الفرق فقط عند الإضافة)
  int sentQty = 0;

  /// سعر الصنف حسب قناة البيع (محلي/سفري/توصيل/مزود)
  int basePrice;

  CartLine(this.product, {this.modifiers = const [], this.quantity = 1, int? basePrice})
      : basePrice = basePrice ?? product.price;

  /// سعر الوحدة شاملًا الإضافات والضريبة
  int get unitGross => basePrice + modifiers.fold(0, (s, m) => s + m.price);
  int get lineGross => unitGross * quantity;
  int get lineNet => netFromGross(lineGross, product.taxRateBp);
  int get lineVat => lineGross - lineNet;

  /// الاسم بلغة الواجهة للعرض في السلة (title يبقى عربيًا للفاتورة)
  String get label => modifiers.isEmpty
      ? (isEn ? product.label : (product.shortName ?? product.name))
      : '${isEn ? product.label : (product.shortName ?? product.name)} (${modifiers.map((m) => m.label).join(isEn ? ', ' : '، ')})';
  String get title => modifiers.isEmpty
      ? (product.shortName ?? product.name)
      : '${product.shortName ?? product.name} (${modifiers.map((m) => m.name).join('، ')})';
}

/// السلة الحالية. الأسعار في المنيو شاملة الضريبة؛ نفصل الصافي والضريبة لكل سطر
/// بحيث: subtotal + vat == total دائمًا (وهذا ما يتحقق منه الخادم).
class Cart {
  final List<CartLine> lines = [];
  /// أسطر أُرسلت للمطبخ ثم حُذفت من السلة (تُطبع لها تذكرة إلغاء)
  final List<CartLine> removedSent = [];
  /// النوع الافتراضي لكل طلب جديد (أول نوع مفعّل في إعدادات المنشأة)
  OrderType defaultType = OrderType.TAKEAWAY;
  late OrderType type = defaultType;
  DiningTable? table;

  // ───── الدرايف ثرو ووقت الخدمة ─────
  String carPlate = '';
  String? carColor;
  String customerPhone = '';
  /// وقت إضافة أول صنف (بداية الطلب)
  DateTime? startedAt;
  DeliveryProvider? provider; // لطلبات التوصيل عبر تطبيق

  int priceOf(Product p) => channelPrice(p, type.name, type == OrderType.DELIVERY ? provider : null);

  /// تغيير القناة يعيد تسعير كل الأسطر
  void setChannel(OrderType t, DeliveryProvider? p) {
    type = t;
    provider = t == OrderType.DELIVERY ? p : null;
    if (t != OrderType.DINE_IN) table = null;
    for (final l in lines) {
      l.basePrice = priceOf(l.product);
    }
  }

  // ───── الخصم: نسبة مئوية أو مبلغ ثابت (شامل الضريبة) ─────
  int? discountPercent; // 10 = 10%
  int discountFixed = 0; // بالهللة
  String? discountById; // من وافق على الخصم

  bool get isEmpty => lines.isEmpty;
  bool get hasDiscount => discountGross > 0;

  /// الإجمالي قبل الخصم (شامل الضريبة)
  int get grossBeforeDiscount => lines.fold(0, (s, l) => s + l.lineGross);
  int get _netBeforeDiscount => lines.fold(0, (s, l) => s + l.lineNet);
  int get _vatBeforeDiscount => lines.fold(0, (s, l) => s + l.lineVat);

  int get discountGross {
    final g = grossBeforeDiscount;
    if (discountPercent != null) return (g * discountPercent! / 100).round();
    return discountFixed > g ? g : discountFixed;
  }

  /// الخصم يُوزَّع على الصافي والضريبة بنفس النسبة، فتبقى المعادلات صحيحة:
  ///   مجموع صافي الأسطر − الخصم الصافي = الصافي
  ///   الصافي + الضريبة = الإجمالي
  int get total => grossBeforeDiscount - discountGross;
  int get vat {
    final g = grossBeforeDiscount;
    return g == 0 ? 0 : (_vatBeforeDiscount * total / g).round();
  }
  int get subtotal => total - vat;
  int get discountNet => _netBeforeDiscount - subtotal;

  void setDiscount({int? percent, int fixed = 0, required String approvedBy}) {
    discountPercent = percent;
    discountFixed = fixed;
    discountById = approvedBy;
  }

  void clearDiscount() {
    discountPercent = null;
    discountFixed = 0;
    discountById = null;
  }

  void add(Product p, List<Modifier> mods) {
    startedAt ??= DateTime.now();
    // دمج الصنف المكرر بنفس الإضافات في سطر واحد
    for (final l in lines) {
      if (l.product.id == p.id &&
          l.modifiers.map((m) => m.id).join() == mods.map((m) => m.id).join()) {
        l.quantity++;
        return;
      }
    }
    lines.add(CartLine(p, modifiers: mods, basePrice: priceOf(p)));
  }

  void clear() {
    lines.clear();
    removedSent.clear();
    clearDiscount();
    table = null;
    provider = null;
    type = defaultType;
    carPlate = '';
    carColor = null;
    customerPhone = '';
    startedAt = null;
  }

  // ───── تعليق الطلب: حفظ السلة كما هي واسترجاعها لاحقًا ─────

  Map<String, dynamic> toHeld() => {
        'type': type.name,
        if (table != null) 'tableId': table!.id,
        if (provider != null) 'providerId': provider!.id,
        if (discountPercent != null) 'discountPercent': discountPercent,
        'discountFixed': discountFixed,
        if (discountById != null) 'discountById': discountById,
        if (carPlate.isNotEmpty) 'carPlate': carPlate,
        if (carColor != null) 'carColor': carColor,
        if (customerPhone.isNotEmpty) 'customerPhone': customerPhone,
        if (startedAt != null) 'startedAt': startedAt!.toIso8601String(),
        'lines': [
          for (final l in lines)
            {
              'productId': l.product.id,
              'name': l.title,
              'quantity': l.quantity,
              if (l.notes != null) 'notes': l.notes,
              if (l.sentQty > 0) 'sent': l.sentQty,
              'modifiers': l.modifiers.map((m) => m.toJson()).toList(),
            }
        ],
      };

  /// يعيد بناء السلة من طلب معلّق بأسعار المنيو الحالية.
  /// يُرجع أسماء الأصناف التي لم تعد في المنيو (لتنبيه الكاشير).
  List<String> restore(Map<String, dynamic> h, Menu menu) {
    clear();
    final t = OrderType.values.firstWhere((x) => x.name == h['type'], orElse: () => defaultType);
    DeliveryProvider? prov;
    for (final p in menu.deliveryProviders) {
      if (p.id == h['providerId']) prov = p;
    }
    setChannel(t, prov);
    for (final tb in menu.tables) {
      if (tb.id == h['tableId']) table = tb;
    }
    final mods = {for (final g in menu.modifierGroups.values) for (final m in g.modifiers) m.id: m};
    final missing = <String>[];
    for (final l in (h['lines'] as List).cast<Map<String, dynamic>>()) {
      Product? p;
      for (final x in menu.products) {
        if (x.id == l['productId']) p = x;
      }
      if (p == null) {
        missing.add(l['name'] as String);
        continue;
      }
      final line = CartLine(
        p,
        modifiers: [
          for (final m in (l['modifiers'] as List).cast<Map<String, dynamic>>()) mods[m['id']] ?? Modifier.fromJson(m)
        ],
        quantity: l['quantity'] as int,
        basePrice: priceOf(p),
      )
        ..notes = l['notes'] as String?
        ..sentQty = l['sent'] as int? ?? 0;
      lines.add(line);
    }
    discountPercent = h['discountPercent'] as int?;
    discountFixed = h['discountFixed'] as int? ?? 0;
    discountById = h['discountById'] as String?;
    if (!hasDiscount) clearDiscount();
    carPlate = h['carPlate'] as String? ?? '';
    carColor = h['carColor'] as String?;
    customerPhone = h['customerPhone'] as String? ?? '';
    startedAt = h['startedAt'] == null ? null : DateTime.parse(h['startedAt'] as String);
    return missing;
  }
}
