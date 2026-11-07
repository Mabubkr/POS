import 'package:uuid/uuid.dart';
import '../core/money.dart';
import 'menu.dart';

const _uuid = Uuid();

enum OrderType { DINE_IN, TAKEAWAY, DELIVERY }

class CartLine {
  final String id = _uuid.v4();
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

  String get title => modifiers.isEmpty
      ? product.name
      : '${product.name} (${modifiers.map((m) => m.name).join('، ')})';
}

/// السلة الحالية. الأسعار في المنيو شاملة الضريبة؛ نفصل الصافي والضريبة لكل سطر
/// بحيث: subtotal + vat == total دائمًا (وهذا ما يتحقق منه الخادم).
class Cart {
  final List<CartLine> lines = [];
  OrderType type = OrderType.TAKEAWAY;
  DiningTable? table;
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
    provider = null;
    type = OrderType.TAKEAWAY;
  }
}
