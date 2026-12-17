// نسخة محلية من المنيو كما تأتي من /sync/menu
import '../core/i18n.dart';
import '../core/money.dart';
import 'promotions.dart';
import '../retail/catalog.dart';
import '../zatca/device_signer.dart';

class Category {
  final String id;
  final String name;
  final int sortOrder;
  final String? color; // مثل #F59E0B
  final String? nameEn;
  /// الاسم بلغة الواجهة
  String get label => nm(name, nameEn);
  Category.fromJson(Map<String, dynamic> j)
      : id = j['id'],
        nameEn = j['nameEn'],
        name = j['name'],
        sortOrder = j['sortOrder'] ?? 0,
        color = j['color'];
}

class Product {
  final String id;
  final String categoryId;
  final String name;
  final int price; // شامل الضريبة، بالهللة
  final int taxRateBp;
  final String? kitchenStation;
  final List<String> modifierGroupIds;
  final String? imageUrl; // مسار نسبي مثل /uploads/products/x.jpg
  /// أسعار خاصة: {orderType, providerId?, price}
  final List<Map<String, dynamic>> channelPrices;
  /// FG مُحضّر بوصفة، RD جاهز
  final String kind;
  /// الاسم المختصر للإيصال
  final String? shortName;
  /// المقاس: معرّف المنتج الأب واسم المقاس ورمزه (لاتيه ← وسط M)
  final String? parentId;
  final String? sizeName;
  final String? sizeCode;
  final int sortOrder;
  final String? nameEn;
  /// التجزئة: null = بالحبة. KG | L | M = يُباع بالقياس و«price» سعر الوحدة الكاملة (الكيلو)
  final String? measureUnit;
  /// كود الصنف في ملصق الميزان شاملًا البادئة (مثل 2260028)
  final String? scaleCode;
  bool get byMeasure => measureUnit != null;
  /// الاسم بلغة الواجهة (للعرض فقط؛ الفاتورة بالاسم العربي)
  String get label => nm(name, nameEn);
  Product.fromJson(Map<String, dynamic> j)
      : imageUrl = j['imageUrl'],
        measureUnit = j['measureUnit'],
        scaleCode = j['scaleCode'],
        nameEn = j['nameEn'],
        kind = j['kind'] ?? 'FG',
        shortName = j['shortName'],
        parentId = j['parentId'],
        sizeName = j['sizeName'],
        sizeCode = j['sizeCode'],
        sortOrder = j['sortOrder'] ?? 0,
        channelPrices = List<Map<String, dynamic>>.from(j['channelPrices'] ?? const []),
        id = j['id'],
        categoryId = j['categoryId'],
        name = j['name'],
        price = j['price'],
        taxRateBp = j['taxRateBp'] ?? 1500,
        kitchenStation = j['kitchenStation'],
        modifierGroupIds = List<String>.from(j['modifierGroupIds'] ?? const []);
}

class Modifier {
  final String id;
  final String name;
  final int price;
  final String? nameEn;
  String get label => nm(name, nameEn);
  Modifier.fromJson(Map<String, dynamic> j)
      : id = j['id'],
        nameEn = j['nameEn'],
        name = j['name'],
        price = j['price'] ?? 0;
  Map<String, dynamic> toJson() => {'id': id, 'name': name, 'nameEn': nameEn, 'price': price};
}

class ModifierGroup {
  final String id;
  final String name;
  final int minSelect;
  final int maxSelect;
  final List<Modifier> modifiers;
  final String? nameEn;
  String get label => nm(name, nameEn);
  ModifierGroup.fromJson(Map<String, dynamic> j)
      : id = j['id'],
        nameEn = j['nameEn'],
        name = j['name'],
        minSelect = j['minSelect'] ?? 0,
        maxSelect = j['maxSelect'] ?? 1,
        modifiers = (j['modifiers'] as List? ?? const [])
            .map((m) => Modifier.fromJson(m))
            .toList();
}

class DiningTable {
  final String id;
  final String name;
  DiningTable.fromJson(Map<String, dynamic> j)
      : id = j['id'],
        name = j['name'];

  // المقارنة بالمعرّف: تبقى الطاولة المختارة صالحة بعد إعادة تحميل المنيو
  @override
  bool operator ==(Object other) => other is DiningTable && other.id == id;
  @override
  int get hashCode => id.hashCode;
}

