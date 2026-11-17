// ترميز ASN.1 DER مصغّر (نقل لـ backend/src/zatca/der.ts): للتوقيع وطلب الشهادة (CSR).
import 'dart:convert';
import 'dart:typed_data';

Uint8List _len(int n) {
  if (n < 0x80) return Uint8List.fromList([n]);
  final bytes = <int>[];
  while (n > 0) {
    bytes.insert(0, n & 0xff);
    n >>= 8;
  }
  return Uint8List.fromList([0x80 | bytes.length, ...bytes]);
}

Uint8List derTlv(int tag, List<int> value) => Uint8List.fromList([tag, ..._len(value.length), ...value]);
Uint8List derSeq(List<List<int>> items) => derTlv(0x30, [for (final i in items) ...i]);
Uint8List derSet(List<List<int>> items) => derTlv(0x31, [for (final i in items) ...i]);
Uint8List derSmallInt(int n) => derTlv(0x02, [n]);
Uint8List derUtf8(String s) => derTlv(0x0c, utf8.encode(s));
Uint8List derPrintable(String s) => derTlv(0x13, ascii.encode(s));
Uint8List derOctet(List<int> b) => derTlv(0x04, b);
Uint8List derBitString(List<int> b) => derTlv(0x03, [0, ...b]);
Uint8List derCtx(int n, List<int> value) => derTlv(0xa0 | n, value);

/// عدد صحيح موجب كبير (r و s في توقيع ECDSA)
Uint8List derBigInt(BigInt v) {
  var bytes = <int>[];
  var x = v;
  while (x > BigInt.zero) {
    bytes.insert(0, (x & BigInt.from(0xff)).toInt());
    x = x >> 8;
  }
  if (bytes.isEmpty) bytes = [0];
  if (bytes.first & 0x80 != 0) bytes.insert(0, 0);
  return derTlv(0x02, bytes);
}

Uint8List derOid(String dotted) {
  final parts = dotted.split('.').map(int.parse).toList();
  final out = <int>[40 * parts[0] + parts[1]];
  for (final p in parts.skip(2)) {
    final stack = <int>[p & 0x7f];
    var v = p >> 7;
    while (v > 0) {
      stack.insert(0, (v & 0x7f) | 0x80);
      v >>= 7;
    }
    out.addAll(stack);
  }
  return derTlv(0x06, out);
}

/// اسم مميّز (Name): قائمة [OID, قيمة مرمّزة] بالترتيب
Uint8List derName(List<(String, Uint8List)> attrs) =>
    derSeq([for (final (o, v) in attrs) derSet([derSeq([derOid(o), v])])]);
