// التوقيع لحظة البيع: العدّاد والسلسلة، والإشعار الدائن، ورمز QR، وعدم التوقيع بمفتاح غير مسجّل.
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/zatca/csr.dart';
import 'package:pos_cashier/zatca/device_signer.dart';
import 'package:pos_cashier/zatca/key_store.dart';
import 'package:pos_cashier/zatca/onboarding.dart';
import 'package:pos_cashier/zatca/signer.dart';
import 'package:pos_cashier/zatca/ubl.dart';

class MemStorage implements SignerStorage {
  final kv = <String, String>{};
  final orders = <String, Map<String, dynamic>>{};
  @override
  Future<String?> get(String key) async => kv[key];
  @override
  Future<void> saveOrderWithKv(Map<String, dynamic> order, String key, String value) async {
    orders[order['id'] as String] = jsonDecode(jsonEncode(order)) as Map<String, dynamic>;
    kv[key] = value;
  }
}

List<int> _tags(String qr) {
  final b = base64Decode(qr);
  final out = <int>[];
  var p = 0;
  while (p < b.length) {
    out.add(b[p]);
    p += 2 + b[p + 1];
  }
  return out;
}

Map<String, dynamic> sampleOrder({String id = '11111111-1111-4111-8111-111111111111'}) => {
      'id': id,
      'invoiceNumber': 'RYD-01-2-0000007',
      'status': 'PAID',
      'subtotal': 2348,
      'discount': 0,
      'vatAmount': 352,
      'total': 2700,
      'createdAt': '2026-11-17T12:30:15.123456Z',
      'paidAt': '2026-11-17T12:30:15.123456Z',
      'items': [
        {'nameSnapshot': 'لاتيه — صغير', 'quantity': 1, 'unitPrice': 1600, 'taxRateBp': 1500, 'lineTotal': 1391},
        {'nameSnapshot': 'كوكيز', 'quantity': 2, 'unitPrice': 550, 'taxRateBp': 1500, 'lineTotal': 957},
      ],
      'payments': [
        {'method': 'CARD', 'amount': 2000},
        {'method': 'CASH', 'amount': 700},
      ],
    };

