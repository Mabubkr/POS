part of '../sales_screen.dart';

// عرض شاشة البيع: لوحة المنيو، بطاقة المنتج، السلة، أزرار الدفع (تُستدعى من build).
// extension على حالة الشاشة: يرى حقولها الخاصة لأنه جزء (part) من نفس المكتبة؛ يحدّث الواجهة عبر _update.

extension _SalesView on _SalesScreenState {
  static String _norm(String s) => s
      .replaceAll(RegExp('[أإآ]'), 'ا')
      .replaceAll('ة', 'ه')
      .replaceAll('ى', 'ي')
      .toLowerCase()
      // «اللحم» تطابق «لحم»: نُسقط «ال» التعريف من أول كل كلمة
      .replaceAllMapped(RegExp(r'(^|\s)ال(?=\S{2,})'), (m) => m[1]!);

  /// رقم طويل في البحث غالبًا باركود: نوضّح أنه يُقرأ بـ Enter، أو أن المنيو لا يحمل التجزئة بعد
  String _emptySearchText(Menu menu, String q) {
    if (RegExp(r'^\d{8,14}$').hasMatch(q)) {
      return menu.retail == null ? tr('التجزئة غير مفعّلة في منيو هذا الجهاز — حدّث المنيو') : tr('اضغط Enter لقراءة الباركود');
    }
    return tr('لا يوجد صنف بهذا الاسم');
  }

