import 'dart:async';
import 'dart:math';

import '../data/local_db.dart';

/// طبقة الربط بأجهزة الشبكة (مدى والبطاقات).
///
/// الكاشير يرسل المبلغ للجهاز، والعميل يمرر بطاقته عليه، ويعود الجهاز بالنتيجة ورقم العملية.
/// كل مزوّد (جيديا، نيوليب…) تطبيق لـ [PaymentTerminal]؛ الشاشات لا تعرف أي مزوّد خلفها.
/// [SimulatedTerminal] جهاز وهمي للتطوير والتدريب حتى تصل وثائق المزوّدين وأجهزة الاختبار.

enum TerminalStatus {
  /// وافق البنك: المبلغ خُصم
  approved,
  /// رفضه البنك أو البطاقة (رصيد، رمز خاطئ…)
  declined,
  /// ألغاه الكاشير أو العميل قبل إتمامه
  cancelled,
  /// لم يرد الجهاز في المهلة: النتيجة غير معروفة، تُراجع على الجهاز قبل إعادة المحاولة
  timeout,
  /// تعذّر الاتصال بالجهاز أو خطأ منه
  error,
}

/// طلب عملية: المبلغ بجزء من مئة من الوحدة (هللة) كبقية النظام
class TerminalRequest {
  final int amount;
  final String currency;
  /// معرّف الدفعة في الطلب: يربط العملية بها، ويمنع خصمها مرتين عند إعادة الإرسال
  final String paymentId;
  const TerminalRequest({required this.amount, required this.currency, required this.paymentId});
}

class TerminalResult {
  final TerminalStatus status;
  /// رقم العملية المرجعي من البنك (RRN): يُحفظ مع الدفعة ويُطبع
  final String? reference;
  /// رمز الموافقة
  final String? authCode;
  /// شبكة البطاقة: MADA, VISA, MASTERCARD…
  final String? scheme;
  /// آخر أرقام البطاقة فقط (لا يُحفظ الرقم الكامل أبدًا)
  final String? maskedPan;
  final String? terminalId;
  /// سبب الرفض أو الخطأ كما يعيده الجهاز
  final String? message;
  final int amount;
  const TerminalResult(this.status, {this.amount = 0, this.reference, this.authCode, this.scheme, this.maskedPan, this.terminalId, this.message});

  bool get approved => status == TerminalStatus.approved;
}

abstract class PaymentTerminal {
  /// للعرض في الإعدادات
  String get name;

  /// بيع: ينتظر حتى يرد الجهاز أو تنتهي المهلة أو يُلغى بـ [cancel]
  Future<TerminalResult> sale(TerminalRequest request);

  /// إلغاء بيع تم قبل إغلاق الطلب (عكس العملية في اليوم نفسه)
  Future<TerminalResult> voidSale(TerminalResult sale);

  /// استرجاع مبلغ لبطاقة العميل (مرتجع)
  Future<TerminalResult> refund(TerminalRequest request, {required String originalReference});

  /// يوقف العملية الجارية إن وُجدت (العميل لم يمرر بطاقته)
  Future<void> cancel();

  /// فحص الاتصال من الإعدادات
  Future<bool> ping();
}

/// ما يحدث في الجهاز الوهمي
enum SimOutcome { approve, decline, timeout }

/// جهاز وهمي: يحاكي انتظار العميل ثم يعيد النتيجة المختارة، برقم عملية ورمز موافقة وهميين.
class SimulatedTerminal implements PaymentTerminal {
  SimulatedTerminal({this.outcome = SimOutcome.approve, this.delay = const Duration(seconds: 2), Random? random})
      : _random = random ?? Random();

  SimOutcome outcome;
  final Duration delay;
  final Random _random;
  Completer<TerminalResult>? _pending;
  Timer? _timer;
  /// العمليات المعتمدة حسب الدفعة: إعادة إرسال الدفعة نفسها تعيد نتيجتها ولا تخصم مرتين
  final _byPayment = <String, TerminalResult>{};
  final _voided = <String>{};

