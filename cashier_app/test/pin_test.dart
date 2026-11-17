// م2: مفتاح رمز الكاشير (PBKDF2-SHA256) مطابق للخادم، والتعرّف على الموظف بالمفتاح أو بالصيغة القديمة.
import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/core/pin.dart';
import 'package:pos_cashier/models/menu.dart';

String _hex(String b64) => base64Decode(b64).map((b) => b.toRadixString(16).padLeft(2, '0')).join();

void main() {
  test('متجهات RFC 7914 لـ PBKDF2-HMAC-SHA256', () {
    expect(_hex(pinKeyOf('password', 'salt', 1)), '120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b');
    expect(_hex(pinKeyOf('password', 'salt', 4096)), 'c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a');
  });

  test('زمن حساب المفتاح بعدد تكرارات الخادم مقبول عند إدخال الرمز', () {
    final sw = Stopwatch()..start();
    pinKeyOf('482613', 'b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6', 20000);
    sw.stop();
    // ignore: avoid_print
    print('PBKDF2 20000: ${sw.elapsedMilliseconds}ms');
    expect(sw.elapsedMilliseconds, lessThan(1500));
  });

  test('التعرّف على الموظف: بالمفتاح، أو بالصيغة القديمة لمن لم يُعَد تعيين رمزه', () async {
    const salt = 'abc123';
    final menu = Menu.fromJson(jsonDecode(jsonEncode({
      'store': {},
      'categories': [],
      'products': [],
      'modifierGroups': [],
      'tables': [],
      'tenders': [],
      'pin': {'salt': salt, 'iterations': 1000},
      'users': [
        {'id': 'u1', 'name': 'علي', 'pinKey': pinKeyOf('4826', salt, 1000), 'pinHash': null, 'role': {'permissions': []}},
        {'id': 'u2', 'name': 'سالم', 'pinKey': null, 'pinHash': sha256.convert(utf8.encode('7391')).toString(), 'role': {'permissions': []}},
      ],
    })) as Map<String, dynamic>);
    expect((await staffByPin(menu, '4826'))?.id, 'u1');
    expect((await staffByPin(menu, '7391'))?.id, 'u2');
    expect(await staffByPin(menu, '4827'), isNull);
    // الصيغة القديمة لا تطابق موظفًا له مفتاح جديد
    expect(await staffByPin(menu, ''), isNull);
  });
}
