import 'package:flutter/material.dart';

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
      return IconButton(
        tooltip: isEn ? 'العربية' : 'English',
        constraints: const BoxConstraints.tightFor(width: 44, height: 44),
        padding: EdgeInsets.zero,
        icon: Text(isEn ? 'ع' : 'EN', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
        onPressed: toggle,
      );
    }
    return OutlinedButton.icon(
      icon: const Icon(Icons.language, size: 18),
      label: Text(isEn ? 'العربية' : 'English'),
      onPressed: toggle,
    );
  }
}
