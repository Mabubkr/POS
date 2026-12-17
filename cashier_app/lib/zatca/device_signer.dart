// توقيع الفاتورة على الجهاز لحظة البيع (ح1-4) — يعمل بدون إنترنت.
// الجهاز المربوط بمفتاحه يملك عدّاد فواتيره (ICV) وسلسلة تجزئتها (PIH): لكل فاتورة أو إشعار دائن
// يبني المستند بنفس قواعد الخادم (zatca.service.ts → toUbl)، ويوقّعه، ويطبع رمز QR بالوسوم 1–9.
// المستند الموقّع يُحفظ مع الطلب في نفس معاملة قاعدة البيانات مع تقدّم العدّاد، ويُرسل مع المزامنة.
import 'dart:async';
import 'dart:convert';

import 'package:uuid/uuid.dart';

import '../retail/measure.dart';
import 'csr.dart';
import 'key_store.dart';
import 'onboarding.dart';
import 'signer.dart';
import 'ubl.dart';

/// ما يرسله الخادم مع المنيو للجهاز المربوط بمفتاحه
class ZatcaStoreInfo {
  /// المفتاح العام المسجّل للجهاز (SPKI Base64): الجهاز يوقّع فقط إن طابق مفتاحه
  final String deviceKey;
  final UblSeller seller;
  /// مستندات صدرت عند الخادم قبل ربط الجهاز بمفتاحه وتنتظر توقيعه
  final List<({String id, String hash})> backlog;
  const ZatcaStoreInfo(this.deviceKey, this.seller, this.backlog);

  static ZatcaStoreInfo? fromJson(Map<String, dynamic>? j) {
    if (j == null || j['deviceKey'] == null || j['seller'] == null) return null;
    return ZatcaStoreInfo(
      j['deviceKey'] as String,
      sellerFromJson(j['seller'] as Map<String, dynamic>),
      [for (final b in (j['backlog'] as List? ?? const [])) (id: b['id'] as String, hash: b['hash'] as String)],
    );
  }
}

/// موضع الجهاز في سلسلته: آخر عدّاد وآخر تجزئة
class ChainState {
  final int icv;
  final String pih;
  const ChainState(this.icv, this.pih);
  Map<String, dynamic> toJson() => {'icv': icv, 'pih': pih};
  static ChainState? fromJson(String? s) {
    if (s == null) return null;
    try {
      final j = jsonDecode(s) as Map<String, dynamic>;
      return ChainState((j['icv'] as num).toInt(), j['pih'] as String);
    } catch (_) {
      return null;
    }
  }
}

String chainKvKey(String deviceId) => 'zatca.chain.$deviceId';

const _paymentMeans = {'CASH': '10', 'CARD': '48', 'ONLINE': '30', 'OTHER': '1'};

