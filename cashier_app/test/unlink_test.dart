// فك الارتباط من اللوحة على الكاشير: الطلب يصل مع الدفع، والرمز لا يُطلب مع وردية مفتوحة أو عمليات غير مرفوعة،
// ورفض DEVICE_UNLINKED يُعلن فورًا (بلا انتظار رفض ثانٍ).
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/data/api_client.dart';
import 'package:pos_cashier/data/local_db.dart';
import 'package:pos_cashier/screens/relink.dart';
import 'package:pos_cashier/sync/sync_service.dart';

import 'sales_screen_test.dart' show testMenu;
import 'support/fake_sync.dart';

/// خادم مُبرمج: الدفع يرد بحالة طلب الفصل، والرمز يُعدّ مرات طلبه
class _UnlinkApi extends ApiClient {
  _UnlinkApi() : super(DeviceConfig('http://x/api/v1', 'dev-1', 'tok'));
  bool requested = true;
  Object? pushError;
  int codeCalls = 0;

  @override
  Future<Map<String, dynamic>> push({
    required List<Map<String, dynamic>> shifts,
    required List<Map<String, dynamic>> orders,
    List<Map<String, dynamic>> cashMovements = const [],
    int? pendingTotal,
    String? oldestOutsideBatch,
    List<Map<String, dynamic>> zatcaSignatures = const [],
  }) async {
    if (pushError != null) throw pushError!;
    return {'orders': [for (final o in orders) {'id': o['id'], 'result': 'accepted'}], 'cashMovements': const [], 'unlinkRequested': requested};
  }

  @override
  Future<Map<String, dynamic>> unlinkCode({required int pending, required int openShifts}) async {
    codeCalls++;
    return {'code': '482913', 'expiresAt': DateTime.now().add(const Duration(minutes: 10)).toUtc().toIso8601String()};
  }

  @override
  Future<void> postErrors(List<Map<String, String>> batch, String version) async {}
}

void main() {
  late Directory dir;
  late LocalDb db;
  setUp(() async {
    dir = await Directory.systemTemp.createTemp('pos_unlink_');
    db = await LocalDb.open(path: '${dir.path}/unlink.db');
  });
  tearDown(() async {
    await db.db.close();
    await dir.delete(recursive: true);
  });

  test('وردية مفتوحة: لا رمز وتُذكر السبب؛ بعد إغلاقها ورفعها يظهر الرمز، والإلغاء يخفيه', () async {
    final api = _UnlinkApi();
    final sync = SyncService(db, api);
    final s = {'id': 's1', 'userId': 'u1', 'openedAt': '2026-12-07T06:00:00Z', 'openingCash': 0};
    await db.saveShift(s);

    await sync.pushNow();
    expect(sync.unlinkRequested, isTrue);
    expect(sync.unlinkCode, isNull);
    expect(sync.unlinkWaiting, contains('أغلق الوردية'));
    expect(api.codeCalls, 0);

    await db.saveShift({...s, 'closedAt': '2026-12-07T14:00:00Z', 'closingCash': 0, 'expectedCash': 0});
    await sync.pushNow();
    expect(sync.unlinkCode, '482913');
    expect(api.codeCalls, 1);

    await sync.pushNow();
    expect(api.codeCalls, 1, reason: 'الرمز ساري: لا يُطلب غيره');

    api.requested = false;
    await sync.pushNow();
    expect(sync.unlinkRequested, isFalse);
    expect(sync.unlinkCode, isNull);
  });

  test('DEVICE_UNLINKED يُعلن من أول رفض', () async {
    final api = _UnlinkApi()..pushError = ApiException(401, '{"code":"DEVICE_UNLINKED"}');
    final sync = SyncService(db, api);
    await sync.pushNow();
    expect(sync.unlinked, isTrue);
    expect(rejectReason(sync.rejectCode), contains('فُك ارتباط'));
  });

  testWidgets('الشريط يعرض الرمز في شاشة الدخول، ويذكّر بلا رمز في شاشة البيع', (tester) async {
    final sync = fakeSync(testMenu())
      ..unlinkRequested = true
      ..unlinkCode = '482913';
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: Column(children: [UnlinkRequestBanner(sync: sync)]))));
    expect(find.text('482 913'), findsOneWidget);
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: Column(children: [UnlinkRequestBanner(key: const ValueKey(2), sync: sync, showCode: false)]))));
    expect(find.text('482 913'), findsNothing);
    expect(find.textContaining('لا يمكن فتح وردية جديدة'), findsOneWidget);
  });
}
