// العروض التلقائية: تُسحب مع المنيو وتُطبَّق محليًا (تعمل بدون إنترنت).
// القواعد:
//  • الخصم يُحسب على سعر الصنف (بعد سعر القناة) دون الإضافات.
//  • لكل وحدة يُطبَّق أفضل عرض واحد فقط (لا تراكم بين العروض).
//  • الخصم اليدوي يُحتسب بعد العروض على ما تبقّى.
import 'menu.dart';
import '../core/i18n.dart';

class Promotion {
  final String id;
  final String name;
  final String? nameEn;
  /// PERCENT | AMOUNT | FIXED_PRICE | BUY_GET
  final String kind;
  final int value;
  final int buyQty;
  final int getQty;
  final Set<String> productIds;
  final Set<String> categoryIds;
  final Set<String> sizeNames;
  final Set<String> orderTypes;
  final DateTime? startsAt;
  final DateTime? endsAt;
  final Set<int> days; // 0 = الأحد … 6 = السبت
  final int? fromMinute;
  final int? toMinute;
  final int? maxUnits;

  String get label => nm(name, nameEn);

  Promotion.fromJson(Map<String, dynamic> j)
      : id = j['id'] as String,
        name = j['name'] as String,
        nameEn = j['nameEn'] as String?,
        kind = j['kind'] as String,
        value = (j['value'] as num).toInt(),
        buyQty = (j['buyQty'] as num?)?.toInt() ?? 0,
        getQty = (j['getQty'] as num?)?.toInt() ?? 0,
        productIds = Set<String>.from(j['productIds'] ?? const []),
        categoryIds = Set<String>.from(j['categoryIds'] ?? const []),
        sizeNames = {for (final s in (j['sizeNames'] as List? ?? const [])) (s as String).trim()},
        orderTypes = Set<String>.from(j['orderTypes'] ?? const []),
        startsAt = j['startsAt'] == null ? null : DateTime.tryParse(j['startsAt'] as String),
        endsAt = j['endsAt'] == null ? null : DateTime.tryParse(j['endsAt'] as String),
        days = {for (final d in (j['days'] as List? ?? const [])) (d as num).toInt()},
        fromMinute = (j['fromMinute'] as num?)?.toInt(),
        toMinute = (j['toMinute'] as num?)?.toInt(),
        maxUnits = (j['maxUnits'] as num?)?.toInt();

  /// هل العرض ساري الآن لهذا النوع من الطلبات؟ (الأيام والساعات بتوقيت الجهاز)
  bool activeAt(DateTime now, String orderType) {
    final utc = now.toUtc();
    if (startsAt != null && utc.isBefore(startsAt!)) return false;
    if (endsAt != null && !utc.isBefore(endsAt!)) return false;
    if (orderTypes.isNotEmpty && !orderTypes.contains(orderType)) return false;
    final m = now.hour * 60 + now.minute;
    var day = now.weekday % 7; // الأحد = 0
    if (fromMinute != null && toMinute != null) {
      final from = fromMinute!, to = toMinute!;
      if (from < to) {
        if (m < from || m >= to) return false;
      } else {
        // الفترة تعبر منتصف الليل: بعد منتصف الليل تتبع يوم بدايتها
        if (m >= from) {
          // نفس اليوم
        } else if (m < to) {
          day = (day + 6) % 7;
        } else {
          return false;
        }
      }
    }
    if (days.isNotEmpty && !days.contains(day)) return false;
    return true;
  }

  bool matches(Product p) {
    if (productIds.isNotEmpty && !productIds.contains(p.id) && !(p.parentId != null && productIds.contains(p.parentId))) return false;
    if (categoryIds.isNotEmpty && !categoryIds.contains(p.categoryId)) return false;
    if (sizeNames.isNotEmpty && !(p.sizeName != null && sizeNames.contains(p.sizeName!.trim()))) return false;
    return true;
  }
}

/// ما طبّقته العروض على السلة
class PromoResult {
  /// معرّف السطر ← خصمه (شامل الضريبة)
  final Map<String, int> byLine;
  /// معرّف السطر ← أسماء العروض المطبّقة عليه
  final Map<String, List<String>> namesByLine;
  /// معرّف العرض ← (الاسم، المبلغ)
  final Map<String, ({String name, int amount})> byPromo;
  const PromoResult(this.byLine, this.namesByLine, this.byPromo);
  static const none = PromoResult({}, {}, {});