/// بيانات المستند من الطلب — نفس قواعد الخادم (toUbl) حتى يطابق ما يُبلَّغ به ما طُبع
UblDocument ublForOrder(
  Map<String, dynamic> order, {
  required String type,
  required int icv,
  required String pih,
  required UblSeller seller,
  required String deviceId,
  String? billingReference,
  DateTime? now,
}) {
  final inv = order['invoiceNumber'] as String?;
  final prefix = const {'INVOICE': 'INV', 'CREDIT_NOTE': 'CN', 'DEBIT_NOTE': 'DN'}[type]!;
  final number = inv != null
      ? (type == 'CREDIT_NOTE' && order['status'] == 'VOIDED' ? '$inv-C' : inv)
      : '$prefix-${deviceId.substring(0, 4).toUpperCase()}-${icv.toString().padLeft(6, '0')}';
  final issued = type == 'INVOICE'
      ? DateTime.parse((order['paidAt'] ?? order['createdAt']) as String)
      : (order['voidedAt'] != null ? DateTime.parse(order['voidedAt'] as String) : (now ?? DateTime.now()));
  final payments = [...(order['payments'] as List? ?? const [])].cast<Map<String, dynamic>>()
    ..sort((a, b) => (b['amount'] as int).compareTo(a['amount'] as int));
  final method = payments.isEmpty ? 'CASH' : (payments.first['method'] as String? ?? 'CASH');
  return UblDocument(
    type: type,
    number: number,
    uuid: const Uuid().v4(),
    issuedAt: issued,
    icv: icv,
    previousHash: pih,
    seller: seller,
    lines: [
      for (final i in (order['items'] as List).cast<Map<String, dynamic>>())
        UblLine(
          name: i['nameSnapshot'] as String,
          // سطر القياس (التجزئة) بالكيلو ووحدته، والعادي بعدد الحبات كما كان
          quantity: ublQuantity(i).quantity,
          unitCode: ublQuantity(i).unitCode,
          net: i['lineTotal'] as int,
          vat: (i['unitPrice'] as int) * (i['quantity'] as num).toInt() - (i['lineTotal'] as int),
          taxRateBp: i['taxRateBp'] as int,
        ),
    ],
    discountNet: order['discount'] as int,
    subtotal: order['subtotal'] as int,
    vatAmount: order['vatAmount'] as int,
    total: order['total'] as int,
    paymentMeansCode: _paymentMeans[method] ?? '10',
    billingReference: type == 'INVOICE' ? null : billingReference,
    creditReason: type == 'INVOICE' ? null : order['voidReason'] as String?,
  );
}

Map<String, dynamic> ublToJson(UblDocument d) => {
      'type': d.type,
      'number': d.number,
      'uuid': d.uuid,
      'issuedAt': '${isoSeconds(d.issuedAt)}Z',
      'icv': d.icv,
      'previousHash': d.previousHash,
      'seller': {
        'name': d.seller.name,
        'vatNumber': d.seller.vatNumber,
        'crNumber': d.seller.crNumber,
        'street': d.seller.street,
        'buildingNumber': d.seller.buildingNumber,
        'district': d.seller.district,
        'city': d.seller.city,
        'postalCode': d.seller.postalCode,
      },
      'lines': [
        for (final l in d.lines)
          {'name': l.name, 'quantity': l.quantity, if (l.unitCode != null) 'unitCode': l.unitCode, 'net': l.net, 'vat': l.vat, 'taxRateBp': l.taxRateBp},
      ],
      'discountNet': d.discountNet,
      'subtotal': d.subtotal,
      'vatAmount': d.vatAmount,
      'total': d.total,
      'paymentMeansCode': d.paymentMeansCode,
      if (d.billingReference != null) 'billingReference': d.billingReference,
      if (d.creditReason != null) 'creditReason': d.creditReason,
    };

/// المستند الموقّع كما يُحفظ مع الطلب ويُرسل للخادم
Map<String, dynamic> signedDocJson(UblDocument d, BigInt key, DeviceCertificate cert, DateTime signingTime) {
  final s = signDocument(d, key, cert, signingTime: signingTime);
  return {
    'type': d.type,
    'ubl': ublToJson(d),
    'hash': s.invoiceHash,
    'signature': s.signatureValue,
    'signingTime': '${isoSeconds(signingTime)}Z',
    'qr': s.qr,
  };
}

/// رقم الفاتورة الأصلية كما في مستندها الموقّع (مرجع الإشعار الدائن)
String? invoiceDocNumber(Map<String, dynamic> order) {
  for (final d in (order['zatca'] as List? ?? const []).cast<Map<String, dynamic>>()) {
    if (d['type'] == 'INVOICE') return (d['ubl'] as Map<String, dynamic>)['number'] as String?;
  }
  return order['invoiceNumber'] as String?;
}