  Widget _menuPanel(Menu menu) {
    final hasFav = _pinned.isNotEmpty || _top.isNotEmpty;
    // التبويب الافتراضي «الكل»؛ والمفضلة إن اختفت (لا مثبّتة ولا مبيعات) نرجع للكل
    var catId = _categoryId ?? _SalesScreenState._all;
    if (catId == _SalesScreenState._fav && !hasFav) catId = _SalesScreenState._all;
    final q = _norm(_search.text.trim());
    final List<Product> products;
    if (q.isNotEmpty) {
      final words = q.split(RegExp(r'\s+'));
      products = menu.gridProducts.where((p) => words.every(_norm(p.name).contains)).toList();
    } else if (catId == _SalesScreenState._fav) {
      // المثبتة أولًا بترتيب تثبيتها، ثم الأكثر بيعًا (المقاس المبيع يظهر بمنتجه الأب)
      final seen = <String>{};
      products = [
        for (final id in [..._pinned, ..._top])
          if (menu.shown(id) case final p? when seen.add(p.id)) p
      ];
    } else if (catId == _SalesScreenState._all) {
      products = menu.gridProducts.toList();
    } else {
      products = menu.gridProducts.where((p) => p.categoryId == catId).toList();
    }
    final d = PosDesign.of(context);
    // شريحة قسم 52 بكسل بزوايا 14: الفعّالة بتدرّج ذهبي ونص غامق، وغيرها زجاجية بحدّ واضح
    Widget chip({Widget? lead, required String label, required bool selected, required VoidCallback onTap}) {
      final radius = BorderRadius.circular(14);
      return Material(
        color: Colors.transparent,
        child: Ink(
          height: 52,
          decoration: BoxDecoration(
            borderRadius: radius,
            gradient: selected ? const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFFFFD44D), Color(0xFFF5B800)]) : null,
            color: selected ? null : d.chipBg,
            border: selected ? null : Border.all(color: d.chipBorder),
          ),
          child: InkWell(
            borderRadius: radius,
            onTap: onTap,
            child: Padding(
              padding: EdgeInsets.symmetric(horizontal: selected ? 16 : 14),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                if (lead != null) ...[lead, const SizedBox(width: 8)],
                Text(label, style: TextStyle(fontSize: 17, fontWeight: selected ? FontWeight.w700 : FontWeight.w600, color: selected ? const Color(0xFF231600) : d.text)),
              ]),
            ),
          ),
        ),
      );
    }
    final outline = OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide(color: d.chipBorder));
    return Column(children: [
      SizedBox(
        height: 52,
        child: ListView(
          scrollDirection: Axis.horizontal,
          children: [
            SizedBox(
              width: 150,
              child: TextField(
                controller: _search,
                onChanged: (_) => _update(() {}),
                // التجزئة: القارئ يكتب في البحث إن كان في التركيز، فيُعامل ما يُدخل بـ Enter كمسح
                onSubmitted: menu.retail == null
                    ? null
                    : (v) {
                        final t = v.trim();
                        if (!RegExp(r'^\d{8,14}$').hasMatch(t)) return;
                        _update(_search.clear);
                        unawaited(_onScan(t, menu));
                      },
                style: TextStyle(fontSize: 17, color: d.text),
                decoration: InputDecoration(
                  filled: true,
                  fillColor: d.chipBg,
                  hintText: tr('بحث عن صنف'),
                  hintStyle: TextStyle(fontSize: 17, color: d.hint),
                  contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
                  suffixIcon: _search.text.isEmpty
                      ? null
                      : IconButton(icon: Icon(Icons.close, size: 18, color: d.sub), onPressed: () => _update(_search.clear)),
                  border: outline,
                  enabledBorder: outline,
                  focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide(color: d.selBorder, width: 1.5)),
                ),
              ),
            ),
            const SizedBox(width: 8),
            Builder(builder: (_) {
              final on = q.isEmpty && catId == _SalesScreenState._all;
              return chip(
                lead: SvgIcon(PosSvg.grid, size: 20, strokeWidth: 2, color: on ? const Color(0xFF231600) : d.text),
                label: tr('الكل'),
                selected: on,
                onTap: () => _update(() {
                  _categoryId = _SalesScreenState._all;
                  _search.clear();
                }),
              );
            }),
            if (hasFav) ...[
              const SizedBox(width: 8),
              Builder(builder: (_) {
                final on = q.isEmpty && catId == _SalesScreenState._fav;
                return chip(
                  lead: Text('★', style: TextStyle(fontSize: 18, height: 1, color: on ? const Color(0xFF231600) : const Color(0xFFF5B800))),
                  label: tr('المفضلة'),
                  selected: on,
                  onTap: () => _update(() {
                    _categoryId = _SalesScreenState._fav;
                    _search.clear();
                  }),
                );
              }),
            ],
            for (final c in menu.categories) ...[
              const SizedBox(width: 8),
              chip(
                // لون القسم من الإعدادات يظهر كنقطة 10 بكسل بجانب اسمه
                lead: _hexColor(c.color) == null ? null : Container(width: 10, height: 10, decoration: BoxDecoration(color: _hexColor(c.color), shape: BoxShape.circle)),
                label: c.label,
                selected: q.isEmpty && c.id == catId,
                onTap: () => _update(() {
                  _categoryId = c.id;
                  _search.clear();
                }),
              ),
            ],
          ],
        ),
      ),
      const SizedBox(height: 16),
      if (products.isEmpty)
        Expanded(
          child: Center(
            child: Text(q.isNotEmpty ? _emptySearchText(menu, q) : tr('لا أصناف هنا'), style: TextStyle(color: d.muted)),
          ),
        )
      else
        Expanded(
          // 6 أعمدة في 1920 بمسافة 14 وارتفاع بطاقة ثابت كالتصميم
          child: GridView(
            padding: EdgeInsets.zero,
            gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(maxCrossAxisExtent: 215, mainAxisExtent: 236, mainAxisSpacing: 14, crossAxisSpacing: 14),
            children: [for (final p in products) _productCard(p, menu)],
          ),
        ),
    ]);
  }

  /// الصورة المحفوظة على الجهاز أولًا (تعمل بلا إنترنت)، وإلا من الشبكة، وإلا الحرف الأول
  Widget _productImage(String url, Widget Function() fallback) {
    final f = widget.sync.imageFile(url);
    if (f != null) {
      return Image.file(f, fit: BoxFit.cover, cacheWidth: 400, errorBuilder: (_, __, ___) => fallback());
    }
    return Image.network(
      widget.sync.api.fileUrl(url),
      fit: BoxFit.cover,
      // بدون إنترنت ولم تُحفظ بعد: تظهر الحرف الأول بدل الصورة، والبيع مستمر
      errorBuilder: (_, __, ___) => fallback(),
    );
  }

  Widget _productCard(Product p, Menu menu) {
    final d = PosDesign.of(context);
    Widget fallback() => Center(child: Text(p.label.characters.first, style: TextStyle(fontSize: 56, color: d.letter)));
    // بطاقة زجاجية (زوايا 18، حشوة 8): صورة 140 بإطار، ثم الاسم 19 والسعر 19 بالذهبي
    return DecoratedBox(
      decoration: BoxDecoration(gradient: d.card, borderRadius: BorderRadius.circular(18), border: Border.all(color: d.cardBorder), boxShadow: d.cardShadow),
      child: Material(
        color: Colors.transparent,
        borderRadius: BorderRadius.circular(18),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: () => _addProduct(p, menu),
          // ضغطة مطوّلة: تثبيت الصنف في المفضلة أو إزالته
          onLongPress: () => _togglePin(p),
          child: Padding(
            padding: const EdgeInsets.all(8),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              SizedBox(
                height: 140,
                child: DecoratedBox(
                  decoration: BoxDecoration(gradient: d.imageBg, borderRadius: BorderRadius.circular(12), border: Border.all(color: d.cardBorder)),
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(11),
                    child: Stack(fit: StackFit.expand, children: [
                      p.imageUrl == null
                          ? fallback()
                          : _productImage(p.imageUrl!, fallback),
                      if (_pinned.contains(p.id))
                        const PositionedDirectional(
                          top: 4,
                          end: 4,
                          child: Icon(Icons.star, color: Colors.amber, size: 22, shadows: [Shadow(blurRadius: 3)]),
                        ),
                    ]),
                  ),
                ),
              ),
              const SizedBox(height: 8),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4),
                child: Text(p.label, textAlign: TextAlign.center, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 19, fontWeight: FontWeight.w600, color: d.text)),
              ),
              const SizedBox(height: 8),
              Text(_cardPrice(p, menu), textAlign: TextAlign.center, style: TextStyle(fontSize: 19, fontWeight: FontWeight.w700, color: d.gold)),
            ]),
          ),
        ),
      ),
    );
  }

  /// بطاقة لوحة الطلب: زجاجية شبه معتمة بزوايا 24 وحدّ وظل بلون الثيم
  Widget _cartCard(Widget child) {
    final d = PosDesign.of(context);
    return DecoratedBox(
      decoration: BoxDecoration(color: d.cart, borderRadius: BorderRadius.circular(24), border: Border.all(color: d.cartBorder), boxShadow: d.cartShadow),
      child: ClipRRect(borderRadius: BorderRadius.circular(23), child: child),
    );
  }

  /// سعر البطاقة: للمنتج ذي المقاسات «من» أقل سعر
  String _cardPrice(Product p, Menu menu) {
    final sizes = menu.sizes[p.id];
    if (sizes == null || sizes.isEmpty) return formatSar(cart.priceOf(p));
    final prices = sizes.map(cart.priceOf).toList()..sort();
    return prices.first == prices.last ? formatSar(prices.first) : tr('من {0}', [formatSar(prices.first)]);
  }

  static Color? _hexColor(String? hex) {
    if (hex == null || hex.length != 7) return null;
    final v = int.tryParse(hex.substring(1), radix: 16);
    return v == null ? null : Color(0xFF000000 | v);
  }

  static const _carColors = <String, Color>{
    'أبيض': Color(0xFFFFFFFF),
    'أسود': Color(0xFF111111),
    'فضي': Color(0xFFC0C4C8),
    'رمادي': Color(0xFF6B7075),
    'أحمر': Color(0xFFC62828),
    'أزرق': Color(0xFF1E5AA8),
    'أخضر': Color(0xFF2E7D32),
    'بيج': Color(0xFFD8C7A3),
  };

  String _waited(Map<String, dynamic> o) {
    final s = DateTime.now().difference(DateTime.parse(o['paidAt'] ?? o['createdAt'])).inSeconds;
    return '${s ~/ 60}:${(s % 60).toString().padLeft(2, '0')}';
  }

  /// شريط الطلبات المدفوعة بانتظار التسليم: ضغطة = تم التسليم
  Widget _awaitingStrip() {
    final theme = Theme.of(context);
    return Container(
      color: theme.colorScheme.secondaryContainer.withValues(alpha: 0.4),
      padding: const EdgeInsets.fromLTRB(8, 6, 8, 6),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(tr('بانتظار التسليم ({0}) — اضغط عند التسليم', [_awaiting.length]), style: theme.textTheme.labelMedium),
        const SizedBox(height: 4),
        SizedBox(
          height: 40,
          child: ListView(scrollDirection: Axis.horizontal, children: [
            for (final o in _awaiting)
              Padding(
                padding: const EdgeInsetsDirectional.only(end: 6),
                child: ActionChip(
                  avatar: CircleAvatar(
                    backgroundColor: _carColors[o['carColor']] ?? theme.colorScheme.surfaceContainerHighest,
                    child: const Icon(Icons.directions_car, size: 14, color: Colors.grey),
                  ),
                  label: Text([
                    '#${o['orderNumber']}',
                    if (o['carPlate'] != null) o['carPlate'],
                    _waited(o),
                  ].join(' · ')),
                  onPressed: () => _deliver(o),
                ),
              ),
          ]),
        ),
      ]),
    );
  }

  /// زر لون السيارة 50×50: قرص ألوان، وبعد الاختيار يظهر اللون المختار؛ الضغط يفتح قائمة الألوان
  Widget _carColorButton() {
    final d = PosDesign.of(context);
    final sel = cart.carColor;
    return PopupMenuButton<String>(
      tooltip: sel == null ? tr('لون السيارة') : '${tr('لون السيارة')}: ${tr(sel)}',
      onSelected: (v) => _update(() => cart.carColor = cart.carColor == v ? null : v),
      itemBuilder: (_) => [
        for (final e in _carColors.entries)
          PopupMenuItem(
            value: e.key,
            child: Row(children: [
              Container(
                width: 26,
                height: 26,
                decoration: BoxDecoration(color: e.value, shape: BoxShape.circle, border: Border.all(color: Colors.black26)),
                child: cart.carColor == e.key ? Icon(Icons.check, size: 16, color: e.value.computeLuminance() > 0.5 ? Colors.black : Colors.white) : null,
              ),
              const SizedBox(width: 12),
              Text(tr(e.key)),
            ]),
          ),
      ],
      child: Container(
        width: 50,
        height: 50,
        decoration: BoxDecoration(color: d.inputBg, borderRadius: BorderRadius.circular(12), border: Border.all(color: d.inputBorder)),
        alignment: Alignment.center,
        child: Container(
          width: 26,
          height: 26,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            color: sel == null ? null : _carColors[sel],
            border: sel == null ? null : Border.all(color: Colors.black26),
            gradient: sel == null
                ? const SweepGradient(colors: [Color(0xFFD9C9A3), Color(0xFF2E8B3E), Color(0xFF1F5FBF), Color(0xFFD0312D), Color(0xFF6B7078), Color(0xFFC9CCD1), Color(0xFF111111), Color(0xFFFFFFFF), Color(0xFFD9C9A3)])
                : null,
          ),
        ),
      ),
    );
  }

  /// حقل نص زجاجي 50 بكسل بزوايا 12 كالتصميم
  InputDecoration _fieldDeco(String hint, {bool error = false}) {
    final d = PosDesign.of(context);
    OutlineInputBorder b(Color c, [double w = 1]) => OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide(color: c, width: w));
    return InputDecoration(
      filled: true,
      fillColor: d.inputBg,
      hintText: hint,
      hintStyle: TextStyle(fontSize: 18, color: error ? Colors.red.shade400 : d.hint),
      counterText: '',
      contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
      border: b(error ? Colors.red.shade400 : d.inputBorder),
      enabledBorder: b(error ? Colors.red.shade400 : d.inputBorder),
      focusedBorder: b(error ? Colors.red.shade400 : d.selBorder, 1.5),
    );
  }

  /// جوال العميل لبرنامج الولاء (اختياري): يسجّل نقاط الطلب على حسابه
  Widget _loyaltyPhoneField() {
    final d = PosDesign.of(context);
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: SizedBox(
        height: 50,
        child: TextFormField(
          key: ValueKey('loyaltyPhone$_cartGen'),
          initialValue: cart.customerPhone,
          keyboardType: TextInputType.phone,
          maxLength: 13,
          style: TextStyle(fontSize: 18, color: d.text),
          decoration: _fieldDeco(tr('جوال العميل لنقاط الولاء (اختياري)')),
          onChanged: (v) => cart.customerPhone = v,
        ),
      ),
    );
  }

  /// بيانات الدرايف ثرو: رقم السيارة وجوال العميل ولون السيارة في صف واحد (اختيارية)
  Widget _driveThruFields() {
    final d = PosDesign.of(context);
    final missing = _plateError && cart.carPlate.trim().isEmpty;
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Row(children: [
        Expanded(
          child: SizedBox(
            height: 50,
            child: TextFormField(
              key: ValueKey('plate$_cartGen'),
              initialValue: cart.carPlate,
              maxLength: 12,
              style: TextStyle(fontSize: 18, color: d.text),
              decoration: _fieldDeco(missing ? tr('مطلوب') : (_plateRequired ? '${tr('رقم السيارة')} *' : tr('رقم السيارة')), error: missing),
              onChanged: (v) {
                cart.carPlate = v;
                if (_plateError && v.trim().isNotEmpty) _update(() => _plateError = false);
              },
            ),
          ),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: SizedBox(
            height: 50,
            child: TextFormField(
              key: ValueKey('phone$_cartGen'),
              initialValue: cart.customerPhone,
              keyboardType: TextInputType.phone,
              maxLength: 13,
              style: TextStyle(fontSize: 18, color: d.text),
              decoration: _fieldDeco(tr('جوال العميل')),
              onChanged: (v) => cart.customerPhone = v,
            ),
          ),
        ),
        const SizedBox(width: 8),
        _carColorButton(),
      ]),
    );
  }

  /// زر زجاجي 50 بكسل (تعليق / المعلّقة)
  Widget _glassButton(String label, VoidCallback? onTap, {Widget? badge}) {
    final d = PosDesign.of(context);
    final radius = BorderRadius.circular(14);
    return Expanded(
      child: SizedBox(
        height: 50,
        child: Material(
          color: d.btn,
          shape: RoundedRectangleBorder(borderRadius: radius, side: BorderSide(color: d.btnBorder)),
          child: InkWell(
            customBorder: RoundedRectangleBorder(borderRadius: radius),
            onTap: onTap,
            child: Center(
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Text(label, style: TextStyle(fontSize: 18, fontWeight: FontWeight.w600, color: onTap == null ? d.muted : d.text)),
                if (badge != null) ...[const SizedBox(width: 8), badge],
              ]),
            ),
          ),
        ),
      ),
    );
  }

  /// أنواع الطلب: شريط بزوايا 14؛ المحدد بتعبئة وإطار داخلي بلون الثيم
  Widget _orderTypeBar(Iterable<OrderType> types) {
    final d = PosDesign.of(context);
    return Container(
      height: 50,
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(color: d.btn, borderRadius: BorderRadius.circular(14), border: Border.all(color: d.btnBorder)),
      child: Row(children: [
        for (final t in types)
          Expanded(
            child: InkWell(
              onTap: () => _update(() => cart.setChannel(t, cart.provider)),
              child: Container(
                alignment: Alignment.center,
                decoration: t == cart.type ? BoxDecoration(color: d.selBg, border: Border.all(color: d.selBorder, width: 1.5)) : null,
                child: Text(tr(orderTypeLabels[t]!), style: TextStyle(fontSize: 18, fontWeight: t == cart.type ? FontWeight.w700 : FontWeight.w600, color: t == cart.type ? d.selText : d.text)),
              ),
            ),
          ),
      ]),
    );
  }

  Widget _cartPanel(Menu menu) {
    final types = {..._types, cart.type};
    final d = PosDesign.of(context);
    return Column(children: [
      if (_awaiting.isNotEmpty) _awaitingStrip(),
      Expanded(
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(children: [
            Row(children: [
              _glassButton(tr('تعليق'), cart.isEmpty ? null : () => _hold()),
              const SizedBox(width: 10),
              _glassButton(
                tr('المعلّقة'),
                _held.isEmpty ? null : () => _showHeld(menu),
                badge: _held.isEmpty
                    ? null
                    : Container(
                        constraints: const BoxConstraints(minWidth: 22),
                        height: 22,
                        padding: const EdgeInsets.symmetric(horizontal: 5),
                        alignment: Alignment.center,
                        decoration: BoxDecoration(color: const Color(0xFFF5C518), borderRadius: BorderRadius.circular(11)),
                        child: Text('${_held.length}', style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: Color(0xFF231600))),
                      ),
              ),
            ]),
            const SizedBox(height: 8),
            _orderTypeBar(types),
            const SizedBox(height: 8),
            if (cart.type == OrderType.DRIVE_THRU) _driveThruFields()
            else if (widget.sync.menu?.store.loyaltyEnabled ?? false) _loyaltyPhoneField(),
            if (cart.type == OrderType.DELIVERY)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Wrap(spacing: 6, runSpacing: 6, children: [
                  ChoiceChip(
                    label: Text(tr('توصيل خاص')),
                    selected: cart.provider == null,
                    onSelected: (_) => _update(() => cart.setChannel(OrderType.DELIVERY, null)),
                  ),
                  for (final p in menu.deliveryProviders)
                    ChoiceChip(
                      label: Text(p.name),
                      selected: cart.provider == p,
                      onSelected: (_) => _update(() => cart.setChannel(OrderType.DELIVERY, p)),
                    ),
                ]),
              ),
            if (cart.type == OrderType.DINE_IN)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: DropdownButton<DiningTable>(
                  isExpanded: true,
                  hint: Text(tr('اختر الطاولة')),
                  value: cart.table,
                  items: [for (final t in menu.tables) DropdownMenuItem(value: t, child: Text(t.name))],
                  onChanged: (t) => _update(() => cart.table = t),
                ),
              ),
            Expanded(
              child: ListView.separated(
                padding: EdgeInsets.zero,
                itemCount: cart.lines.length,
                separatorBuilder: (_, __) => const SizedBox(height: 4),
                itemBuilder: (_, i) {
                  final l = cart.lines[i];
                  return Container(
                    constraints: const BoxConstraints(minHeight: 64),
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
                    decoration: BoxDecoration(color: d.rowBg, borderRadius: BorderRadius.circular(14), border: Border.all(color: d.rowBorder)),
                    child: Row(children: [
                      Expanded(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                          Text(l.label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 21, fontWeight: FontWeight.w600, color: d.text)),
                          _lineSubtitle(l),
                        ]),
                      ),
                      const SizedBox(width: 10),
                      // سطر الوزن والملصق قطعة واحدة: يُحذف كاملًا ولا تُزاد كميته (قطعة أخرى = ملصق آخر)
                      if (l.fixedQty) ...[
                        _qtyButton(Icons.delete_outline, tr('حذف السطر'), () {
                          _logRemoval(l);
                          _update(() => cart.lines.remove(l));
                        }),
                        const SizedBox(width: 4),
                        SizedBox(
                          width: 88, // مكان الكمية وزر الزيادة نفسه (4 + 38 + 4 + 46)
                          child: Text(l.measureText ?? '1',
                              textAlign: TextAlign.center, maxLines: 1, style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: d.text)),
                        ),
                      ] else ...[
                        _qtyButton(Icons.remove, tr('تقليل الكمية'), () {
                          _logRemoval(l);
                          _update(() {
                            if (--l.quantity == 0) cart.lines.remove(l);
                          });
                        }),
                        const SizedBox(width: 4),
                        SizedBox(width: 38, child: Text('${l.quantity}', textAlign: TextAlign.center, style: TextStyle(fontSize: 24, fontWeight: FontWeight.w700, color: d.text))),
                        const SizedBox(width: 4),
                        _qtyButton(Icons.add, tr('زيادة الكمية'), () => _update(() => l.quantity++)),
                      ],
                      const SizedBox(width: 10),
                      SizedBox(
                        width: 92,
                        child: Text(formatAmount(l.lineGross - (cart.promo.byLine[l.id] ?? 0)),
                            textAlign: TextAlign.end, style: TextStyle(fontSize: 21, fontWeight: FontWeight.w700, color: d.gold)),
                      ),
                    ]),
                  );
                },
              ),
            ),
            const SizedBox(height: 8),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 4),
              child: Column(children: [
                if (cart.hasDiscount) ...[
                  _totalRow(tr('قبل الخصم'), cart.grossBeforeDiscount),
                  // العروض التلقائية: سطر لكل عرض باسمه
                  for (final e in cart.promo.byPromo.entries)
                    if (e.value.amount > 0) _totalRow(tr('عرض: {0}', [e.value.name]), -e.value.amount, color: Colors.green.shade500),
                  if (cart.hasManualDiscount)
                    _totalRow(cart.discountPercent != null ? tr('الخصم {0}%', [cart.discountPercent]) : tr('الخصم'), -cart.manualGross),
                ],
                _totalRow(tr('الصافي'), cart.subtotal),
                _totalRow(taxLabel(), cart.vat),
              ]),
            ),
            const SizedBox(height: 8),
            // صندوق الإجمالي 76 بكسل: ذهبي على غامق
            Container(
              height: 76,
              padding: const EdgeInsets.symmetric(horizontal: 20),
              decoration: BoxDecoration(color: d.totBg, borderRadius: BorderRadius.circular(16), border: Border.all(color: d.totBorder, width: 1.5)),
              child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                Text(tr('الإجمالي'), style: TextStyle(fontSize: 26, fontWeight: FontWeight.w700, color: d.totText)),
                Text(formatSar(cart.total), style: TextStyle(fontSize: 34, fontWeight: FontWeight.w700, color: d.totText)),
              ]),
            ),
          ]),
        ),
      ),
    ]);
  }

  /// زر كمية (+/−) 46×46 بزوايا 13 كالتصميم
  Widget _qtyButton(IconData icon, String tip, VoidCallback onTap) {
    final d = PosDesign.of(context);
    final radius = BorderRadius.circular(13);
    return Tooltip(
      message: tip,
      child: Material(
        color: d.qtyBg,
        shape: RoundedRectangleBorder(borderRadius: radius, side: BorderSide(color: d.qtyBorder)),
        child: InkWell(customBorder: RoundedRectangleBorder(borderRadius: radius), onTap: onTap, child: SizedBox(width: 46, height: 46, child: Icon(icon, size: 26, color: d.text))),
      ),
    );
  }

  /// شريط الدفع السفلي (لوح زجاجي بزوايا 24): نقدًا بالذهبي ومعه المبلغ، مدى، فيزا/ماستركارد، تقسيم الدفع، خصم
  Widget _payBar(Menu menu) {
    final off = cart.isEmpty;
    final d = PosDesign.of(context);
    // أونلاين يظهر فقط لطلب مزود توصيل (المبلغ يُحصَّل عبر التطبيق)
    final shown = menu.tenders.where((t) => t.kind != 'ONLINE').toList();
    final online = menu.tenders.where((t) => t.kind == 'ONLINE').firstOrNull;
    final r16 = BorderRadius.circular(16);
    Widget shell({required VoidCallback? onTap, required BoxDecoration deco, required Widget child}) => Opacity(
          opacity: onTap == null ? 0.45 : 1,
          child: Material(
            color: Colors.transparent,
            child: Ink(
              decoration: deco,
              child: InkWell(borderRadius: r16, onTap: onTap, child: child),
            ),
          ),
        );
    Widget label(SvgIconData icon, double iconSize, String text, double fs, Color fg, {double gap = 12, FontWeight w = FontWeight.w700}) => Center(
          child: FittedBox(
            fit: BoxFit.scaleDown,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 8),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                SvgIcon(icon, size: iconSize, color: fg, strokeWidth: 1.9),
                SizedBox(width: gap),
                Text(text, style: TextStyle(fontSize: fs, fontWeight: w, color: fg)),
              ]),
            ),
          ),
        );
    Widget gold(Tender t, String text) {
      const fg = Color(0xFF231600);
      return shell(
        onTap: off ? null : () => _payWith(t, menu),
        deco: BoxDecoration(
          borderRadius: r16,
          gradient: const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFFFFD44D), Color(0xFFF5B800)]),
          boxShadow: const [BoxShadow(color: Color(0x59F5B800), blurRadius: 18, offset: Offset(0, 6))],
        ),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 28),
          child: FittedBox(
            fit: BoxFit.scaleDown,
            child: SizedBox(
              width: 520,
              child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                Row(children: [
                  SvgIcon(t.kind == 'CASH' ? PosSvg.cash : PosSvg.visa, size: 34, color: fg, strokeWidth: 1.9),
                  const SizedBox(width: 14),
                  Text(text, style: const TextStyle(fontSize: 30, fontWeight: FontWeight.w700, color: fg)),
                ]),
                Text(formatSar(cart.total), style: const TextStyle(fontSize: 30, fontWeight: FontWeight.w700, color: fg)),
              ]),
            ),
          ),
        ),
      );
    }
    Widget tender(Tender t) {
      final isMada = t.label.contains('مدى') || t.label.toLowerCase().contains('mada');
      final onTap = off ? null : () => _payWith(t, menu);
      if (isMada) {
        return shell(
          onTap: onTap,
          deco: BoxDecoration(color: d.madaBg, borderRadius: r16, border: Border.all(color: d.madaBorder, width: 1.5)),
          child: label(PosSvg.mada, 30, t.label, 28, d.madaText),
        );
      }
      return shell(
        onTap: onTap,
        deco: BoxDecoration(color: d.visaBg, borderRadius: r16, border: Border.all(color: d.visaBorder)),
        child: label(t.kind == 'CASH' ? PosSvg.cash : PosSvg.visa, 30, t.label, 26, d.visaText),
      );
    }
    final buttons = <(Widget, double?, double)>[
      if (cart.provider != null && online != null) (gold(online, tr('عبر {0}', [cart.provider!.name])), null, 2.2),
      for (final (i, t) in shown.indexed)
        if (i == 0 && cart.provider == null) (gold(t, t.label), null, 2.2) else (tender(t), null, 1.4),
      (
        shell(
          onTap: off ? null : () => _split(menu),
          deco: BoxDecoration(borderRadius: r16, border: Border.all(color: d.splitBorder, width: 1.5)),
          child: label(PosSvg.split, 30, tr('تقسيم الدفع'), 26, d.text),
        ),
        null,
        1.0
      ),
      (
        shell(
          onTap: cart.isEmpty || cart.grossAfterPromo <= 0 ? null : _discount,
          deco: BoxDecoration(color: d.btn, borderRadius: r16, border: Border.all(color: d.btnBorder)),
          child: label(PosSvg.percent, 26, cart.hasManualDiscount ? tr('تعديل الخصم') : tr('خصم'), 22, d.text, gap: 8, w: FontWeight.w600),
        ),
        130.0,
        0
      ),
    ];
    return Container(
      height: 132,
      padding: const EdgeInsets.fromLTRB(24, 12, 24, 20),
      child: Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(color: d.bar, borderRadius: BorderRadius.circular(24), border: Border.all(color: d.barBorder), boxShadow: d.cartShadow),
        child: Row(children: [
          for (final (k, (w, fixed, flex)) in buttons.indexed) ...[
            if (k > 0) const SizedBox(width: 12),
            if (fixed != null) SizedBox(width: fixed, height: double.infinity, child: w) else Expanded(flex: (flex * 10).round(), child: SizedBox.expand(child: w)),
          ],
        ]),
      ),
    );
  }

  /// سعر الوحدة، وتحته اسم العرض المطبّق على السطر وقيمة خصمه
  Widget _lineSubtitle(CartLine l) {
    final d = PosDesign.of(context);
    // سطر الوزن: سعر الكيلو، وملصق السعر: يُعرف بأنه من الملصق
    final base = Text(
        l.isMeasured
            ? tr('{0} لكل {1}', [formatSar(l.basePrice), unitLabel(l.product.measureUnit ?? 'KG')])
            : l.labelPrice != null
                ? tr('{0} — سعر الملصق', [formatSar(l.unitGross)])
                : formatSar(l.unitGross),
        style: TextStyle(fontSize: 16, color: d.sub));
    final disc = cart.promo.byLine[l.id] ?? 0;
    if (disc <= 0) return base;
    final names = (cart.promo.namesByLine[l.id] ?? const <String>[]).join(isEn ? ', ' : '، ');
    final green = Colors.green.shade500;
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      base,
      Row(children: [
        Icon(Icons.local_offer, size: 13, color: green),
        const SizedBox(width: 4),
        Flexible(child: Text('$names  ${formatSar(-disc)}', style: TextStyle(color: green, fontWeight: FontWeight.w600, fontSize: 12))),
      ]),
    ]);
  }

  Widget _totalRow(String label, int amount, {Color? color}) {
    final d = PosDesign.of(context);
    final style = TextStyle(fontSize: 18, color: color ?? d.sub);
    return Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
      Text(label, style: style),
      Text(formatSar(amount), style: style),
    ]);
  }
}

