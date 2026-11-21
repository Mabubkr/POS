// ربط الجهاز بالهيئة والمفتاح الخاص على الجهاز (ح1-3) — يقابل backend/src/zatca/device-onboarding.ts:
//  1) start  : الخادم يعطي بيانات طلب الشهادة.
//  2) csr    : الجهاز يولّد مفتاحًا (معلّقًا) ويرسل الطلب مع OTP ← شهادة الامتثال.
//  3) finish : الجهاز يوقّع ثلاثة مستندات نموذجية بمفتاحه ← فحص المطابقة وشهادة الإنتاج.
// عند النجاح يصبح المفتاح المعلّق هو الفعّال وتُحفظ الشهادة؛ عند الفشل يُلغى المعلّق ولا يتأثر الربط الحالي.
import 'dart:convert';

import 'package:uuid/uuid.dart';

import '../core/i18n.dart';
import 'csr.dart';
import 'key_store.dart';
import 'signer.dart';
import 'ubl.dart';

typedef OnboardCall = Future<Map<String, dynamic>> Function(Map<String, dynamic> body);

class OnboardOutcome {
  final bool ok;
  final String? error;
  final DeviceCertificate? certificate;
  const OnboardOutcome.success(this.certificate)
      : ok = true,
        error = null;
  const OnboardOutcome.failure(this.error)
      : ok = false,
        certificate = null;
}

/// المستندات النموذجية الثلاثة لفحص المطابقة، بسلسلة تجزئة مستقلة عن فواتير الجهاز
List<Map<String, dynamic>> complianceSamples(UblSeller seller, BigInt key, DeviceCertificate cert, {DateTime? now}) {
  final at = now ?? DateTime.now();
  var pih = initialPih;
  final out = <Map<String, dynamic>>[];
  const types = ['INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE'];
  for (var i = 0; i < types.length; i++) {
    final type = types[i];
    final d = UblDocument(
      type: type,
      number: 'CMP-${i + 1}',
      uuid: const Uuid().v4(),
      issuedAt: at,
      icv: i + 1,
      previousHash: pih,
      seller: seller,
      lines: const [UblLine(name: 'Compliance item', quantity: 1, net: 1000, vat: 150, taxRateBp: 1500)],
      discountNet: 0,
      subtotal: 1000,
      vatAmount: 150,
      total: 1150,
      paymentMeansCode: '10',
      billingReference: type == 'INVOICE' ? null : 'CMP-1',
      creditReason: type == 'INVOICE' ? null : 'Compliance check',
    );
    final s = signDocument(d, key, cert, signingTime: at);
    pih = hashXml(buildCanonicalXml(d));
    out.add({'type': type, 'uuid': d.uuid, 'invoiceHash': s.invoiceHash, 'xml': s.xml});
  }
  return out;
}

UblSeller sellerFromJson(Map<String, dynamic> j) => UblSeller(
      name: j['name'] as String,
      vatNumber: j['vatNumber'] as String,
      crNumber: j['crNumber'] as String?,
      street: j['street'] as String?,
      buildingNumber: j['buildingNumber'] as String?,
      district: j['district'] as String?,
      city: j['city'] as String?,
      postalCode: j['postalCode'] as String?,
    );

class DeviceOnboarding {
  final OnboardCall start;
  final OnboardCall csr;
  final OnboardCall finish;
  final DeviceKeyVault vault;
  /// بعد الربط: حفظ شهادة الإنتاج (عامة — ليست سرية) وموضع السلسلة الذي يكمل منه الجهاز
  final Future<void> Function(DeviceCertificate cert, int icv, String pih) onLinked;

  DeviceOnboarding({
    required this.start,
    required this.csr,
    required this.finish,
    required this.vault,
    required this.onLinked,
  });