void main() {
  final fx = jsonDecode(File('test/fixtures/zatca_golden.json').readAsStringSync()) as Map<String, dynamic>;
  final key = BigInt.parse(fx['privateKeyHex'] as String, radix: 16);
  const deviceId = 'abcd1234-0000-4000-8000-000000000001';
  final cert = DeviceCertificate(
    certificateBase64: 'Q0VSVElGSUNBVEU=',
    issuer: 'CN=TSZEINVOICE-SubCA-1, DC=extgazt, DC=gov, DC=local',
    serial: '379112742831380471835263969587287663520528387',
    publicKeyDer: publicKeySpki(key),
    certSignature: Uint8List.fromList(List.filled(71, 7)),
  );
  const seller = UblSeller(
    name: 'شركة كيان للقهوة', vatNumber: '300000000000003', crNumber: '1010101010',
    street: 'طريق الملك فهد', buildingNumber: '1234', district: 'العليا', city: 'الرياض', postalCode: '12345',
  );
  final info = ZatcaStoreInfo(base64Encode(publicKeySpki(key)), seller, const []);

  late MemStorage storage;
  late DeviceInvoiceSigner signer;

  setUp(() async {
    storage = MemStorage();
    final store = MemorySecretStore()..data['zatca.key.$deviceId'] = keyToHex(key);
    storage.kv[certificateKvKey(deviceId)] = jsonEncode(cert.toJson());
    storage.kv[chainKvKey(deviceId)] = jsonEncode(const ChainState(41, initialPih).toJson());
    signer = DeviceInvoiceSigner(storage, DeviceKeyVault(store, deviceId), deviceId);
  });

  test('بيانات المستند من الطلب بنفس قواعد الخادم', () {
    final d = ublForOrder(sampleOrder(), type: 'INVOICE', icv: 42, pih: initialPih, seller: seller, deviceId: deviceId);
    expect(d.number, 'RYD-01-2-0000007');
    expect(isoSeconds(d.issuedAt), '2026-11-17T12:30:15');
    expect(d.paymentMeansCode, '48'); // الدفعة الأكبر بطاقة
    expect(d.lines[1].vat, 550 * 2 - 957);
    expect(d.billingReference, isNull);
    final noNumber = ublForOrder({...sampleOrder(), 'invoiceNumber': null}, type: 'INVOICE', icv: 42, pih: initialPih, seller: seller, deviceId: deviceId);
    expect(noNumber.number, 'INV-ABCD-000042');
  });

  test('الفاتورة تُوقَّع لحظة البيع: العدّاد يتقدّم والسلسلة تتصل، و QR بالوسوم 1–9', () async {
    final o1 = sampleOrder();
    expect(await signer.signAndSave(o1, type: 'INVOICE', info: info), isTrue);
    final doc1 = (storage.orders[o1['id']]!['zatca'] as List).single as Map<String, dynamic>;
    expect(doc1['ubl']['icv'], 42);
    expect(doc1['ubl']['previousHash'], initialPih);
    expect(_tags(doc1['qr']), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(signedQrFor(storage.orders[o1['id']]!), doc1['qr']);

    final o2 = sampleOrder(id: '22222222-2222-4222-8222-222222222222');
    await signer.signAndSave(o2, type: 'INVOICE', info: info);
    final doc2 = (storage.orders[o2['id']]!['zatca'] as List).single as Map<String, dynamic>;
    expect(doc2['ubl']['icv'], 43);
    expect(doc2['ubl']['previousHash'], doc1['hash'], reason: 'PIH = تجزئة الفاتورة السابقة');
    expect(ChainState.fromJson(storage.kv[chainKvKey(deviceId)])!.icv, 43);

    // التجزئة تعاد من البيانات المرسلة نفسها (هذا ما يفعله الخادم)
    expect(hashXml(buildCanonicalXml(ublForOrder(o2, type: 'INVOICE', icv: 43, pih: doc1['hash'], seller: seller, deviceId: deviceId))).length, 44);
  });

  test('إلغاء الطلب: إشعار دائن مرجعه رقم الفاتورة، ورقمه بلاحقة -C', () async {
    final o = sampleOrder();
    await signer.signAndSave(o, type: 'INVOICE', info: info);
    final saved = storage.orders[o['id']]!;
    final voided = {...saved, 'status': 'VOIDED', 'voidReason': 'خطأ في الطلب', 'voidedAt': '2026-11-17T12:40:00Z'};
    expect(await signer.signAndSave(voided, type: 'CREDIT_NOTE', info: info, billingReference: invoiceDocNumber(saved)), isTrue);
    final docs = (storage.orders[o['id']]!['zatca'] as List).cast<Map<String, dynamic>>();
    expect(docs.map((d) => d['type']), ['INVOICE', 'CREDIT_NOTE']);
    final cn = docs[1]['ubl'] as Map<String, dynamic>;
    expect(cn['number'], 'RYD-01-2-0000007-C');
    expect(cn['billingReference'], 'RYD-01-2-0000007');
    expect(cn['creditReason'], 'خطأ في الطلب');
    expect(cn['icv'], 43);
    // لا يُوقَّع نفس النوع مرتين
    expect(await signer.signAndSave(storage.orders[o['id']]!, type: 'CREDIT_NOTE', info: info), isFalse);
  });

  test('لا توقيع إن لم يطابق مفتاح الجهاز المفتاح المسجّل في الخادم، أو بلا سلسلة', () async {
    final other = ZatcaStoreInfo(base64Encode(publicKeySpki(generateDeviceKey())), seller, const []);
    expect(await signer.signAndSave(sampleOrder(), type: 'INVOICE', info: other), isFalse);
    expect(await signer.signAndSave(sampleOrder(), type: 'INVOICE', info: null), isFalse);
    storage.kv.remove(chainKvKey(deviceId));
    expect(await signer.signAndSave(sampleOrder(), type: 'INVOICE', info: info), isFalse);
    expect(storage.orders, isEmpty);
  });

  test('بيعان في نفس اللحظة لا يأخذان نفس العدّاد', () async {
    final orders = [for (var i = 0; i < 5; i++) sampleOrder(id: '33333333-3333-4333-8333-00000000000$i')];
    await Future.wait([for (final o in orders) signer.signAndSave(o, type: 'INVOICE', info: info)]);
    final icvs = [for (final o in orders) ((storage.orders[o['id']]!['zatca'] as List).single as Map)['ubl']['icv'] as int]..sort();
    expect(icvs, [42, 43, 44, 45, 46]);
  });

  test('مستندات قديمة معلّقة: الجهاز يوقّع تجزئاتها مرة واحدة', () async {
    final withBacklog = ZatcaStoreInfo(info.deviceKey, seller, [(id: 'doc-1', hash: fx['docs'][0]['hash'] as String)]);
    final sigs = await signer.signBacklog(withBacklog);
    expect(sigs.single['id'], 'doc-1');
    signer.markBacklogSent(['doc-1']);
    expect(await signer.signBacklog(withBacklog), isEmpty);
  });

  tearDownAll(() {
    // مستند موقّع كاملًا ليجمّعه الخادم بنفسه ويطابقه بايتًا ببايت (scripts/zatca-verify.ts)
    final o = sampleOrder();
    final d = ublForOrder(o, type: 'INVOICE', icv: 42, pih: initialPih, seller: seller, deviceId: deviceId);
    final at = DateTime.utc(2026, 11, 17, 12, 30, 16);
    final doc = signedDocJson(d, key, cert, at);
    final xml = signDocument(d, key, cert, signingTime: at).xml;
    File('test/fixtures/dart_device_doc.json').writeAsStringSync(jsonEncode({'doc': doc, 'xml': xml, 'cert': cert.toJson()}));
  });
}