class _SyncBadge extends StatelessWidget {
  const _SyncBadge({required this.sync});
  final SyncService sync;

  @override
  Widget build(BuildContext context) {
    final d = PosDesign.of(context);
    // أيقونة واي فاي في مربع زجاجي: خضراء متصل، زرقاء مزامنة، برتقالية بلا إنترنت (الحالة في التلميح)
    final (icon, label, color) = switch (sync.state) {
      SyncState.online => (PosSvg.wifi, tr('متصل'), d.online),
      SyncState.syncing => (PosSvg.wifi, tr('مزامنة…'), const Color(0xFF3B9CFF)),
      SyncState.offline => (PosSvg.wifi, tr('بدون إنترنت'), const Color(0xFFF59E0B)),
    };
    final skew = sync.clockSkew;
    final tip = sync.pending > 0 ? tr('{0} · {1} معلّق', [label, sync.pending]) : label;
    return Row(children: [
      FlatIconButton(tooltip: tip, svg: icon, color: color, strokeWidth: 2, onPressed: null),
      // ساعة الجهاز خاطئة: مبيعات الوردية قد تُحسب ليوم آخر وتظهر الفاتورة بوقت خاطئ
      if (sync.clockWrong && skew != null)
        Tooltip(
          message: tr('اضبط التاريخ والوقت من إعدادات الجهاز (تلقائي)، ثم أعد فتح الوردية إن كان اليوم خاطئًا'),
          child: Chip(
            avatar: const Icon(Icons.schedule, color: Colors.white, size: 18),
            backgroundColor: Colors.red.shade700,
            label: Text(
              skew.isNegative ? tr('ساعة الجهاز متأخرة {0}', [_span(skew.abs())]) : tr('ساعة الجهاز متقدمة {0}', [_span(skew)]),
              style: const TextStyle(color: Colors.white),
            ),
          ),
        ),
    ]);
  }

  static String _span(Duration d) {
    if (d.inDays >= 1) return tr('{0} يوم', [d.inDays]);
    if (d.inHours >= 1) return tr('{0} ساعة', [d.inHours]);
    return tr('{0} دقيقة', [d.inMinutes]);
  }
}
