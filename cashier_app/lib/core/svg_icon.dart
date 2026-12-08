import 'package:flutter/material.dart';

/// أيقونة خطية من مسارات SVG (مساحة 24×24) مرسومة مباشرة، لتطابق أيقونات التصميم بالضبط
/// (سمك الخط 1.8 وأطراف مستديرة) بدل أيقونات Material الأثقل.
@immutable
class SvgIconData {
  const SvgIconData(this.paths, {this.dots = const []});
  final List<String> paths;

  /// دوائر مملوءة صغيرة: (cx, cy, r)
  final List<(double, double, double)> dots;
}

String _rect(double x, double y, double w, double h, double r) =>
    'M${x + r} ${y}H${x + w - r}A$r $r 0 0 1 ${x + w} ${y + r}V${y + h - r}A$r $r 0 0 1 ${x + w - r} ${y + h}H${x + r}A$r $r 0 0 1 $x ${y + h - r}V${y + r}A$r $r 0 0 1 ${x + r} ${y}Z';
String _circle(double cx, double cy, double r) => 'M${cx - r} ${cy}A$r $r 0 1 0 ${cx + r} ${cy}A$r $r 0 1 0 ${cx - r} ${cy}Z';

/// أيقونات شاشة البيع (نفس مسارات التصميم المعتمد)
class PosSvg {
  PosSvg._();
  static final wifi = SvgIconData(const ['M2 9a15 15 0 0 1 20 0M5.5 12.5a10 10 0 0 1 13 0M9 16a5 5 0 0 1 6 0'], dots: const [(12, 19.5, 1)]);
  static final orders = SvgIconData(const ['M6 3h12v18l-3-2-3 2-3-2-3 2z', 'M9 8h6M9 12h6']);
  static final truck = SvgIconData(['M2 7h11v9H2zM13 10h5l3 3v3h-8z', _circle(6, 18, 1.6), _circle(17, 18, 1.6)]);
  static final cashMove = SvgIconData([_rect(2, 6, 20, 12, 2), 'M7 12h10M14 9l3 3-3 3M10 15l-3-3']);
  static final basket = SvgIconData(const ['M3 9h18l-2 11H5z', 'M8 9l4-6 4 6M9 13v4M15 13v4']);
  static final terminal = SvgIconData([_rect(6, 2.5, 12, 19, 2.5), 'M9 6.5h6v4H9zM9 14h.01M12 14h.01M15 14h.01M9 17h.01M12 17h.01M15 17h.01']);
  static final printer = SvgIconData(['M7 9V3h10v6', _rect(3, 9, 18, 8, 2), 'M7 14h10v7H7z']);
  static final shield = SvgIconData(const ['M12 2.5 4 5.5v6c0 5 3.4 8.6 8 10 4.6-1.4 8-5 8-10v-6z', 'm8.5 12 2.5 2.5 4.5-5']);
  static final shieldWarn = SvgIconData(const ['M12 2.5 4 5.5v6c0 5 3.4 8.6 8 10 4.6-1.4 8-5 8-10v-6z', 'M12 8v4.5M12 15.8h.01']);
  static final sun = SvgIconData([_circle(12, 12, 4), 'M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4']);
  static final moon = SvgIconData(const ['M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z']);
  static final lock = SvgIconData([_rect(5, 11, 14, 9, 2), 'M8 11V8a4 4 0 0 1 8 0v3']);
  static final back = SvgIconData(const ['M5 12h14M13 6l6 6-6 6']);
  static final grid = SvgIconData([_rect(3.5, 3.5, 7, 7, 1.5), _rect(13.5, 3.5, 7, 7, 1.5), _rect(3.5, 13.5, 7, 7, 1.5), _rect(13.5, 13.5, 7, 7, 1.5)]);
  static final cash = SvgIconData([_rect(2, 6, 20, 12, 2), _circle(12, 12, 2.5), 'M6 9.5v5M18 9.5v5']);
  static final mada = SvgIconData([_rect(2.5, 5, 19, 14, 2.5), 'M2.5 9.5h19', 'M15 14.5a2 2 0 0 1 0 2M17.5 13a4.5 4.5 0 0 1 0 5']);
  static final visa = SvgIconData([_rect(2.5, 5, 19, 14, 2.5), 'M2.5 9.5h19M6 15h4']);
  static final split = SvgIconData(const ['M12 21v-7M12 14 6 8M12 14l6-6M6 8V4M6 8h4M18 8V4M18 8h-4']);
  static final percent = SvgIconData(['M19 5 5 19', _circle(7, 7, 2.2), _circle(17, 17, 2.2)]);
  static final car = SvgIconData([_rect(3, 10, 18, 7, 2), 'M5 10l1.6-4.5A2 2 0 0 1 8.5 4h7a2 2 0 0 1 1.9 1.5L19 10', _circle(7.5, 17, 1.2), _circle(16.5, 17, 1.2)]);
}

