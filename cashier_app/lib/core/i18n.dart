import 'package:flutter/foundation.dart';

import 'i18n_en.dart';

/// لغة واجهة الكاشير: 'ar' (افتراضي) أو 'en'. تُحفظ على الجهاز (kv: ui_lang).
/// النصوص مكتوبة بالعربية في الكود، و tr() تُرجعها بالإنجليزية من القاموس عند اختيارها.
/// الإيصال لا يتأثر: يُطبع بالعربية مع الإنجليزية دائمًا (اشتراط الفاتورة بالعربية).
final appLang = ValueNotifier<String>('ar');

bool get isEn => appLang.value == 'en';

/// ترجمة نص واجهة. {0} {1}… تُعوَّض بالقيم بالترتيب.
String tr(String ar, [List<Object?> args = const []]) {
  var s = isEn ? (enStrings[ar] ?? ar) : ar;
  for (var i = 0; i < args.length; i++) {
    s = s.replaceAll('{$i}', '${args[i] ?? ''}');
  }
  return s;
}

/// اسم من بيانات المنيو: الإنجليزي إن وُجد واللغة إنجليزية، وإلا العربي
String nm(String ar, String? en) => isEn && en != null && en.trim().isNotEmpty ? en : ar;