  @override
  String get name => 'جهاز تجريبي (محاكاة)';

  String _digits(int n) => List.generate(n, (_) => _random.nextInt(10)).join();

  Future<TerminalResult> _wait(TerminalResult Function() done) {
    if (_pending != null) {
      return Future.value(const TerminalResult(TerminalStatus.error, message: 'الجهاز مشغول بعملية أخرى'));
    }
    final c = _pending = Completer<TerminalResult>();
    _timer = Timer(delay, () {
      if (!c.isCompleted) c.complete(done());
    });
    return c.future.whenComplete(() {
      _pending = null;
      _timer?.cancel();
      _timer = null;
    });
  }

  @override
  Future<TerminalResult> sale(TerminalRequest r) {
    if (r.amount <= 0) return Future.value(const TerminalResult(TerminalStatus.error, message: 'مبلغ غير صحيح'));
    final previous = _byPayment[r.paymentId];
    if (previous != null && !_voided.contains(previous.reference)) return Future.value(previous);
    return _wait(() {
      switch (outcome) {
        case SimOutcome.decline:
          return TerminalResult(TerminalStatus.declined, amount: r.amount, message: 'رفض البنك: رصيد غير كافٍ (51)');
        case SimOutcome.timeout:
          return TerminalResult(TerminalStatus.timeout, amount: r.amount, message: 'لم يرد الجهاز');
        case SimOutcome.approve:
          final res = TerminalResult(
            TerminalStatus.approved,
            amount: r.amount,
            reference: _digits(12),
            authCode: _digits(6),
            scheme: 'MADA',
            maskedPan: '**** ${_digits(4)}',
            terminalId: 'SIM00001',
          );
          _byPayment[r.paymentId] = res;
          return res;
      }
    });
  }

  @override
  Future<TerminalResult> voidSale(TerminalResult sale) async {
    if (!sale.approved || sale.reference == null) {
      return const TerminalResult(TerminalStatus.error, message: 'لا توجد عملية معتمدة لإلغائها');
    }
    _voided.add(sale.reference!);
    return TerminalResult(TerminalStatus.approved, amount: sale.amount, reference: sale.reference, terminalId: sale.terminalId);
  }

  @override
  Future<TerminalResult> refund(TerminalRequest r, {required String originalReference}) => _wait(() => outcome == SimOutcome.approve
      ? TerminalResult(TerminalStatus.approved, amount: r.amount, reference: _digits(12), authCode: _digits(6), terminalId: 'SIM00001')
      : TerminalResult(TerminalStatus.declined, amount: r.amount, message: 'رُفض الاسترجاع'));

  @override
  Future<void> cancel() async {
    final c = _pending;
    if (c != null && !c.isCompleted) c.complete(const TerminalResult(TerminalStatus.cancelled, message: 'أُلغيت العملية'));
  }

  @override
  Future<bool> ping() async => true;
}

/// نوع الجهاز المربوط بهذا الكاشير
enum TerminalType {
  /// بلا ربط: رقم العملية يُدخل يدويًا من إيصال الجهاز
  none,
  simulator,
  // geidea, neoleap: بعد وصول وثائق الربط (iPad) وأجهزة الاختبار
}

/// إعداد جهاز الشبكة لهذا الكاشير (محفوظ على الجهاز)
class TerminalSettings {
  TerminalSettings({this.type = TerminalType.none, this.simOutcome = SimOutcome.approve});
  TerminalType type;
  SimOutcome simOutcome;

  bool get configured => type != TerminalType.none;

  static Future<TerminalSettings> load(LocalDb db) async {
    final t = await db.get('terminal_type');
    final o = await db.get('terminal_sim');
    return TerminalSettings(
      type: TerminalType.values.firstWhere((x) => x.name == t, orElse: () => TerminalType.none),
      simOutcome: SimOutcome.values.firstWhere((x) => x.name == o, orElse: () => SimOutcome.approve),
    );
  }

  Future<void> save(LocalDb db) async {
    await db.set('terminal_type', type.name);
    await db.set('terminal_sim', simOutcome.name);
  }