/// رمز QR المطبوع: من المستند الموقّع إن وُجد
String? signedQrFor(Map<String, dynamic> order) {
  final want = order['status'] == 'REFUNDED' ? 'CREDIT_NOTE' : 'INVOICE';
  for (final d in (order['zatca'] as List? ?? const []).cast<Map<String, dynamic>>()) {
    if (d['type'] == want) return d['qr'] as String?;
  }
  return null;
}

/// تخزين ما يحتاجه الموقّع: قراءة وكتابة جدول kv، وحفظ الطلب مع السلسلة في معاملة واحدة
abstract class SignerStorage {
  Future<String?> get(String key);
  Future<void> saveOrderWithKv(Map<String, dynamic> order, String key, String value);
}

class DeviceInvoiceSigner {
  final SignerStorage storage;
  final DeviceKeyVault vault;
  final String deviceId;
  DeviceInvoiceSigner(this.storage, this.vault, this.deviceId);

  BigInt? _key;
  DeviceCertificate? _cert;
  bool _loaded = false;
  Future<void> _lock = Future.value();

  /// بعد الربط أو عند الحاجة: يقرأ المفتاح والشهادة من جديد
  Future<void> reload() async {
    _key = await vault.active();
    _cert = certificateFromKv(await storage.get(certificateKvKey(deviceId)));
    _loaded = true;
  }

  /// يوقّع الجهاز فقط إن كان مفتاحه هو المسجّل في الخادم ولديه شهادته وسلسلته
  Future<bool> readyFor(ZatcaStoreInfo? info) async {
    if (info == null) return false;
    if (!_loaded) await reload();
    if (_key == null || _cert == null) return false;
    return base64Encode(publicKeySpki(_key!)) == info.deviceKey;
  }

  /// تنفيذ متسلسل: لا يأخذ مستندان نفس العدّاد
  Future<T> _serial<T>(Future<T> Function() fn) {
    final done = Completer<void>();
    final prev = _lock;
    _lock = done.future;
    return prev.then((_) => fn()).whenComplete(done.complete);
  }

  /// يوقّع مستند الطلب ويحفظ الطلب معه. يُرجع false إن لم يكن الجهاز جاهزًا للتوقيع (يُحفظ الطلب عاديًا).
  Future<bool> signAndSave(
    Map<String, dynamic> order, {
    required String type,
    required ZatcaStoreInfo? info,
    String? billingReference,
  }) async {
    if (!await readyFor(info)) return false;
    return _serial(() async {
      final docs = [...(order['zatca'] as List? ?? const [])].cast<Map<String, dynamic>>();
      if (docs.any((d) => d['type'] == type)) return false; // موقّع من قبل
      final chain = ChainState.fromJson(await storage.get(chainKvKey(deviceId)));
      if (chain == null) return false;
      final now = DateTime.now();
      final d = ublForOrder(order,
          type: type, icv: chain.icv + 1, pih: chain.pih, seller: info!.seller, deviceId: deviceId, billingReference: billingReference, now: now);
      final signed = signedDocJson(d, _key!, _cert!, now);
      order['zatca'] = [...docs, signed];
      final next = ChainState(d.icv, signed['hash'] as String);
      await storage.saveOrderWithKv(order, chainKvKey(deviceId), jsonEncode(next.toJson()));
      return true;
    });
  }

  final _signedBacklog = <String>{};

  /// تواقيع المستندات القديمة المعلّقة (التوقيع على التجزئة فقط، والخادم يجمّع الملف)
  Future<List<Map<String, dynamic>>> signBacklog(ZatcaStoreInfo? info) async {
    if (info == null || info.backlog.isEmpty || !await readyFor(info)) return const [];
    final at = '${isoSeconds(DateTime.now())}Z';
    return [
      for (final b in info.backlog)
        if (!_signedBacklog.contains(b.id)) {'id': b.id, 'signature': ecdsaSign(_key!, base64Decode(b.hash)), 'signingTime': at},
    ];
  }

  void markBacklogSent(Iterable<String> ids) => _signedBacklog.addAll(ids);
}
