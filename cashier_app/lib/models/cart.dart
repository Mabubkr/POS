import 'package:uuid/uuid.dart';
import '../core/money.dart';
import 'menu.dart';
import 'promotions.dart';
import '../core/i18n.dart';

// ح-06: معرّفات مرتبة زمنيًا (الإصدار 7): الطلبات الجديدة تُضاف لآخر فهرس المفتاح في الخادم بدل مواضع عشوائية
// في فهرس بعشرات الملايين (أقل قراءة من القرص مع كل طلب)
const _uuid = Uuid();

enum OrderType { DRIVE_THRU, DINE_IN, TAKEAWAY, DELIVERY }

const orderTypeLabels = {
  OrderType.DRIVE_THRU: 'درايف ثرو',
  OrderType.TAKEAWAY: 'سفري',
  OrderType.DINE_IN: 'محلي',
  OrderType.DELIVERY: 'توصيل',
};

class CartLine {
  final String id = _uuid.v7();
  final Product product;
  final List<Modifier> modifiers;
  int quantity;
  String? notes;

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
  /// النوع الافتراضي لكل طلب جديد (أول نوع مفعّل في إعدادات المنشأة)
  OrderType defaultType = OrderType.TAKEAWAY;
  late OrderType type = defaultType;
  /// إعداد المنشأة: القناة (والمزود) تبقى بعد الطلب بدل الرجوع للافتراضية
  bool keepType = false;
  DiningTable? table;

  // ───── الدرايف ثرو ووقت الخدمة ─────
  String carPlate = '';
  String? carColor;
  String customerPhone = '';
  /// وقت إضافة أول صنف (بداية الطلب)
  DateTime? startedAt;
  DeliveryProvider? provider; // لطلبات التوصيل عبر تطبيق

  // ───── العروض التلقائية ─────
  List<Promotion> promotions = const [];
  /// الساعة (قابلة للاستبدال في الاختبارات)
  DateTime Function() clock = DateTime.now;
  String? _promoKey;
  PromoResult _promo = PromoResult.none;

  /// ما طبّقته العروض الآن (يُعاد حسابه عند تغيّر الأسطر أو الدقيقة)
  PromoResult get promo {
    if (promotions.isEmpty || lines.isEmpty) return PromoResult.none;
    final now = clock();
    final key = '${type.name}|${now.year}${now.month}${now.day}${now.hour}${now.minute}|'
        '${lines.map((l) => '${l.id}:${l.product.id}:${l.basePrice}:${l.quantity}').join(',')}';
    if (key != _promoKey) {
      _promoKey = key;
      _promo = evaluatePromotions(
        [for (final l in lines) (id: l.id, product: l.product, price: l.basePrice, quantity: l.quantity)],
        promotions,
        now,
        type.name,
      );
    }
    return _promo;
  }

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
  /// خصم العروض (شامل الضريبة)
  int get promoGross => promo.total;
  /// الإجمالي بعد العروض وقبل الخصم اليدوي
  int get grossAfterPromo => grossBeforeDiscount - promoGross;
  /// الخصم اليدوي فقط (على ما تبقّى بعد العروض)
  int get manualGross {
    final g = grossAfterPromo;
    if (discountPercent != null) return (g * discountPercent! / 100).round();
    return discountFixed > g ? g : discountFixed;
  }
  bool get hasManualDiscount => manualGross > 0;

  /// الإجمالي قبل الخصم (شامل الضريبة)
  int get grossBeforeDiscount => lines.fold(0, (s, l) => s + l.lineGross);
  int get _netBeforeDiscount => lines.fold(0, (s, l) => s + l.lineNet);
  int get _vatBeforeDiscount => lines.fold(0, (s, l) => s + l.lineVat);

  int get discountGross => promoGross + manualGross;

  /// الخصم يُوزَّع على الصافي والضريبة بنفس النسبة، فتبقى المعادلات صحيحة:
  ///   مجموع صافي الأسطر − الخصم الصافي = الصافي
  ///   الصافي + الضريبة = الإجمالي
  int get total => grossBeforeDiscount - discountGross;
  int get vat {
    final g = grossBeforeDiscount;
    if (g == 0) return 0;
    // مع الخصم والسلة بنسبة واحدة: الضريبة على الإجمالي مرة واحدة = round(الإجمالي × ن ÷ (1+ن))،
    // فلا تتراكم فروق تقريب الأسطر (كانت تصل هللتين أو ثلاثًا عن 15% بالضبط)
    final rates = {for (final l in lines) l.product.taxRateBp};
    if (discountGross > 0 && rates.length == 1) {
      final r = rates.first;
      final exact = (total * r / (10000 + r)).round();
      // الخصم الصافي لا يكون سالبًا (خصم هللة أو هللتين أصغر من فرق التقريب)
      if (_netBeforeDiscount - (total - exact) >= 0) return exact;
    }
    return (_vatBeforeDiscount * total / g).round();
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
    clearDiscount();
    table = null;
    if (!keepType) {
      provider = null;
      type = defaultType;
    }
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
      )..notes = l['notes'] as String?;
      lines.add(line);
    }
    discountPercent = h['discountPercent'] as int?;
    discountFixed = h['discountFixed'] as int? ?? 0;
    discountById = h['discountById'] as String?;
    if (!hasManualDiscount) clearDiscount();
    carPlate = h['carPlate'] as String? ?? '';
    carColor = h['carColor'] as String?;
    customerPhone = h['customerPhone'] as String? ?? '';
    startedAt = h['startedAt'] == null ? null : DateTime.parse(h['startedAt'] as String);
    return missing;
  }
}
