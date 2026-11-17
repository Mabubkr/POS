// رمز الكاشير (م2): الجهاز يتعرّف على الموظف من رمزه وحده وبدون إنترنت.
// المفتاح = PBKDF2-SHA256(الرمز، ملح الفرع، عدد التكرارات من الخادم) — يُحسب مرة لكل إدخال
// في عزلة منفصلة (لا يتجمّد العرض) ويُقارن بمفاتيح موظفي الفرع. الرموز القديمة (SHA-256) تبقى مقبولة
// حتى يُعاد تعيينها من لوحة التحكم. نفس backend/src/auth/pin.ts.
import 'dart:convert';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';

import '../models/menu.dart';

/// PBKDF2-HMAC-SHA256 بطول 32 بايت (كتلة واحدة) بترميز Base64
String pinKeyOf(String pin, String salt, int iterations) {
  final mac = Hmac(sha256, utf8.encode(pin));
  var u = mac.convert([...utf8.encode(salt), 0, 0, 0, 1]).bytes;
  final t = Uint8List.fromList(u);
  for (var i = 1; i < iterations; i++) {
    u = mac.convert(u).bytes;
    for (var j = 0; j < t.length; j++) {
      t[j] ^= u[j];
    }
  }
  return base64Encode(t);
}

String _derive(List<Object> a) => pinKeyOf(a[0] as String, a[1] as String, a[2] as int);

/// الموظف صاحب الرمز في هذا الفرع (null إن لم يطابق أحدًا)
Future<StaffUser?> staffByPin(Menu? menu, String pin) async {
  final users = menu?.users ?? const <StaffUser>[];
  if (users.isEmpty || pin.isEmpty) return null;
  final legacy = sha256.convert(utf8.encode(pin)).toString();
  final cfg = menu!.pin;
  String? key;
  if (cfg != null && users.any((u) => u.pinKey != null)) {
    key = await compute(_derive, <Object>[pin, cfg.salt, cfg.iterations]);
  }
  for (final u in users) {
    if (u.pinKey != null ? u.pinKey == key : u.pinHash == legacy) return u;
  }
  return null;
}
