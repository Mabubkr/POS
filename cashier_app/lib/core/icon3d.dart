import 'package:flutter/material.dart';

/// أيقونة ثلاثية الأبعاد من assets/icons3d على بلاطة فاتحة مستديرة،
/// فتظهر نظيفة فوق أي لون خلفية. [dot] نقطة حالة صغيرة (برتقالي = يحتاج إعداد، أخضر = جاهز).
class Icon3d extends StatelessWidget {
  const Icon3d(this.name, {super.key, this.size = 26, this.dot});

  final String name;
  final double size;
  final Color? dot;

  @override
  Widget build(BuildContext context) {
    final box = size + 12;
    return SizedBox(
      width: box,
      height: box,
      child: Stack(alignment: Alignment.center, children: [
        DecoratedBox(
          decoration: BoxDecoration(color: const Color(0xEBFFFFFF), borderRadius: BorderRadius.circular(12)),
          child: SizedBox(width: box, height: box),
        ),
        Image.asset('assets/icons3d/$name.webp',
            width: size, height: size, fit: BoxFit.contain, filterQuality: FilterQuality.medium, excludeFromSemantics: true),
        if (dot != null)
          Positioned(
            top: 0,
            right: 0,
            child: Container(
              width: 11,
              height: 11,
              decoration: BoxDecoration(color: dot, shape: BoxShape.circle, border: Border.all(color: Colors.white, width: 1.5)),
            ),
          ),
      ]),
    );
  }
}
