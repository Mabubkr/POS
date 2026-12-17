/// قارئ الباركود (USB أو Bluetooth) يتصرّف كلوحة مفاتيح: يكتب الأرقام بسرعة ثم Enter.
/// نجمع الأرقام ونقبلها باركودًا فقط إن وصلت بسرعة القارئ، حتى لا يُعدّ ضغط الكاشير على الأرقام مسحًا.
library;

class ScanBuffer {
  /// أطول فاصل بين حرفين من القارئ (القارئ يكتب الحرف كل بضع ملّي ثوانٍ، والإنسان أبطأ بكثير)
  final Duration maxGap;
  /// أقصر باركود مقبول (EAN-8)
  final int minLength;

  ScanBuffer({this.maxGap = const Duration(milliseconds: 80), this.minLength = 8});

  final _buf = StringBuffer();
  DateTime? _last;

  /// حرف من القارئ؛ أي فاصل طويل يبدأ من جديد (ما سبقه كتابة يدوية)
  void add(String ch, DateTime at) {
    if (_last != null && at.difference(_last!) > maxGap) _buf.clear();
    _last = at;
    if (RegExp(r'^\d$').hasMatch(ch)) {
      _buf.write(ch);
    } else {
      _buf.clear(); // حرف غير رقمي: ليس باركودًا
    }
  }

  /// نهاية القراءة (Enter): الباركود إن جاء كله بسرعة القارئ، وإلا null
  String? enter(DateTime at) {
    final fast = _last != null && at.difference(_last!) <= maxGap;
    final code = _buf.toString();
    _buf.clear();
    _last = null;
    return fast && code.length >= minLength ? code : null;
  }

  void reset() {
    _buf.clear();
    _last = null;
  }
}