class SvgIcon extends StatelessWidget {
  const SvgIcon(this.data, {super.key, this.size = 26, this.color, this.strokeWidth = 1.8});
  final SvgIconData data;
  final double size;
  final Color? color;
  final double strokeWidth;

  @override
  Widget build(BuildContext context) => CustomPaint(
        size: Size.square(size),
        painter: _SvgPainter(data, color ?? IconTheme.of(context).color ?? Colors.black, strokeWidth),
      );
}

class _SvgPainter extends CustomPainter {
  _SvgPainter(this.data, this.color, this.strokeWidth);
  final SvgIconData data;
  final Color color;
  final double strokeWidth;

  static final _tok = RegExp(r'[MmLlHhVvCcAaZz]|-?\d*\.?\d+(?:e-?\d+)?');
  static final _cache = <String, Path>{};

  static Path _parse(String d) => _cache.putIfAbsent(d, () {
        final toks = _tok.allMatches(d).map((m) => m.group(0)!).toList();
        final p = Path();
        var i = 0;
        double n() => double.parse(toks[i++]);
        bool num() => i < toks.length && !RegExp(r'^[A-Za-z]$').hasMatch(toks[i]);
        var x = 0.0, y = 0.0, sx = 0.0, sy = 0.0;
        var cmd = 'M';
        while (i < toks.length) {
          if (!num()) cmd = toks[i++];
          final rel = cmd == cmd.toLowerCase();
          switch (cmd.toUpperCase()) {
            case 'M':
              var nx = n(), ny = n();
              if (rel) { nx += x; ny += y; }
              p.moveTo(nx, ny);
              x = sx = nx; y = sy = ny;
              cmd = rel ? 'l' : 'L'; // الأزواج التالية خطوط
            case 'L':
              var nx = n(), ny = n();
              if (rel) { nx += x; ny += y; }
              p.lineTo(nx, ny);
              x = nx; y = ny;
            case 'H':
              var nx = n();
              if (rel) nx += x;
              p.lineTo(nx, y);
              x = nx;
            case 'V':
              var ny = n();
              if (rel) ny += y;
              p.lineTo(x, ny);
              y = ny;
            case 'C':
              var a = n(), b = n(), c = n(), e = n(), f = n(), g = n();
              if (rel) { a += x; b += y; c += x; e += y; f += x; g += y; }
              p.cubicTo(a, b, c, e, f, g);
              x = f; y = g;
            case 'A':
              final rx = n(), ry = n(), rot = n();
              final large = n() != 0, sweep = n() != 0;
              var nx = n(), ny = n();
              if (rel) { nx += x; ny += y; }
              p.arcToPoint(Offset(nx, ny), radius: Radius.elliptical(rx, ry), rotation: rot, largeArc: large, clockwise: sweep);
              x = nx; y = ny;
            case 'Z':
              p.close();
              x = sx; y = sy;
          }
        }
        return p;
      });

  @override
  void paint(Canvas canvas, Size size) {
    canvas.save();
    canvas.scale(size.width / 24, size.height / 24);
    final stroke = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = strokeWidth
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    for (final d in data.paths) {
      canvas.drawPath(_parse(d), stroke);
    }
    final fill = Paint()..color = color;
    for (final (cx, cy, r) in data.dots) {
      canvas.drawCircle(Offset(cx, cy), r, fill);
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(_SvgPainter o) => o.data != data || o.color != color || o.strokeWidth != strokeWidth;
}
