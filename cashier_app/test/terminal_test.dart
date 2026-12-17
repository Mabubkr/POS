import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/payments/terminal.dart';

import 'support/fake_sync.dart';

/// الجهاز الوهمي: الموافقة والرفض والمهلة والإلغاء، وعدم الخصم مرتين للدفعة نفسها
void main() {
  const req = TerminalRequest(amount: 1500, currency: 'SAR', paymentId: 'pay-1');
  SimulatedTerminal sim([SimOutcome o = SimOutcome.approve]) => SimulatedTerminal(outcome: o, delay: const Duration(milliseconds: 5));

  test('موافقة: رقم عملية من 12 رقمًا ورمز موافقة وآخر أرقام البطاقة فقط', () async {
    final r = await sim().sale(req);
    expect(r.approved, isTrue);
    expect(r.amount, 1500);
    expect(r.reference, matches(RegExp(r'^\d{12}$')));
    expect(r.authCode, matches(RegExp(r'^\d{6}$')));
    expect(r.maskedPan, matches(RegExp(r'^\*{4} \d{4}$')));
  });

  test('الدفعة نفسها لا تُخصم مرتين، وبعد إلغائها تُخصم من جديد', () async {
    final t = sim();
    final a = await t.sale(req);
    final again = await t.sale(req);
    expect(again.reference, a.reference);
    expect((await t.voidSale(a)).approved, isTrue);
    final fresh = await t.sale(req);
    expect(fresh.reference, isNot(a.reference));
  });

  test('رفض ومهلة: بلا رقم عملية', () async {
    final d = await sim(SimOutcome.decline).sale(req);
    expect([d.status, d.reference], [TerminalStatus.declined, null]);
    expect(d.message, contains('رفض'));
    final t = await sim(SimOutcome.timeout).sale(req);
    expect(t.status, TerminalStatus.timeout);
  });

  test('إلغاء العملية الجارية، والجهاز مشغول بعملية واحدة فقط', () async {
    final t = SimulatedTerminal(delay: const Duration(seconds: 30));
    final pending = t.sale(req);
    final busy = await t.sale(const TerminalRequest(amount: 100, currency: 'SAR', paymentId: 'pay-2'));
    expect(busy.status, TerminalStatus.error);
    await t.cancel();
    expect((await pending).status, TerminalStatus.cancelled);
    expect((await sim().sale(const TerminalRequest(amount: 0, currency: 'SAR', paymentId: 'x'))).status, TerminalStatus.error);
  });

  test('الإعداد يُحفظ على الجهاز، وبلا ربط لا يوجد جهاز', () async {
    final db = FakeDb();
    expect((await TerminalSettings.load(db)).create(), isNull);
    await TerminalSettings(type: TerminalType.simulator, simOutcome: SimOutcome.decline).save(db);
    final s = await TerminalSettings.load(db);
    expect([s.type, s.simOutcome], [TerminalType.simulator, SimOutcome.decline]);
    final t = s.create(db: db);
    expect(t, isA<LoggedTerminal>());
    expect((t as LoggedTerminal).inner, isA<SimulatedTerminal>());
  });

  test('التغليف يسجّل العملية، وأي استثناء من الربط يصير خطأ لا انهيارًا', () async {
    final db = FakeDb();
    final log = TerminalLog(db);
    final ok = LoggedTerminal(sim(), log: log);
    expect((await ok.sale(req)).approved, isTrue);
    final bad = LoggedTerminal(_Throwing(), log: log);
    final r = await bad.sale(const TerminalRequest(amount: 700, currency: 'SAR', paymentId: 'pay-9'));
    expect(r.status, TerminalStatus.error);
    expect(r.message, contains('boom'));
    expect(await bad.ping(), isFalse);
    final lines = (await log.read()).join('\n');
    expect(lines, contains('pay=pay-1'));
    expect(lines, contains('pay=pay-9'));
    expect(lines, contains('amount=15.00 SAR'));
    expect(lines, contains('amount=7.00 SAR'));
    expect(lines, isNot(contains('****')), reason: 'لا يُسجَّل رقم البطاقة');
    await log.clear();
    expect(await log.read(), isEmpty);
  });
}

class _Throwing implements PaymentTerminal {
  @override
  String get name => 'x';
  @override
  Future<TerminalResult> sale(TerminalRequest request) async => throw Exception('boom');
  @override
  Future<TerminalResult> voidSale(TerminalResult sale) async => throw Exception('boom');
  @override
  Future<TerminalResult> refund(TerminalRequest request, {required String originalReference}) async => throw Exception('boom');
  @override
  Future<void> cancel() async => throw Exception('boom');
  @override
  Future<bool> ping() async => throw Exception('boom');
}