class StaffUser {
  final String id;
  final String name;
  /// الصيغة القديمة (SHA-256) — لمن لم يُعَد تعيين رمزه
  final String? pinHash;
  /// مفتاح رمزه في هذا الفرع (PBKDF2 بملح الفرع) — core/pin.dart
  final String? pinKey;
  final List<String> permissions;
  StaffUser.fromJson(Map<String, dynamic> j)
      : id = j['id'],
        name = j['name'],
        pinHash = j['pinHash'],
        pinKey = j['pinKey'],
        permissions = List<String>.from(j['role']?['permissions'] ?? const []);

  bool can(String permission) =>
      permissions.contains('*') || permissions.contains(permission);
}

/// بيانات المنشأة والفرع للفاتورة ورمز ZATCA
class StoreInfo {
  /// البائع القانوني (شركة الامتياز في فروع الامتياز)
  final String companyName;
  /// العلامة التجارية (اسم المنشأة)
  final String brandName;
  final String? logoUrl;
  final String? vatNumber;
  final String? crNumber;
  final String branchName;
  final String? branchAddress;
  /// الأسماء الإنجليزية للإيصال ثنائي اللغة (اختيارية)
  final String? companyNameEn;
  final String? brandNameEn;
  final String? branchNameEn;
  /// بداية يوم العمل بالدقائق بعد منتصف الليل
  final int dayCutoffMinutes;
  /// أنواع الطلب المفعّلة بالترتيب (الأول افتراضي)
  final List<String> orderTypes;
  /// صيغة رقم الفاتورة لهذا الجهاز، مثل BR-0001-2-{SEQ}
  final String? invoiceTemplate;
  /// آخر تسلسل فاتورة وصل للخادم من هذا الجهاز (يُكمل منه بعد إعادة التثبيت)
  final int lastInvoiceSeq;
  /// الجهاز مربوط بالهيئة بمفتاحه: يوقّع فواتيره (null = لا يوقّع)
  final ZatcaStoreInfo? zatca;
  /// العدّ الأعمى: لا يُعرض النقد المتوقع عند إغلاق الوردية قبل إدخال المعدود
  final bool blindCashCount;
  /// قناة البيع تبقى على آخر اختيار بعد الطلب (false: ترجع للافتراضية)
  final bool keepOrderType;
  /// الدرايف ثرو: رقم السيارة إلزامي قبل الدفع
  final bool driveThruPlateRequired;
  /// برنامج الولاء مفعّل: يظهر حقل جوال العميل (اختياري) في كل أنواع الطلب لتسجيل نقاطه
  final bool loyaltyEnabled;
  /// بلد الفرع: العملة ومنازلها والضريبة، وهل تُصدر فواتير الهيئة
  final StoreCountry country;
  StoreInfo.fromJson(Map<String, dynamic>? j)
      : companyName = j?['companyName'] ?? '',
        brandName = j?['brandName'] ?? j?['companyName'] ?? '',
        logoUrl = j?['logoUrl'],
        vatNumber = j?['vatNumber'],
        crNumber = j?['crNumber'],
        branchName = j?['branchName'] ?? '',
        branchAddress = j?['branchAddress'],
        companyNameEn = j?['companyNameEn'],
        brandNameEn = j?['brandNameEn'],
        branchNameEn = j?['branchNameEn'],
        dayCutoffMinutes = j?['dayCutoffMinutes'] ?? 240,
        orderTypes = List<String>.from(j?['orderTypes'] ?? const ['TAKEAWAY', 'DINE_IN', 'DELIVERY']),
        invoiceTemplate = j?['invoiceTemplate'],
        lastInvoiceSeq = j?['lastInvoiceSeq'] ?? 0,
        zatca = ZatcaStoreInfo.fromJson(j?['zatca'] as Map<String, dynamic>?),
        blindCashCount = j?['blindCashCount'] == true,
        keepOrderType = j?['keepOrderType'] == true,
        driveThruPlateRequired = j?['driveThruPlateRequired'] == true,
        loyaltyEnabled = j?['loyaltyEnabled'] == true,
        country = StoreCountry.fromJson(j?['country'] as Map<String, dynamic>?);
}

/// مزود توصيل (هنقرستيشن، جاهز…)
class DeliveryProvider {
  final String id;
  final String name;
  final int markupBp; // زيادة تلقائية للأصناف بلا سعر خاص (1500 = 15%)
  DeliveryProvider.fromJson(Map<String, dynamic> j)
      : id = j['id'],
        name = j['name'],
        markupBp = j['markupBp'] ?? 0;

