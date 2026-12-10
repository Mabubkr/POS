// بطاقة الصنف في شاشة البيع: الصورة المحفوظة على الجهاز تُعرض من القرص، وبدونها من الشبكة.
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/data/image_store.dart';
import 'package:pos_cashier/models/menu.dart';
import 'package:pos_cashier/screens/sales_screen.dart';

import 'support/fake_sync.dart';

/// PNG بنقطة واحدة صالحة للفك
final _png = base64Decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==');
const _url = '/uploads/products/esp-abc123.png';

Menu _menu() => Menu.fromJson(jsonDecode(jsonEncode({
      'store': {
        'companyName': 'كيان', 'vatNumber': '310874375800003', 'branchName': 'فرع العليا',
        'orderTypes': ['TAKEAWAY'], 'invoiceTemplate': 'RYD-01-1-{SEQ}',
      },
      'categories': [{'id': 'coffee', 'name': 'قهوة'}],
      'products': [
        {'id': 'esp', 'categoryId': 'coffee', 'name': 'إسبريسو', 'price': 1000, 'imageUrl': _url},
        {'id': 'tea', 'categoryId': 'coffee', 'name': 'شاي', 'price': 500},
      ],
      'modifierGroups': [],
      'tables': [],
      'users': [],
      'tenders': [{'id': 't-cash', 'code': 'CASH', 'name': 'نقدًا', 'kind': 'CASH'}],
    })));

Future<void> _open(WidgetTester tester, ImageStore? store) async {
  tester.view.physicalSize = const Size(1400, 900);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final sync = fakeSync(_menu());
  if (store != null) sync.images = store;
  final user = StaffUser.fromJson({'id': 'owner', 'name': 'سارة', 'role': {'permissions': ['*']}});
  final shift = {'id': 's1', 'userId': 'owner', 'openedAt': DateTime.now().toUtc().toIso8601String(), 'openingCash': 0};
  final prev = FlutterError.onError;
  FlutterError.onError = (d) {
    if (d.exceptionAsString().contains('overflowed')) return;
    prev?.call(d);
  };
  addTearDown(() => FlutterError.onError = prev);
  await tester.pumpWidget(MaterialApp(
    builder: (context, child) => Directionality(textDirection: TextDirection.rtl, child: child!),
    home: SalesScreen(sync: sync, user: user, shift: shift),
  ));
  await tester.pump(const Duration(milliseconds: 300));
  addTearDown(() => tester.pumpWidget(const SizedBox()));
}

/// مزوّدات صور الشاشة (cacheWidth يلف الملف بـ ResizeImage)
List<ImageProvider> _providers(WidgetTester tester) => [
      for (final i in tester.widgetList<Image>(find.byType(Image))) i.image is ResizeImage ? (i.image as ResizeImage).imageProvider : i.image,
    ];

void main() {
  testWidgets('صورة محفوظة على الجهاز: تُعرض من الملف لا من الشبكة', (tester) async {
    final dir = Directory.systemTemp.createTempSync('pos_img_ui_');
    addTearDown(() => dir.deleteSync(recursive: true));
    final store = ImageStore(Directory('${dir.path}/imgs'));
    await tester.runAsync(() async {
      Directory('${dir.path}/imgs').createSync(recursive: true);
      File('${dir.path}/imgs/${ImageStore.nameOf(_url)}').writeAsBytesSync(_png);
      await store.load();
    });
    await _open(tester, store);

    final providers = _providers(tester);
    expect(providers.whereType<FileImage>(), hasLength(1), reason: 'صنف واحد له صورة محفوظة');
    expect(providers.whereType<NetworkImage>(), isEmpty, reason: 'لا طلب شبكة لصورة محفوظة');
  });

  testWidgets('صورة لم تُحفظ بعد: تُطلب من الشبكة، والصنف بلا صورة يعرض الحرف الأول', (tester) async {
    final dir = Directory.systemTemp.createTempSync('pos_img_ui_');
    addTearDown(() => dir.deleteSync(recursive: true));
    await _open(tester, ImageStore(Directory('${dir.path}/imgs')));

    final providers = _providers(tester);
    expect(providers.whereType<FileImage>(), isEmpty);
    expect(providers.whereType<NetworkImage>(), hasLength(1));
    expect(find.text('ش'), findsWidgets, reason: 'الحرف الأول لصنف بلا صورة');
  });
}
