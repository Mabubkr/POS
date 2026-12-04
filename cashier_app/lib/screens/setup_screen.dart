import 'package:flutter/material.dart';

import '../data/api_client.dart';
import '../data/device_config_store.dart';
import '../data/local_db.dart';
import '../sync/sync_service.dart';
import 'lang_button.dart';
import 'pin_screen.dart';
import '../core/i18n.dart';

/// الإعداد الأول للجهاز: عنوان الخادم ومعرّف الجهاز ورمزه (من npm run seed أو لوحة التحكم)
class SetupScreen extends StatefulWidget {
  const SetupScreen({super.key, required this.db});
  final LocalDb db;

  @override
  State<SetupScreen> createState() => _SetupScreenState();
}

class _SetupScreenState extends State<SetupScreen> {
  /// عنوان الخادم الافتراضي يُحدَّد عند بناء نسخة التثبيت (--dart-define=SERVER_URL=...)
  final _url = TextEditingController(text: const String.fromEnvironment('SERVER_URL', defaultValue: 'http://localhost:3000/api/v1'));
  final _id = TextEditingController();
  final _token = TextEditingController();
  String? _error;
  bool _loading = false;

  Future<void> _connect() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    final cfg = DeviceConfig(_url.text.trim(), _id.text.trim(), _token.text.trim());
    final api = ApiClient(cfg);
    try {
      await api.getMenu(); // اختبار الاتصال والمصادقة
      await DeviceConfigStore(widget.db).save(cfg);
      if (!mounted) return;
      final sync = SyncService(widget.db, api)..start();
      runningSync = sync;
      Navigator.of(context).pushReplacement(
        MaterialPageRoute(builder: (_) => PinScreen(sync: sync)),
      );
    } catch (e) {
      setState(() => _error = tr('تعذّر الاتصال: {0}', [e]));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        automaticallyImplyLeading: false,
        actions: [Padding(padding: const EdgeInsets.symmetric(horizontal: 12), child: LangButton(db: widget.db))],
      ),
      body: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 420),
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Image.asset('assets/brand/zimam-icon.png', height: 88, fit: BoxFit.contain),
                const SizedBox(height: 10),
                Image.asset('assets/brand/zimam-word.png', height: 36, fit: BoxFit.contain),
                const SizedBox(height: 24),
                Text(tr('إعداد جهاز الكاشير'),
                    style: Theme.of(context).textTheme.headlineSmall),
                const SizedBox(height: 24),
                TextField(controller: _url, decoration: InputDecoration(labelText: tr('عنوان الخادم'))),
                TextField(controller: _id, decoration: const InputDecoration(labelText: 'DEVICE_ID')),
                TextField(controller: _token, decoration: const InputDecoration(labelText: 'DEVICE_TOKEN')),
                const SizedBox(height: 16),
                if (_error != null)
                  Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
                const SizedBox(height: 8),
                FilledButton(
                  onPressed: _loading ? null : _connect,
                  child: Text(_loading ? tr('جارٍ الاتصال…') : tr('ربط الجهاز')),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
