// «الجهاز غير مربوط» و«ربط من جديد»: رفض الخادم يُعلن بعد رفضين متتاليين، والفصل يمسح بيانات الفرع
// ويُبقي تفضيلات الجهاز، وشاشة ما لم يُرفع لا تسمح بالمتابعة قبل كتابة العدد.
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/data/api_client.dart';
import 'package:pos_cashier/data/device_config_store.dart';
import 'package:pos_cashier/data/local_db.dart';
import 'package:pos_cashier/screens/relink.dart';
import 'package:pos_cashier/sync/sync_service.dart';
import 'package:pos_cashier/zatca/key_store.dart';

import 'sales_screen_test.dart' show testMenu;
import 'support/fake_sync.dart';

Map<String, dynamic> _order(String id, int total, {String method = 'CASH'}) => {
      'id': id, 'orderNumber': 7, 'invoiceNumber': 'INV-$id', 'status': 'PAID', 'total': total,
      'createdAt': '2026-12-07T10:00:00Z', 'userId': 'u1', 'items': const [],
      'payments': [{'method': method, 'amount': total, 'tendered': total}],
    };

class _UnsentDb extends FakeDb {
  _UnsentDb(this.unsent);
  final List<Map<String, dynamic>> unsent;
  @override
  Future<List<Map<String, dynamic>>> unsentOrders() async => unsent;
}

void main() {
  group('قاعدة الجهاز', () {
    late Directory dir;
    late LocalDb db;
    setUp(() async {
      dir = await Directory.systemTemp.createTemp('pos_relink_');
      db = await LocalDb.open(path: '${dir.path}/relink.db');
    });
    tearDown(() async {
      await db.db.close();
      await dir.delete(recursive: true);
    });

    test('عدّ ما لم يُرفع: المعلّق والمرفوض والنقد والورديات', () async {
      await db.saveOrder(_order('a', 1000));
      await db.saveOrder(_order('b', 2000));
      await db.markOrderRejected('b', 'سبب');
      await db.saveOrder(_order('c', 3000));
      await db.markOrderSynced('c');
      await db.saveCashMovement({'id': 'm1', 'shiftId': 's1', 'type': 'IN', 'amount': 500, 'reason': 'x', 'createdAt': '2026-12-07T10:00:00Z'});
      await db.saveShift({'id': 's1', 'userId': 'u1', 'openedAt': '2026-12-07T06:00:00Z', 'openingCash': 0});
      final n = await db.unsentCounts();
      expect([n.orders, n.cash, n.shifts], [2, 1, 1]);
      expect((await db.unsentOrders()).map((o) => o['id']), ['a', 'b']);
    });

    test('الفصل: يمسح الطلبات والمنيو والرمز ومفتاح الفوترة، ويُبقي اللغة والثيم والطابعة', () async {
      final vault = MemorySecretStore();
      await DeviceConfigStore(db, store: vault).save(DeviceConfig('https://old/api/v1', 'dev-1', 'tok'));
      vault.data['zatca.key.dev-1'] = 'k';
      vault.data['zatca.pending.dev-1'] = 'p';
      vault.data['zatca.key.other'] = 'keep';
      await db.saveOrder(_order('a', 1000));
      await db.saveShift({'id': 's1', 'userId': 'u1', 'openedAt': '2026-12-07T06:00:00Z', 'openingCash': 0});
      for (final k in ['menu', 'logo_url', 'ui_lang', 'ui_theme', 'printer_host', 'terminal_type']) {
        await db.set(k, 'v');
      }

      await unlinkDevice(db, store: vault);

      expect(await DeviceConfigStore(db, store: vault).load(), isNull);
      expect(vault.data.keys, ['zatca.key.other']);
      final n = await db.unsentCounts();
      expect([n.orders, n.cash, n.shifts], [0, 0, 0]);
      expect(await db.get('menu'), isNull);
      expect(await db.get('logo_url'), isNull);
      for (final k in ['ui_lang', 'ui_theme', 'printer_host', 'terminal_type']) {
        expect(await db.get(k), 'v', reason: k);
      }
    });
  });

  group('رفض الخادم', () {
    late HttpServer server;
    var status = 401;
    setUp(() async {
      status = 401;
      server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      server.listen((r) {
        r.response.statusCode = status;
        r.response.headers.contentType = ContentType.json;
        r.response.write(jsonEncode({'statusCode': status, 'message': 'Unknown device', 'code': 'DEVICE_UNKNOWN'}));
        r.response.close();
      });
    });
    tearDown(() => server.close(force: true));

    test('رفض واحد لا يُنذر، والثاني يُعلن السبب، وانقطاع الخادم لا يمحوه', () async {
      final sync = SyncService(FakeDb(), ApiClient(DeviceConfig('http://127.0.0.1:${server.port}/api/v1', 'dev-1', 'tok')));
      await sync.pullMenu();
      expect(sync.deviceRejected, isFalse);
      await sync.pullMenu();
      expect(sync.rejectCode, 'DEVICE_UNKNOWN');
      status = 503; // الخادم يصحو أو مشغول: لا يغيّر الحكم
      await sync.pullMenu();
      expect(sync.rejectCode, 'DEVICE_UNKNOWN');
    });

    test('رمز السبب يُقرأ من رد الخادم', () {
      expect(ApiException(401, '{"code":"DEVICE_TOKEN_INVALID"}').code, 'DEVICE_TOKEN_INVALID');
      expect(ApiException(401, 'not json').code, isNull);
    });
  });

  testWidgets('الشريط يظهر فقط عند الرفض ويذكر السبب', (tester) async {
    final sync = fakeSync(testMenu());
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: DeviceRejectedBanner(sync: sync))));
    expect(find.text('ربط من جديد'), findsNothing);
    sync.rejectCode = 'DEVICE_UNKNOWN';
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: DeviceRejectedBanner(key: const ValueKey(2), sync: sync))));
    expect(find.text('ربط من جديد'), findsOneWidget);
    expect(find.textContaining('قاعدة بيانات جديدة'), findsOneWidget);
  });

  testWidgets('ما لم يُرفع: المتابعة مقفولة حتى يُكتب عدد الطلبات', (tester) async {
    tester.view.physicalSize = const Size(1400, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final sync = fakeSync(testMenu(), db: _UnsentDb([_order('a', 1000), _order('b', 2500, method: 'CARD')]));
    bool? result;
    await tester.pumpWidget(MaterialApp(
      home: Builder(builder: (c) => TextButton(
            onPressed: () async => result = await Navigator.push<bool>(c, MaterialPageRoute(builder: (_) => UnsentScreen(sync: sync))),
            child: const Text('open'),
          )),
    ));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.textContaining('INV-a'), findsWidgets);
    final go = find.widgetWithText(FilledButton, 'متابعة الفصل');
    expect(tester.widget<FilledButton>(go).onPressed, isNull);
    await tester.enterText(find.byType(TextField), '1');
    await tester.pump();
    expect(tester.widget<FilledButton>(go).onPressed, isNull, reason: 'العدد خاطئ');
    await tester.enterText(find.byType(TextField), '2');
    await tester.pump();
    await tester.tap(go);
    await tester.pumpAndSettle();
    expect(result, isTrue);
  });
}
