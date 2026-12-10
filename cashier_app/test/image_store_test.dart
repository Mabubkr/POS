// صور المنتجات على الجهاز: تُحمَّل مع المزامنة وتبقى بلا إنترنت، ولا يفسدها انقطاع أو ملف خاطئ.
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/data/image_store.dart';
import 'package:pos_cashier/data/local_db.dart';

void main() {
  late Directory tmp;
  late HttpServer server;
  late String base;
  final hits = <String, int>{};
  // رد لكل مسار: (status, content-type, bytes)
  final routes = <String, (int, String, List<int>)>{};

  String url(String path) => '$base$path';
  final png = Uint8List.fromList([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);

  setUp(() async {
    tmp = await Directory.systemTemp.createTemp('pos_img_');
    hits.clear();
    routes
      ..clear()
      ..['/uploads/products/a.jpg'] = (200, 'image/jpeg', png)
      ..['/uploads/products/b.png'] = (200, 'image/png', [...png, 9]);
    server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    base = 'http://127.0.0.1:${server.port}';
    server.listen((req) async {
      hits[req.uri.path] = (hits[req.uri.path] ?? 0) + 1;
      final r = routes[req.uri.path];
      if (r == null) {
        req.response.statusCode = 404;
      } else {
        req.response.statusCode = r.$1;
        req.response.headers.set('content-type', r.$2);
        req.response.add(r.$3);
      }
      await req.response.close();
    });
  });
  tearDown(() async {
    await server.close(force: true);
    await tmp.delete(recursive: true);
  });

  ImageStore store() => ImageStore(Directory('${tmp.path}/product_images'));

  test('تحميل الصور الناقصة وحفظها، ثم تظهر من القرص بلا شبكة', () async {
    final s = store();
    final changed = await s.sync(['/uploads/products/a.jpg', '/uploads/products/b.png'], url);
    expect(changed, isTrue);
    expect(s.fileFor('/uploads/products/a.jpg')!.readAsBytesSync(), png);
    expect(s.fileFor('/uploads/products/b.png'), isNotNull);

    // جهاز أعيد تشغيله: يقرأ المحفوظ من القرص دون أي طلب
    await server.close(force: true);
    final again = store();
    await again.load();
    expect(again.fileFor('/uploads/products/a.jpg')!.readAsBytesSync(), png);
    expect(again.count, 2);
  });

  test('لا يعيد تحميل صورة محفوظة', () async {
    final s = store();
    await s.sync(['/uploads/products/a.jpg'], url);
    final changed = await s.sync(['/uploads/products/a.jpg'], url);
    expect(changed, isFalse);
    expect(hits['/uploads/products/a.jpg'], 1);
  });

  test('صورة خرجت من المنيو تُحذف، فلا يكبر المجلد', () async {
    final s = store();
    await s.sync(['/uploads/products/a.jpg', '/uploads/products/b.png'], url);
    final changed = await s.sync(['/uploads/products/b.png'], url);
    expect(changed, isTrue);
    expect(s.fileFor('/uploads/products/a.jpg'), isNull);
    expect(Directory('${tmp.path}/product_images').listSync().length, 1);
  });

  test('استبدال الصورة (رابط جديد): الجديدة تُحمَّل والقديمة تُحذف', () async {
    routes['/uploads/products/a-2.jpg'] = (200, 'image/jpeg', [...png, 7]);
    final s = store();
    await s.sync(['/uploads/products/a.jpg'], url);
    await s.sync(['/uploads/products/a-2.jpg'], url);
    expect(s.fileFor('/uploads/products/a.jpg'), isNull);
    expect(s.fileFor('/uploads/products/a-2.jpg')!.readAsBytesSync(), [...png, 7]);
  });

  test('بلا اتصال: لا يرمي ولا يترك ملفات ناقصة، وما حُفظ قبلها يبقى', () async {
    final s = store();
    await s.sync(['/uploads/products/a.jpg'], url);
    await server.close(force: true); // انقطاع
    final changed = await s.sync(['/uploads/products/a.jpg', '/uploads/products/b.png'], url);
    expect(changed, isFalse);
    expect(s.fileFor('/uploads/products/a.jpg'), isNotNull);
    expect(s.fileFor('/uploads/products/b.png'), isNull);
    final names = Directory('${tmp.path}/product_images').listSync().map((e) => e.path).toList();
    expect(names.where((n) => n.endsWith('.tmp')), isEmpty);
  });

  test('رد غير صالح لا يُحفظ: 404 وما ليس صورة وملف فارغ وأكبر من الحد', () async {
    routes['/uploads/products/html.jpg'] = (200, 'text/html', [60, 104, 62]);
    routes['/uploads/products/empty.jpg'] = (200, 'image/jpeg', <int>[]);
    routes['/uploads/products/big.jpg'] = (200, 'image/jpeg', List.filled(2000, 1));
    final s = ImageStore(Directory('${tmp.path}/product_images'), maxBytes: 1000);
    final paths = ['/uploads/products/missing.jpg', '/uploads/products/html.jpg', '/uploads/products/empty.jpg', '/uploads/products/big.jpg', '/uploads/products/a.jpg'];
    await s.sync(paths, url);
    expect(s.count, 1, reason: 'الصالحة فقط');
    expect(s.fileFor('/uploads/products/a.jpg'), isNotNull);
    for (final bad in paths.take(4)) {
      expect(s.fileFor(bad), isNull, reason: bad);
    }
  });

  test('ملف مؤقت متروك من تشغيل انقطع يُنظَّف ولا يُعدّ صورة', () async {
    final dir = Directory('${tmp.path}/product_images')..createSync(recursive: true);
    File('${dir.path}/${ImageStore.nameOf('/uploads/products/a.jpg')}.tmp').writeAsBytesSync([1, 2]);
    final s = store();
    await s.load();
    expect(s.count, 0);
    await s.sync(['/uploads/products/a.jpg'], url);
    expect(dir.listSync().map((e) => e.path).where((n) => n.endsWith('.tmp')), isEmpty);
    expect(s.fileFor('/uploads/products/a.jpg')!.readAsBytesSync(), png);
  });

  test('مجلد غير قابل للإنشاء لا يكسر المزامنة', () async {
    final blocker = File('${tmp.path}/blocker')..writeAsStringSync('x');
    final s = ImageStore(Directory('${blocker.path}/images')); // أب ملف لا مجلد
    expect(await s.sync(['/uploads/products/a.jpg'], url), isFalse);
  });

  test('مسح بيانات الفرع عند إعادة الربط يمسح صوره أيضًا', () async {
    final db = await LocalDb.open(path: '${tmp.path}/pos.db');
    final s = ImageStore(Directory('${db.dataDir}/${ImageStore.folder}'));
    await s.sync(['/uploads/products/a.jpg'], url);
    expect(s.count, 1);
    await db.wipeBranchData();
    expect(Directory('${db.dataDir}/${ImageStore.folder}').existsSync(), isFalse);
    await db.db.close();
  });

  test('اسم الملف ثابت لنفس الرابط ومختلف بين الروابط', () {
    expect(ImageStore.nameOf('/a.jpg'), ImageStore.nameOf('/a.jpg'));
    expect(ImageStore.nameOf('/a.jpg'), isNot(ImageStore.nameOf('/b.jpg')));
  });
}
