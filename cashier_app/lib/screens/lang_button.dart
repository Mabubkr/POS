import 'package:flutter/material.dart';

import '../core/i18n.dart';
import '../data/local_db.dart';

/// زر تبديل لغة الواجهة (العربية / English). يُحفظ الاختيار على الجهاز.
class LangButton extends StatelessWidget {
  const LangButton({super.key, required this.db});
  final LocalDb db;

  @override
  Widget build(BuildContext context) {
    return OutlinedButton.icon(
      icon: const Icon(Icons.language, size: 18),
      label: Text(isEn ? 'العربية' : 'English'),
      onPressed: () async {
        final next = isEn ? 'ar' : 'en';
        await db.set('ui_lang', next);
        appLang.value = next;
      },
    );
  }
}