  @override
  bool operator ==(Object other) => other is DeliveryProvider && other.id == id;
  @override
  int get hashCode => id.hashCode;
}

/// طريقة دفع بكودها (نقدًا، مدى، فيزا، STC Pay…)
class Tender {
  /// فارغ في الطرق البديلة عند خادم قديم لا يرسل الطرق
  final String? id;
  final String code;
  final String name;
  /// التصنيف: CASH يدخل الدرج ويقبل الباقي، CARD، ONLINE، OTHER
  final String kind;
  final bool requiresRef;
  final String? nameEn;
  /// الاسم بلغة الواجهة (الإيصال يبقى بالاسم العربي)
  String get label => nameEn != null ? nm(name, nameEn) : tr(name);
  const Tender({this.id, required this.code, required this.name, required this.kind, this.requiresRef = false, this.nameEn});
  Tender.fromJson(Map<String, dynamic> j)
      : id = j['id'],
        nameEn = j['nameEn'],
        code = j['code'],
        name = j['name'],
        kind = j['kind'] ?? 'OTHER',
        requiresRef = j['requiresRef'] ?? false;

  bool get isCash => kind == 'CASH';

  /// دفعة للطلب: amount المحتسب، وtendered النقد المستلم (للباقي)
  Map<String, dynamic> payment(String id, int amount, String createdAt, {int? tendered, String? reference}) => {
        'id': id,
        'method': kind,
        if (this.id != null) 'tenderId': this.id,
        'name': name, // للعرض والطباعة محليًا (لا يُرسل للخادم)
        'amount': amount,
        if (tendered != null && isCash && tendered > amount) 'tendered': tendered,
        if (reference != null && reference.trim().isNotEmpty) 'reference': reference.trim(),
        'createdAt': createdAt,
      };

  @override
  bool operator ==(Object other) => other is Tender && other.code == code;
  @override
  int get hashCode => code.hashCode;

  /// الطرق عند خادم لم يُحدَّث بعد
  static const fallback = [
    Tender(code: 'CASH', name: 'نقدًا', kind: 'CASH'),
    Tender(code: 'CARD', name: 'بطاقة', kind: 'CARD'),
    Tender(code: 'ONLINE', name: 'أونلاين', kind: 'ONLINE'),
  ];
}

/// سعر الصنف حسب القناة:
/// 1) سعر خاص لهذا المزود  2) سعر خاص لنوع الطلب  3) السعر الأساسي (+ نسبة زيادة المزود)
int channelPrice(Product p, String orderType, DeliveryProvider? provider) {
  int? find(String? providerId) {
    for (final c in p.channelPrices) {
      if (c['orderType'] == orderType && c['providerId'] == providerId) return c['price'] as int;
    }
    return null;
  }
  if (provider != null) {
    final exact = find(provider.id);
    if (exact != null) return exact;
  }
  final byType = find(null);
  if (byType != null) return byType;
  if (provider != null && provider.markupBp > 0) {
    return (p.price * (10000 + provider.markupBp) / 10000).round();
  }
  return p.price;
}

/// سبب من قوائم الأسباب في لوحة التحكم (إلغاء الفاتورة، المرتجع)
class Reason {
  const Reason({required this.code, required this.label, this.requiresNote = false});
  final String code;
  final String label;
  /// «أخرى» وما يشبهها: يحتاج كتابة توضيح
  final bool requiresNote;

  factory Reason.fromJson(Map j) =>
      Reason(code: j['code'] as String, label: j['label'] as String, requiresNote: j['requiresNote'] == true);

  /// قبل أن يسحب الجهاز القوائم من الخادم (أو خادم أقدم)
  static const voidFallback = [
    Reason(code: 'ENTRY_ERROR', label: 'خطأ في الإدخال'),
    Reason(code: 'CUSTOMER_REQUEST', label: 'طلب العميل'),
    Reason(code: 'DELAY', label: 'تأخر الطلب'),
    Reason(code: 'QUALITY', label: 'مشكلة في الجودة'),
    Reason(code: 'OTHER', label: 'أخرى', requiresNote: true),
  ];
  static const returnFallback = [
    Reason(code: 'CUSTOMER_REQUEST', label: 'طلب العميل'),
    Reason(code: 'QUALITY', label: 'مشكلة في الجودة'),
    Reason(code: 'WRONG_ITEM', label: 'صنف خاطئ'),
    Reason(code: 'DELAY', label: 'تأخر الطلب'),
    Reason(code: 'OTHER', label: 'أخرى', requiresNote: true),
  ];
}

