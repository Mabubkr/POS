import 'package:flutter/material.dart';

import 'app_theme.dart';

/// زر أيقونة خطية في مربع زجاجي (شريط شاشة البيع). يأخذ ألوانه من ثيم الكاشير فيصلح للفاتح والداكن.
/// [dot] نقطة حالة صغيرة (أخضر = جاهز، برتقالي = يحتاج إعداد).
class FlatIconButton extends StatelessWidget {
  const FlatIconButton({super.key, required this.icon, required this.tooltip, required this.onPressed, this.dot, this.color});

  final IconData icon;
  final String tooltip;
  final VoidCallback? onPressed;
  final Color? dot;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    final pc = PosColors.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 3),
      child: Tooltip(
        message: tooltip,
        child: Semantics(
          button: true,
          label: tooltip,
          child: Material(
            color: pc.pillOffBg,
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(13), side: BorderSide(color: pc.pillBorder)),
            child: InkWell(
              customBorder: RoundedRectangleBorder(borderRadius: BorderRadius.circular(13)),
              onTap: onPressed,
              child: SizedBox(
                width: 46,
                height: 46,
                child: Stack(alignment: Alignment.center, children: [
                  Icon(icon, size: 26, color: color ?? pc.tileText),
                  if (dot != null)
                    Positioned(
                      top: 6,
                      right: 6,
                      child: Container(
                        width: 10,
                        height: 10,
                        decoration: BoxDecoration(color: dot, shape: BoxShape.circle, border: Border.all(color: Theme.of(context).colorScheme.surface, width: 1.5)),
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