  /// الجهاز حسب الإعداد (null = إدخال يدوي)
  PaymentTerminal? create({LocalDb? db}) {
    final t = switch (type) {
      TerminalType.none => null,
      TerminalType.simulator => SimulatedTerminal(outcome: simOutcome),
    };
    return t == null ? null : LoggedTerminal(t, log: db == null ? null : TerminalLog(db));
  }
}


/// سجل عمليات الجهاز على الكاشير (آخر 200 سطر) لتشخيص المشاكل عند ربط الجهاز الحقيقي.
/// لا يُكتب فيه رقم البطاقة ولا أي بيانات حساسة: المبلغ ومعرّف الدفعة والنتيجة ورقم العملية فقط.
class TerminalLog {
  TerminalLog(this.db);
  final LocalDb db;
  static const _key = 'terminal_log';
  static const _max = 200;

  Future<void> add(String line) async {
    final lines = await read();
    lines.add('${DateTime.now().toIso8601String()} $line');
    if (lines.length > _max) lines.removeRange(0, lines.length - _max);
    await db.set(_key, lines.join('\n'));
  }

  Future<void> clear() => db.set(_key, '');

  Future<List<String>> read() async {
    final v = await db.get(_key);
    return (v == null || v.isEmpty) ? <String>[] : v.split('\n');
  }
}

/// يغلّف أي جهاز: يسجّل كل عملية، ويحوّل أي استثناء غير متوقع من الربط إلى نتيجة خطأ
/// بدل أن ينهار الدفع، فلا يبقى الكاشير عالقًا ولا يُخصم من العميل دون علمه.
/// المبلغ في السجل بالوحدة الأساسية (35.00 SAR) لا بالهللة، حتى لا يُقرأ 3500 على أنه 3500 ريال
String _money(TerminalRequest r) => '${(r.amount / 100).toStringAsFixed(2)} ${r.currency}';

class LoggedTerminal implements PaymentTerminal {
  LoggedTerminal(this.inner, {this.log});
  final PaymentTerminal inner;
  final TerminalLog? log;

  @override
  String get name => inner.name;

  Future<TerminalResult> _run(String op, String detail, Future<TerminalResult> Function() f) async {
    await _note('$op بدأ $detail');
    TerminalResult r;
    try {
      r = await f();
    } catch (e) {
      // النتيجة غير معروفة: تُراجع على شاشة الجهاز قبل أي إعادة محاولة
      r = TerminalResult(TerminalStatus.error, message: 'خطأ في الربط بالجهاز: $e');
    }
    await _note('$op ${r.status.name} $detail${r.reference != null ? ' ref=${r.reference}' : ''}${r.message != null ? ' msg=${r.message}' : ''}');
    return r;
  }

  Future<void> _note(String line) async {
    try {
      await log?.add(line);
    } catch (_) {/* السجل لا يعطّل الدفع */}
  }

  @override
  Future<TerminalResult> sale(TerminalRequest r) => _run('بيع', 'pay=${r.paymentId} amount=${_money(r)}', () => inner.sale(r));

  @override
  Future<TerminalResult> voidSale(TerminalResult sale) => _run('إلغاء', 'ref=${sale.reference}', () => inner.voidSale(sale));

  @override
  Future<TerminalResult> refund(TerminalRequest r, {required String originalReference}) =>
      _run('استرجاع', 'pay=${r.paymentId} amount=${r.amount} orig=$originalReference', () => inner.refund(r, originalReference: originalReference));

  @override
  Future<void> cancel() async {
    await _note('إلغاء العملية الجارية');
    try {
      await inner.cancel();
    } catch (e) {
      await _note('فشل الإلغاء: $e');
    }
  }

  @override
  Future<bool> ping() async {
    try {
      final ok = await inner.ping();
      await _note('فحص الاتصال: ${ok ? 'ناجح' : 'فشل'}');
      return ok;
    } catch (e) {
      await _note('فحص الاتصال خطأ: $e');
      return false;
    }
  }
}