class Menu {
  final StoreInfo store;
  final List<Category> categories;
  final List<Product> products;
  final Map<String, ModifierGroup> modifierGroups;
  final List<DiningTable> tables;
  final List<DeliveryProvider> deliveryProviders;
  final List<StaffUser> users;
  /// إعداد مفاتيح رموز الفرع (الملح وعدد التكرارات)
  final ({String salt, int iterations})? pin;
  /// طرق الدفع المفعّلة بترتيبها
  final List<Tender> tenders;
  /// العروض السارية والقادمة لهذا الفرع (تُطبَّق محليًا)
  final List<Promotion> promotions;
  /// أسباب إلغاء الفاتورة والمرتجع من لوحة التحكم
  final List<Reason> voidReasons;
  final List<Reason> returnReasons;
  /// التجزئة (خاصية retail): الباركودات وصيغ ملصقات الموازين، وnull عند غير المفعّلة لها
  final RetailCatalog? retail;

  /// مقاسات كل منتج أب مرتبة (صغير ← كبير)
  late final Map<String, List<Product>> sizes = () {
    final m = <String, List<Product>>{};
    for (final p in products) {
      if (p.parentId != null) m.putIfAbsent(p.parentId!, () => []).add(p);
    }
    for (final l in m.values) {
      l.sort((a, b) => a.sortOrder != b.sortOrder ? a.sortOrder.compareTo(b.sortOrder) : a.price.compareTo(b.price));
    }
    return m;
  }();

  /// ما يظهر في شبكة البيع: المنتجات بلا أب (المقاسات تُختار من داخل منتجها)
  late final List<Product> gridProducts = products.where((p) => p.parentId == null).toList();

  late final Map<String, Product> _byId = {for (final p in products) p.id: p};
  Product? byId(String id) => _byId[id];

  /// المنتج كما يظهر في الشبكة: المقاس يُعرض بمنتجه الأب
  Product? shown(String id) {
    final p = _byId[id];
    return p?.parentId == null ? p : _byId[p!.parentId!];
  }

  Menu.fromJson(Map<String, dynamic> j)
      : store = StoreInfo.fromJson(j['store']),
        categories = (j['categories'] as List).map((e) => Category.fromJson(e)).toList()
          ..sort((a, b) => a.sortOrder.compareTo(b.sortOrder)),
        products = (j['products'] as List).map((e) => Product.fromJson(e)).toList(),
        modifierGroups = {
          for (final g in (j['modifierGroups'] as List))
            g['id'] as String: ModifierGroup.fromJson(g)
        },
        tables = (j['tables'] as List).map((e) => DiningTable.fromJson(e)).toList(),
        deliveryProviders = (j['deliveryProviders'] as List? ?? const []).map((e) => DeliveryProvider.fromJson(e)).toList(),
        users = (j['users'] as List).map((e) => StaffUser.fromJson(e)).toList(),
        pin = j['pin'] == null ? null : (salt: j['pin']['salt'] as String, iterations: (j['pin']['iterations'] as num).toInt()),
        promotions = [
          for (final p in (j['promotions'] as List? ?? const []))
            Promotion.fromJson(Map<String, dynamic>.from(p as Map))
        ],
        tenders = j['tenders'] == null || (j['tenders'] as List).isEmpty
            ? Tender.fallback
            : (j['tenders'] as List).map((e) => Tender.fromJson(e)).toList(),
        voidReasons = _reasons(j['reasons']?['ORDER_VOID'], Reason.voidFallback),
        returnReasons = _reasons(j['reasons']?['ORDER_RETURN'], Reason.returnFallback),
        retail = RetailCatalog.fromJson(j['retail']);

  static List<Reason> _reasons(dynamic list, List<Reason> fallback) =>
      list is List && list.isNotEmpty ? [for (final r in list) Reason.fromJson(r as Map)] : fallback;

  /// الطريقة المقابلة لدفعة محفوظة (بمعرّفها، أو بتصنيفها في الطلبات القديمة)
  Tender tenderOf(Map p) =>
      tenders.where((t) => t.id != null && t.id == p['tenderId']).firstOrNull ??
      tenders.where((t) => t.kind == p['method']).firstOrNull ??
      Tender.fallback.firstWhere((t) => t.kind == p['method'], orElse: () => Tender.fallback.first);
}
