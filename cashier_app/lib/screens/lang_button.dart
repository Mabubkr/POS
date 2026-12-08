import 'package:flutter/material.dart';

import '../core/app_theme.dart';
import '../core/i18n.dart';
import '../data/local_db.dart';

/// زر تبديل لغة الواجهة (العربية / English). يُحفظ الاختيار على الجهاز.
class LangButton extends StatelessWidget {
  const LangButton({super.key, required this.db, this.compact = false});
  final LocalDb db;

  /// نسخة مختصرة لشريط الأدوات: «EN» أو «ع» في مربع أيقونة
  final bool compact;

  @override
  Widget build(BuildContext context) {
    Future<void> toggle() async {
      final next = isEn ? 'ar' : 'en';
      await db.set('ui_lang', next);
      appLang.value = next;
    }
    if (compact) {
      final pc = PosColors.of(context);
      return Tooltip(
        message: isEn ? 'العربية' : 'English',
        child: Material(
          color: pc.pillOffBg,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(13), side: BorderSide(color: pc.pillBorder)),
          child: InkWell(
            customBorder: RoundedRectangleBorder(borderRadius: BorderRadius.circular(13)),
            onTap: toggle,
            child: SizedBox(
              width: 46,
              height: 46,
              child: Center(child: Text(isEn ? 'ع' : 'EN', style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800, color: pc.tileText))),
            ),
          ),
        ),
      );
    }
    return OutlinedButton.icon(
      icon: const Icon(Icons.language, size: 18),
      label: Text(isEn ? 'العربية' : 'English'),
      onPressed: toggle,
    );
  }
}
