import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:path/path.dart' as p;

/// صور المنتجات على الجهاز: تُحمَّل مع مزامنة المنيو وتُحفظ ملفات بجانب قاعدة الكاشير،
/// فتظهر في شاشة البيع بدون إنترنت. اسم الملف من تجزئة رابط الصورة: صورة جديدة = رابط جديد (يضيف الخادم
/// رمزًا عشوائيًا لكل رفع)، فلا تبقى صورة قديمة بعد استبدالها، والملف لا يتغير محتواه أبدًا.
///
/// القواعد:
/// - الكتابة عبر ملف مؤقت ثم إعادة تسمية: انقطاع أو إغلاق أثناء التحميل لا يترك صورة ناقصة.
/// - انقطاع الشبكة يوقف الجولة كلها بصمت (تُعاد في المزامنة القادمة)، وأي خطأ لا يُفشل البيع أبدًا.
/// - ما ليس في المنيو الحالي يُحذف، فلا يكبر المجلد مع تغيّر الأصناف.
class ImageStore {
  /// اسم المجلد بجانب قاعدة الكاشير
  static const folder = 'product_images';

  ImageStore(this.dir, {http.Client? client, this.maxBytes = 5 * 1024 * 1024, this.parallel = 4, this.timeout = const Duration(seconds: 10)})
      : _client = client ?? http.Client();

  final Directory dir;
  final http.Client _client;

  /// أكبر حجم لصورة واحدة: ما فوقه يُتجاهل (ملف خاطئ أو هجوم) ويبقى الحرف الأول بدل الصورة
  final int maxBytes;
  final int parallel;
  final Duration timeout;

  final Set<String> _have = {};
  bool _loaded = false;

  /// اسم الملف لرابط صورة (مسار نسبي مثل /uploads/products/x.jpg)
  static String nameOf(String path) => '${sha1.convert(utf8.encode(path))}.img';

  /// يقرأ ما هو محفوظ من قبل (يُنادى مرة عند التشغيل). لا يرمي أبدًا.
  Future<void> load() async {
    try {
      if (!await dir.exists()) return;
      _have
        ..clear()
        ..addAll(await dir.list().where((e) => e is File && e.path.endsWith('.img')).map((e) => p.basename(e.path)).toList());
    } catch (e) {
      debugPrint('image store load failed: $e');
    } finally {
      _loaded = true;
    }
  }

  bool get loaded => _loaded;
  int get count => _have.length;

  /// ملف الصورة إن كان محفوظًا على الجهاز، وإلا null (وقتها تُعرض من الشبكة أو الحرف الأول)
  File? fileFor(String path) {
    final n = nameOf(path);
    return _have.contains(n) ? File(p.join(dir.path, n)) : null;
  }

  /// يوافق المجلد على [paths] (روابط صور المنيو الحالي): يحذف ما لم يعد مستخدمًا، ويحمّل الناقص.
  /// [resolve] يحوّل المسار النسبي لرابط كامل. يعيد true إن تغيّر شيء (لتحديث الشاشة).
  Future<bool> sync(Iterable<String> paths, String Function(String) resolve) async {
    var changed = false;
    try {
      if (!_loaded) await load();
      await dir.create(recursive: true);
      final wanted = {for (final x in paths.toSet()) nameOf(x): x};

      // حذف ما خرج من المنيو (وأي ملف مؤقت متروك من تشغيل سابق)
      for (final e in await dir.list().toList()) {
        if (e is! File) continue;
        final n = p.basename(e.path);
        if (!wanted.containsKey(n)) {
          try {
            await e.delete();
            _have.remove(n);
            changed = true;
          } catch (_) {}
        }
      }

      final missing = wanted.entries.where((e) => !_have.contains(e.key)).toList();
      var offline = false;
      Future<void> worker() async {
        while (!offline && missing.isNotEmpty) {
          final e = missing.removeLast();
          try {
            if (await _download(e.key, resolve(e.value))) changed = true;
          } on SocketException {
            offline = true;
          } on TimeoutException {
            offline = true;
          } on http.ClientException {
            offline = true;
          } catch (err) {
            debugPrint('image download failed (${e.value}): $err');
          }
        }
      }

      await Future.wait(List.generate(parallel, (_) => worker()));
    } catch (e) {
      debugPrint('image sync failed: $e');
    }
    return changed;
  }

  /// يحمّل صورة واحدة. false إن رُفضت (غير 200 أو ليست صورة أو أكبر من الحد). ينقل أخطاء الشبكة لمن يناديه.
  Future<bool> _download(String name, String url) async {
    final r = await _client.get(Uri.parse(url)).timeout(timeout);
    if (r.statusCode != 200) return false;
    final type = r.headers['content-type'];
    if (type != null && !type.toLowerCase().startsWith('image/')) return false;
    if (r.bodyBytes.isEmpty || r.bodyBytes.length > maxBytes) return false;
    final tmp = File(p.join(dir.path, '$name.tmp'));
    await tmp.writeAsBytes(r.bodyBytes, flush: true);
    await tmp.rename(p.join(dir.path, name));
    _have.add(name);
    return true;
  }

  /// يمسح كل الصور (فك ارتباط الجهاز وتغيير الفرع)
  Future<void> clear() async {
    _have.clear();
    try {
      if (await dir.exists()) await dir.delete(recursive: true);
    } catch (_) {}
  }
}
