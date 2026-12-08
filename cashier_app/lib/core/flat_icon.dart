import 'package:flutter/material.dart';

import 'app_theme.dart';
import 'svg_icon.dart';

/// مربع زجاجي 52×52 بزوايا 15 (مقاسات التصميم المعتمد) يحمل أيقونة خطية 26 بسمك 1.8،
/// أو نصًا قصيرًا ([label] مثل EN). [dot] نقطة حالة 11 بكسل، [badge] عدّاد ذهبي.
class FlatIconButton extends StatelessWidget {
  const FlatIconButton({super.key, this.svg, this.label, required this.tooltip, required this.onPressed, this.dot, this.badge = 0, this.color, this.strokeWidth = 1.8, this.bare = false})
      : assert(svg != null || label != null);

  final SvgIconData? svg;
  final String? label;
  final String tooltip;
  final VoidCallback? onPressed;
  final Color? dot;
  final int badge;
  final Color? color;
  final double strokeWidth;

  /// بلا إطار ولا خلفية (زر الرجوع)
  final bool bare;

  @override
  Widget build(BuildContext context) {
    final d = PosDesign.of(context);
    final fg = color ?? d.stroke;
    final radius = BorderRadius.circular(15);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 6),
      child: Tooltip(
        message: tooltip,
        child: Semantics(
          button: true,
          label: tooltip,
          child: Material(
            color: bare ? Colors.transparent : d.btn,
            shape: RoundedRectangleBorder(borderRadius: radius, side: bare ? BorderSide.none : BorderSide(color: d.btnBorder)),
            child: InkWell(
              customBorder: RoundedRectangleBorder(borderRadius: radius),
              onTap: onPressed,
              child: SizedBox(
                width: 52,
                height: 52,
                child: Stack(clipBehavior: Clip.none, alignment: Alignment.center, children: [
                  if (svg != null)
                    SvgIcon(svg!, size: bare ? 28 : 26, color: fg, strokeWidth: strokeWidth)
                  else
                    Text(label!, style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: color ?? d.text)),
                  if (dot != null)
                    PositionedDirectional(
                      top: 7,
                      end: 7,
                      child: Container(
                        width: 11,
                        height: 11,
                        decoration: BoxDecoration(color: dot, shape: BoxShape.circle, boxShadow: [BoxShadow(color: d.dotRing, spreadRadius: 2)]),
                      ),
                    ),
                  if (badge > 0)
                    PositionedDirectional(
                      top: -6,
                      start: -6,
                      child: Container(
                        constraints: const BoxConstraints(minWidth: 22),
                        height: 22,
                        padding: const EdgeInsets.symmetric(horizontal: 5),
                        alignment: Alignment.center,
                        decoration: BoxDecoration(color: const Color(0xFFF5C518), borderRadius: BorderRadius.circular(11)),
                        child: Text('$badge', style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: Color(0xFF231600))),
                      ),
                    ),
                ]),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// فاصل رأسي بين مجموعات أزرار الشريط (1×32)
class BarDivider extends StatelessWidget {
  const BarDivider({super.key});
  @override
  Widget build(BuildContext context) => Container(width: 1, height: 32, margin: const EdgeInsets.symmetric(horizontal: 10), color: PosDesign.of(context).btnBorder);
}