  /// [onStep] يُستدعى عند بدء كل مرحلة (لعرض التقدم). أخطاء الشبكة/الخادم تُرمى كما هي.
  Future<OnboardOutcome> run({
    required String userId,
    required String pin,
    required String otp,
    void Function(String step)? onStep,
  }) async {
    final auth = {'userId': userId, 'pin': pin};
    var pendingCreated = false;
    // بعد إرسال الخطوة الأخيرة قد يكون الخادم حفظ المفتاح وضاع الرد: لا يُحذف المفتاح المؤقت،
    // فيكمل الجهاز الربط من حالة الخادم (recoverLostLink)
    var finishSent = false;
    try {
      onStep?.call(tr('تجهيز بيانات الجهاز'));
      final s = await start(auth);
      final env = s['env'] as String;
      final input = CsrInput.fromJson(s['csr'] as Map<String, dynamic>);
      final seller = sellerFromJson(s['seller'] as Map<String, dynamic>);

      onStep?.call(tr('إنشاء مفتاح الجهاز وطلب الشهادة'));
      final key = await vault.newPending();
      pendingCreated = true;
      final req = buildCsr(input, key);

      onStep?.call(tr('طلب شهادة الامتثال من الهيئة'));
      final c = await csr({...auth, 'otp': otp, 'csr': req.csrForApi});
      if (c['status'] != 'COMPLIANCE') {
        await vault.discardPending();
        return OnboardOutcome.failure(c['error'] as String? ?? tr('تعذّر الربط — تأكد من الرمز وحاول مرة أخرى'));
      }
      final compliance = DeviceCertificate.fromJson(c['certificate'] as Map<String, dynamic>);
      // بوابة المطورين (SANDBOX) تعيد شهادة تجريبية ثابتة لا تخص مفتاح الجهاز
      if (env != 'SANDBOX' && !await vault.matches(compliance.publicKeyDer, pendingKey: true)) {
        await vault.discardPending();
        return OnboardOutcome.failure(tr('شهادة الامتثال لا تطابق مفتاح الجهاز'));
      }

      onStep?.call(tr('توقيع المستندات النموذجية على الجهاز'));
      final samples = complianceSamples(seller, key, compliance);

      onStep?.call(tr('فحص المطابقة وإصدار شهادة الإنتاج'));
      finishSent = true;
      final f = await finish({...auth, 'samples': samples});
      if (f['status'] != 'ACTIVE') {
        await vault.discardPending();
        return OnboardOutcome.failure(f['error'] as String? ?? tr('تعذّر الربط — حاول مرة أخرى'));
      }
      final cert = DeviceCertificate.fromJson(f['certificate'] as Map<String, dynamic>);
      if (env != 'SANDBOX' && !await vault.matches(cert.publicKeyDer, pendingKey: true)) {
        await vault.discardPending();
        return OnboardOutcome.failure(tr('شهادة الإنتاج لا تطابق مفتاح الجهاز'));
      }
      final chain = f['chain'] as Map<String, dynamic>? ?? const {};
      await vault.promote();
      await onLinked(cert, (chain['icv'] as num?)?.toInt() ?? 0, chain['pih'] as String? ?? initialPih);
      return OnboardOutcome.success(cert);
    } catch (_) {
      if (pendingCreated && !finishSent) await vault.discardPending();
      rethrow;
    }
  }
}

/// ضاع رد خطوة الربط الأخيرة: الخادم فعّل الجهاز بمفتاحه وحفظه، والجهاز لم يعلم فلا يوقّع شيئًا.
/// إن كان مفتاح الجهاز المؤقت هو المفتاح الذي حفظه الخادم، يُعتمد ويُكمل الربط بشهادة الخادم وسلسلته.
/// true = أُكمل الربط الآن.
Future<bool> recoverLostLink({
  required Map<String, dynamic> status,
  required DeviceKeyVault vault,
  required Future<void> Function(DeviceCertificate cert, int icv, String pih) onLinked,
}) async {
  if (status['keyOnDevice'] != true || status['status'] != 'ACTIVE') return false;
  final cert = status['certificate'], chain = status['chain'], key = status['deviceKey'];
  if (cert is! Map<String, dynamic> || chain is! Map<String, dynamic> || key is! String) return false;
  if (await vault.pending() == null) return false;
  final spki = base64Decode(key);
  if (await vault.matches(spki)) return false; // مربوط بهذا المفتاح فعلًا
  if (!await vault.matches(spki, pendingKey: true)) return false; // مفتاح آخر: لا يُعتمد
  await vault.promote();
  await onLinked(DeviceCertificate.fromJson(cert), (chain['icv'] as num?)?.toInt() ?? 0, chain['pih'] as String? ?? initialPih);
  return true;
}

/// مفتاح حفظ الشهادة في جدول kv المحلي
String certificateKvKey(String deviceId) => 'zatca.cert.$deviceId';

DeviceCertificate? certificateFromKv(String? json) {
  if (json == null) return null;
  try {
    return DeviceCertificate.fromJson(jsonDecode(json) as Map<String, dynamic>);
  } catch (_) {
    return null;
  }
}