  int get total => byLine.values.fold(0, (s, v) => s + v);
  bool get isEmpty => total == 0;

  /// لقطة تُحفظ مع الطلب وتُرسل للخادم للتقارير
  /// (أعلى 10 عروض قيمةً: حد الخادم؛ مبلغ الخصم الكامل في الطلب نفسه لا يتأثر)
  List<Map<String, dynamic>> get snapshot {
    final list = [
      for (final e in byPromo.entries)
        if (e.value.amount > 0) {'id': e.key, 'name': e.value.name, 'amount': e.value.amount}
    ]..sort((a, b) => (b['amount'] as int).compareTo(a['amount'] as int));
    return list.take(10).toList();
  }
}

class _Unit {
  final String lineId;
  final Product product;
  final int price;
  int discount = 0;
  String? promoId;
  _Unit(this.lineId, this.product, this.price);
}

/// يحسب خصومات العروض لأسطر السلة. [lines] أزواج (معرّف السطر، المنتج، سعر الوحدة، الكمية)
PromoResult evaluatePromotions(
  List<({String id, Product product, int price, int quantity})> lines,
  List<Promotion> promos,
  DateTime now,
  String orderType,
) {
  if (promos.isEmpty || lines.isEmpty) return PromoResult.none;
  final active = promos.where((p) => p.activeAt(now, orderType)).toList();
  if (active.isEmpty) return PromoResult.none;

  final units = <_Unit>[
    for (final l in lines) for (var i = 0; i < l.quantity; i++) _Unit(l.id, l.product, l.price),
  ];

  for (final p in active) {
    final eligible = units.where((u) => p.matches(u.product) && u.price > 0).toList();
    if (eligible.isEmpty) continue;
    final picks = <_Unit, int>{};

    if (p.kind == 'BUY_GET') {
      final group = p.buyQty + p.getQty;
      if (group <= 0 || p.getQty <= 0) continue;
      var groups = eligible.length ~/ group;
      if (p.maxUnits != null && groups > p.maxUnits!) groups = p.maxUnits!;
      final free = groups * p.getQty;
      if (free == 0) continue;
      final cheapest = [...eligible]..sort((a, b) => a.price.compareTo(b.price));
      for (final u in cheapest.take(free)) {
        picks[u] = (u.price * p.value / 100).round();
      }
    } else {
      int per(_Unit u) {
        switch (p.kind) {
          case 'PERCENT':
            return (u.price * p.value / 100).round();
          case 'AMOUNT':
            return p.value > u.price ? u.price : p.value;
          case 'FIXED_PRICE':
            return u.price > p.value ? u.price - p.value : 0;
        }
        return 0;
      }
      var cand = eligible.where((u) => per(u) > 0).toList();
      if (p.maxUnits != null && cand.length > p.maxUnits!) {
        // عند تحديد حد أقصى نخفّض الأعلى قيمة للعميل أولًا
        cand.sort((a, b) => per(b).compareTo(per(a)));
        cand = cand.take(p.maxUnits!).toList();
      }
      for (final u in cand) {
        picks[u] = per(u);
      }
    }

    // أفضل عرض لكل وحدة
    picks.forEach((u, d) {
      if (d > u.discount) {
        u.discount = d > u.price ? u.price : d;
        u.promoId = p.id;
      }
    });
  }

  final byLine = <String, int>{};
  final namesByLine = <String, List<String>>{};
  final byPromo = <String, ({String name, int amount})>{};
  final names = {for (final p in active) p.id: p};
  for (final u in units) {
    if (u.discount <= 0 || u.promoId == null) continue;
    byLine[u.lineId] = (byLine[u.lineId] ?? 0) + u.discount;
    final n = names[u.promoId]!;
    final list = namesByLine.putIfAbsent(u.lineId, () => []);
    if (!list.contains(n.label)) list.add(n.label);
    final cur = byPromo[n.id];
    byPromo[n.id] = (name: n.name, amount: (cur?.amount ?? 0) + u.discount);
  }
  return PromoResult(byLine, namesByLine, byPromo);
}
