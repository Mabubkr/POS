// م-06: ساعة الجهاز الخاطئة تظهر للكاشير (يوم العمل والفاتورة يُبنيان على ساعة الجهاز)
import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/data/api_client.dart';
import 'package:pos_cashier/sync/sync_service.dart';

import 'support/fake_sync.dart';

void main() {
  SyncService make() => SyncService(FakeDb(), ApiClient(DeviceConfig('http://127.0.0.1:9/api/v1', 'd', 't')));

  test('فرق الساعة يُحسب من منتصف الرحلة، وأقل من 5 دقائق لا يُنبَّه', () {
    final s = make();
    final sent = DateTime.utc(2026, 11, 21, 10, 0, 0);
    // الرحلة 2 ثانية والخادم يرى 10:00:01 → الجهاز مضبوط
    s.noteServerTime('2026-11-21T10:00:01.000Z', sent, now: sent.add(const Duration(seconds: 2)));
    expect(s.clockSkew, Duration.zero);
    expect(s.clockWrong, isFalse);
    s.noteServerTime('2026-11-21T09:56:00.000Z', sent, now: sent);
    expect(s.clockWrong, isFalse, reason: '4 دقائق ضمن السماح');
  });

  test('الجهاز متأخر يومًا أو متقدم ساعتين: تنبيه بالاتجاه', () {
    final s = make();
    final sent = DateTime.utc(2026, 11, 20, 10);
    s.noteServerTime('2026-11-21T10:00:00.000Z', sent, now: sent);
    expect(s.clockWrong, isTrue);
    expect(s.clockSkew!.isNegative, isTrue);
    expect(s.clockSkew!.inDays, -1);
    s.noteServerTime('2026-11-20T08:00:00.000Z', sent, now: sent);
    expect(s.clockSkew, const Duration(hours: 2));
  });

  test('رد بلا وقت خادم لا يغيّر شيئًا', () {
    final s = make();
    s.noteServerTime(null, DateTime.now());
    expect(s.clockSkew, isNull);
    expect(s.clockWrong, isFalse);
  });
}
