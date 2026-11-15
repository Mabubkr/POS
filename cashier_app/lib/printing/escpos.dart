import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import '../core/i18n.dart';

/// طباعة على طابعة حرارية عبر الشبكة (المنفذ 9100) بأوامر ESC/POS.
/// الفاتورة تُطبع كصورة، لأن أغلب الطابعات الحرارية لا تدعم تشكيل الحروف العربية.
class EscPosPrinter {
  EscPosPrinter(this.host, {this.port = 9100});
  final String host;
  final int port;

  /// يلتقط [boundary] كصورة بعرض [widthDots] نقطة ويطبعها.
  /// 576 نقطة = ورق 80 مم، و384 = ورق 58 مم.
  Future<void> printBoundary(
    RenderRepaintBoundary boundary, {
    int widthDots = 576,
    bool openDrawer = false,
    bool cut = true,
  }) async {
    final logicalWidth = boundary.size.width;
    final image = await boundary.toImage(pixelRatio: widthDots / logicalWidth);
    final data = await image.toByteData(format: ui.ImageByteFormat.rawRgba);
    if (data == null) throw Exception(tr('تعذّر تحويل الفاتورة إلى صورة'));

    final bytes = BytesBuilder();
    bytes.add([0x1B, 0x40]); // ESC @  تهيئة
    bytes.add(_raster(data, image.width, image.height));
    bytes.add([0x1B, 0x64, 0x04]); // ESC d 4  تقديم 4 أسطر
    if (cut) bytes.add([0x1D, 0x56, 0x42, 0x00]); // GS V B 0  قص الورق
    if (openDrawer) bytes.add([0x1B, 0x70, 0x00, 0x19, 0xFA]); // ESC p  فتح الدرج
    await _send(bytes.toBytes());
  }

  /// صفحة اختبار نصية (إنجليزية) للتأكد من الاتصال بالطابعة
  Future<void> printTest() => _send(Uint8List.fromList([
        0x1B, 0x40,
        ...'POS printer test - OK\n$host:$port\n'.codeUnits,
        0x1B, 0x64, 0x04,
        0x1D, 0x56, 0x42, 0x00,
      ]));

  Future<void> openDrawer() => _send(Uint8List.fromList([0x1B, 0x40, 0x1B, 0x70, 0x00, 0x19, 0xFA]));

  Future<void> _send(Uint8List data) async {
    final socket = await Socket.connect(host, port, timeout: const Duration(seconds: 4));
    try {
      socket.add(data);
      await socket.flush();
    } finally {
      await socket.close();
    }
  }

  /// تحويل الصورة إلى أبيض وأسود بصيغة GS v 0، على دفعات من 128 سطرًا
  /// حتى لا تمتلئ ذاكرة الطابعة.
  static Uint8List _raster(ByteData rgba, int width, int height) {
    final widthBytes = (width + 7) ~/ 8;
    final out = BytesBuilder();
    const band = 128;
    for (var y0 = 0; y0 < height; y0 += band) {
      final rows = (height - y0) < band ? (height - y0) : band;
      out.add([0x1D, 0x76, 0x30, 0x00, widthBytes & 0xFF, widthBytes >> 8, rows & 0xFF, rows >> 8]);
      final line = Uint8List(widthBytes * rows);
      for (var y = 0; y < rows; y++) {
        for (var x = 0; x < width; x++) {
          final i = ((y0 + y) * width + x) * 4;
          final r = rgba.getUint8(i), g = rgba.getUint8(i + 1), b = rgba.getUint8(i + 2), a = rgba.getUint8(i + 3);
          // الشفاف = أبيض؛ الداكن (أقل من 160) = نقطة سوداء
          final lum = a < 128 ? 255 : (r * 299 + g * 587 + b * 114) ~/ 1000;
          if (lum < 160) line[y * widthBytes + (x >> 3)] |= 0x80 >> (x & 7);
        }
      }
      out.add(line);
    }
    return out.toBytes();
  }
}
