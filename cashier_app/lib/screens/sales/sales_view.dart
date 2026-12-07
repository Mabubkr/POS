part of '../sales_screen.dart';

// عرض شاشة البيع: لوحة المنيو، بطاقة المنتج، السلة، أزرار الدفع (تُستدعى من build).
// extension على حالة الشاشة: يرى حقولها الخاصة لأنه جزء (part) من نفس المكتبة؛ يحدّث الواجهة عبر _update.

extension _SalesView on _SalesScreenState {
  static String _norm(String s) => s
      .replaceAll(RegExp('[أإآ]'), 'ا')
      .replaceAll('ة', 'ه')
      .replaceAll('ى', 'ي')
      .toLowerCase();

  Widget _menuPanel(Menu menu) {
    final hasFav = _pinned.isNotEmpty || _top.isNotEmpty;
    var catId = _categoryId ?? (menu.categories.isEmpty ? null : menu.categories.first.id);
    if (catId == _SalesScreenState._fav && !hasFav) catId = menu.categories.isEmpty ? null : menu.categories.first.id;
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
    } else {
      products = menu.gridProducts.where((p) => p.categoryId == catId).toList();
    }
    final pc = PosColors.of(context);
    // شريحة قسم بشكل التصميم الجديد: مستديرة، الفعّالة بلون الثيم (ذهبي في البنفسجي)
    Widget pill({required Widget label, required bool selected, required VoidCallback onTap, Widget? avatar}) => Padding(
          padding: const EdgeInsets.symmetric(horizontal: 4),
          child: ChoiceChip(
            avatar: avatar,
            label: label,
            selected: selected,
            showCheckmark: false,
            labelPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
            labelStyle: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: selected ? pc.pillOnText : pc.pillOffText),
            backgroundColor: pc.pillOffBg,
            selectedColor: pc.pillOnBg,
            side: BorderSide(color: selected ? Colors.transparent : pc.pillBorder),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
            onSelected: (_) => onTap(),
          ),
        );
    return Column(children: [
      SizedBox(
        height: 60,
        child: ListView(
          scrollDirection: Axis.horizontal,
          padding: const EdgeInsets.fromLTRB(4, 6, 4, 8),
          children: [
            SizedBox(
              width: 210,
              child: TextField(
                controller: _search,
                onChanged: (_) => _update(() {}),
                style: TextStyle(color: pc.pillOffText),
                decoration: InputDecoration(
                  isDense: true,
                  filled: true,
                  fillColor: pc.pillOffBg,
                  hintText: tr('بحث عن صنف'),
                  hintStyle: TextStyle(color: pc.pillOffText.withValues(alpha: 0.7)),
                  prefixIcon: Icon(Icons.search, size: 20, color: pc.pillOffText),
                  suffixIcon: _search.text.isEmpty
                      ? null
                      : IconButton(
                          icon: Icon(Icons.close, size: 18, color: pc.pillOffText),
                          onPressed: () => _update(_search.clear),
                        ),
                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide(color: pc.pillBorder)),
                  enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide(color: pc.pillBorder)),
                ),
              ),
            ),
            const SizedBox(width: 4),
            if (hasFav)
              pill(
                // النجمة بلون النص عند التحديد حتى لا تضيع فوق الخلفية الذهبية
                avatar: Icon(Icons.star, size: 18, color: q.isEmpty && catId == _SalesScreenState._fav ? pc.pillOnText : Colors.amber),
                label: Text(tr('المفضلة')),
                selected: q.isEmpty && catId == _SalesScreenState._fav,
                onTap: () => _update(() {
                  _categoryId = _SalesScreenState._fav;
                  _search.clear();
                }),
              ),
            for (final c in menu.categories)
              pill(
                // لون القسم من الإعدادات يظهر كنقطة صغيرة بجانب اسمه
                avatar: _hexColor(c.color) == null ? null : CircleAvatar(radius: 5, backgroundColor: _hexColor(c.color)),
                label: Text(c.label),
                selected: q.isEmpty && c.id == catId,
                onTap: () => _update(() {
                  _categoryId = c.id;
                  _search.clear();
                }),
              ),
          ],
        ),
      ),
      if (products.isEmpty)
        Expanded(
          child: Center(
            child: Text(q.isNotEmpty ? tr('لا يوجد صنف بهذا الاسم') : tr('لا أصناف هنا'),
                style: TextStyle(color: Theme.of(context).colorScheme.outline)),
          ),
        )
      else
      Expanded(
        child: GridView.extent(
          maxCrossAxisExtent: 190,
          padding: const EdgeInsets.all(4),
          mainAxisSpacing: 12,
          crossAxisSpacing: 12,
          childAspectRatio: 0.86,
          children: [
            for (final p in products) _productCard(p, menu),
          ],
        ),
      ),
    ]);
  }

  Widget _productCard(Product p, Menu menu) {
    Widget fallback() => Container(
          color: Theme.of(context).colorScheme.surfaceContainerHighest,
          alignment: Alignment.center,
          child: Text(p.label.characters.first,
              style: TextStyle(fontSize: 40, color: Theme.of(context).colorScheme.outline)),
        );
    // مربع الصنف بشكل التصميم الجديد: بطاقة مستديرة، الصورة داخل إطار مستدير، الاسم والسعر تحتها
    final pc = PosColors.of(context);
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: pc.tile,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: pc.tileBorder),
        boxShadow: pc.tileShadow,
      ),
      child: Material(
        color: Colors.transparent,
        borderRadius: BorderRadius.circular(20),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: () => _addProduct(p, menu),
          // ضغطة مطوّلة: تثبيت الصنف في المفضلة أو إزالته
          onLongPress: () => _togglePin(p),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Expanded(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(8, 8, 8, 0),
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(14),
                  child: Stack(fit: StackFit.expand, children: [
                    p.imageUrl == null
                        ? fallback()
                        : Image.network(
                            widget.sync.api.fileUrl(p.imageUrl!),
                            fit: BoxFit.cover,
                            // بدون إنترنت: تظهر الحرف الأول بدل الصورة، والبيع مستمر
                            errorBuilder: (_, __, ___) => fallback(),
                          ),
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
            Padding(
              padding: const EdgeInsets.fromLTRB(10, 8, 10, 10),
              child: Column(children: [
                Text(p.label,
                    textAlign: TextAlign.center,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: pc.tileText)),
                const SizedBox(height: 2),
                Text(_cardPrice(p, menu), style: TextStyle(color: pc.tilePrice, fontWeight: FontWeight.w700, fontSize: 15)),
              ]),
            ),
          ]),
        ),
      ),
    );
  }

  /// بطاقة لوحة الطلب (سلة + إجمالي + دفع): مستديرة بحدّ وظل بلون الثيم
  Widget _cartCard(Widget child) {
    final pc = PosColors.of(context);
    return DecoratedBox(
      decoration: BoxDecoration(borderRadius: BorderRadius.circular(24), boxShadow: pc.panelShadow),
      child: Material(
        color: pc.panel,
        clipBehavior: Clip.antiAlias,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24), side: BorderSide(color: pc.panelBorder)),
        child: child,
      ),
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

  /// بيانات الدرايف ثرو: رقم السيارة ولونها وجوال العميل (اختيارية)
  Widget _driveThruFields() {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(8, 0, 8, 4),
      child: Column(children: [
        Row(children: [
          Expanded(
            child: TextFormField(
              key: ValueKey('plate$_cartGen'),
              initialValue: cart.carPlate,
              maxLength: 12,
              decoration: InputDecoration(
                isDense: true,
                counterText: '',
                labelText: _plateRequired ? '${tr('رقم السيارة')} *' : tr('رقم السيارة'),
                errorText: _plateError && cart.carPlate.trim().isEmpty ? tr('مطلوب') : null,
                prefixIcon: Icon(Icons.directions_car, size: 18),
              ),
              onChanged: (v) {
                cart.carPlate = v;
                if (_plateError && v.trim().isNotEmpty) _update(() => _plateError = false);
              },
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: TextFormField(
              key: ValueKey('phone$_cartGen'),
              initialValue: cart.customerPhone,
              keyboardType: TextInputType.phone,
              maxLength: 13,
              decoration: InputDecoration(isDense: true, counterText: '', labelText: tr('جوال العميل'), prefixIcon: Icon(Icons.phone, size: 18)),
              onChanged: (v) => cart.customerPhone = v,
            ),
          ),
        ]),
        const SizedBox(height: 6),
        Wrap(spacing: 6, runSpacing: 4, children: [
          for (final e in _carColors.entries)
            Tooltip(
              message: tr(e.key),
              child: InkWell(
                customBorder: const CircleBorder(),
                onTap: () => _update(() => cart.carColor = cart.carColor == e.key ? null : e.key),
                child: Container(
                  width: 30,
                  height: 30,
                  decoration: BoxDecoration(
                    color: e.value,
                    shape: BoxShape.circle,
                    border: Border.all(
                      color: cart.carColor == e.key ? theme.colorScheme.primary : theme.colorScheme.outlineVariant,
                      width: cart.carColor == e.key ? 3 : 1,
                    ),
                  ),
                  child: cart.carColor == e.key
                      ? Icon(Icons.check, size: 16, color: e.value.computeLuminance() > 0.5 ? Colors.black : Colors.white)
                      : null,
                ),
              ),
            ),
          if (cart.carColor != null) Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text(cart.carColor!, style: theme.textTheme.bodySmall),
          ),
        ]),
      ]),
    );
  }

  Widget _cartPanel(Menu menu) {
    final types = _types;
    return Column(children: [
      if (_awaiting.isNotEmpty) _awaitingStrip(),
      Padding(
        padding: const EdgeInsets.fromLTRB(8, 8, 8, 0),
        child: Row(children: [
          Expanded(
            child: OutlinedButton.icon(
              icon: const Icon(Icons.pause_circle_outline),
              label: Text(tr('تعليق')),
              onPressed: cart.isEmpty ? null : () => _hold(),
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Badge(
              isLabelVisible: _held.isNotEmpty,
              label: Text('${_held.length}'),
              child: SizedBox(
                width: double.infinity,
                child: OutlinedButton.icon(
                  icon: const Icon(Icons.playlist_play),
                  label: Text(tr('المعلّقة')),
                  onPressed: _held.isEmpty ? null : () => _showHeld(menu),
                ),
              ),
            ),
          ),
        ]),
      ),
      Padding(
        padding: const EdgeInsets.all(8),
        child: SegmentedButton<OrderType>(
          showSelectedIcon: false,
          segments: [
            for (final t in {...types, cart.type}) ButtonSegment(value: t, label: Text(tr(orderTypeLabels[t]!))),
          ],
          selected: {cart.type},
          onSelectionChanged: (s) => _update(() => cart.setChannel(s.first, cart.provider)),
        ),
      ),
      if (cart.type == OrderType.DRIVE_THRU) _driveThruFields(),
      if (cart.type == OrderType.DELIVERY)
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8),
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
          padding: const EdgeInsets.symmetric(horizontal: 8),
          child: DropdownButton<DiningTable>(
            isExpanded: true,
            hint: Text(tr('اختر الطاولة')),
            value: cart.table,
            items: [for (final t in menu.tables) DropdownMenuItem(value: t, child: Text(t.name))],
            onChanged: (t) => _update(() => cart.table = t),
          ),
        ),
      Expanded(
        child: ListView(children: [
          for (final l in cart.lines)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
              child: ListTile(
              dense: true,
              tileColor: PosColors.of(context).lineBg,
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
              title: Text(l.label),
              subtitle: _lineSubtitle(l),
              trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                IconButton(
                  icon: const Icon(Icons.remove_circle_outline),
                  onPressed: () {
                    _logRemoval(l);
                    _update(() {
                      if (--l.quantity == 0) cart.lines.remove(l);
                    });
                  },
                ),
                Text('${l.quantity}'),
                IconButton(
                  icon: const Icon(Icons.add_circle_outline),
                  onPressed: () => _update(() => l.quantity++),
                ),
              ]),
            ),
            ),
        ]),
      ),
      const Divider(height: 1),
      Padding(
        padding: const EdgeInsets.all(12),
        child: Column(children: [
          if (cart.hasDiscount) ...[
            _totalRow(tr('قبل الخصم'), cart.grossBeforeDiscount),
            // العروض التلقائية: سطر لكل عرض باسمه
            for (final e in cart.promo.byPromo.entries)
              if (e.value.amount > 0)
                _totalRow(tr('عرض: {0}', [e.value.name]), -e.value.amount, color: Colors.green.shade700),
            if (cart.hasManualDiscount)
              _totalRow(
                cart.discountPercent != null ? tr('الخصم {0}%', [cart.discountPercent]) : tr('الخصم'),
                -cart.manualGross,
              ),
          ],
          _totalRow(tr('الصافي'), cart.subtotal),
          _totalRow(taxLabel(), cart.vat),
          // صندوق الإجمالي بارز بلون الثيم (ذهبي على الليلي في البنفسجي)
          Container(
            margin: const EdgeInsets.only(top: 6),
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            decoration: BoxDecoration(
              color: PosColors.of(context).totalBg,
              borderRadius: BorderRadius.circular(16),
              border: Border.all(color: PosColors.of(context).totalBorder),
            ),
            child: _totalRow(tr('الإجمالي'), cart.total, bold: true, color: PosColors.of(context).totalText),
          ),
          const SizedBox(height: 8),
          SizedBox(
            width: double.infinity,
            child: OutlinedButton.icon(
              icon: const Icon(Icons.percent),
              label: Text(cart.hasManualDiscount ? tr('تعديل الخصم') : tr('خصم')),
              onPressed: cart.isEmpty || cart.grossAfterPromo <= 0 ? null : _discount,
            ),
          ),
          const SizedBox(height: 8),
          _payButtons(menu),
        ]),
      ),
    ]);
  }

  static const _tenderIcons = {
    'CASH': Icons.payments,
    'CARD': Icons.credit_card,
    'ONLINE': Icons.phone_iphone,
    'OTHER': Icons.card_giftcard,
  };

  /// أزرار الدفع: الطرق المفعّلة (ضغطة = الإجمالي كاملًا) + تقسيم الدفع
  Widget _payButtons(Menu menu) {
    final off = cart.isEmpty;
    // أونلاين يظهر فقط لطلب مزود توصيل (المبلغ يُحصَّل عبر التطبيق)
    final shown = menu.tenders.where((t) => t.kind != 'ONLINE').toList();
    final online = menu.tenders.where((t) => t.kind == 'ONLINE').firstOrNull;
    Widget btn(Tender t, {bool primary = false, String? label}) {
      final child = FittedBox(child: Text(label ?? t.label));
      final icon = Icon(_tenderIcons[t.kind] ?? Icons.payment, size: 20);
      final onPressed = off ? null : () => _payWith(t, menu);
      final pc = PosColors.of(context);
      final shape = RoundedRectangleBorder(borderRadius: BorderRadius.circular(14));
      return primary
          ? FilledButton.icon(
              icon: icon,
              label: child,
              onPressed: onPressed,
              // الذهبي لزر الدفع الأساسي في الثيم البنفسجي؛ الفاتح يبقى بلون الثيم
              style: FilledButton.styleFrom(shape: shape, backgroundColor: pc.payBg, foregroundColor: pc.payText),
            )
          : FilledButton.tonalIcon(icon: icon, label: child, onPressed: onPressed, style: FilledButton.styleFrom(shape: shape));
    }
    final buttons = <Widget>[
      if (cart.provider != null && online != null) btn(online, primary: true, label: tr('عبر {0}', [cart.provider!.name])),
      for (final (i, t) in shown.indexed) btn(t, primary: i == 0 && cart.provider == null),
      OutlinedButton.icon(
        icon: const Icon(Icons.call_split, size: 20),
        label: FittedBox(child: Text(tr('تقسيم الدفع'))),
        onPressed: off ? null : () => _split(menu),
      ),
    ];
    // صفوف من زرّين أو ثلاثة حسب العدد
    final perRow = buttons.length <= 4 ? 2 : 3;
    return Column(children: [
      for (var r = 0; r < buttons.length; r += perRow)
        Padding(
          padding: const EdgeInsets.only(bottom: 6),
          child: Row(children: [
            for (var k = r; k < r + perRow; k++) ...[
              if (k > r) const SizedBox(width: 6),
              Expanded(child: k < buttons.length ? SizedBox(height: 44, child: buttons[k]) : const SizedBox()),
            ],
          ]),
        ),
    ]);
  }

  /// سعر الوحدة، وتحته اسم العرض المطبّق على السطر وقيمة خصمه
  Widget _lineSubtitle(CartLine l) {
    final d = cart.promo.byLine[l.id] ?? 0;
    if (d <= 0) return Text(formatSar(l.unitGross));
    final names = (cart.promo.namesByLine[l.id] ?? const <String>[]).join(isEn ? ', ' : '، ');
    final green = Colors.green.shade700;
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text(formatSar(l.unitGross)),
      Row(children: [
        Icon(Icons.local_offer, size: 13, color: green),
        const SizedBox(width: 4),
        Flexible(child: Text('$names  ${formatSar(-d)}', style: TextStyle(color: green, fontWeight: FontWeight.w600, fontSize: 12))),
      ]),
    ]);
  }

  Widget _totalRow(String label, int amount, {bool bold = false, Color? color}) {
    final style = bold
        ? TextStyle(fontSize: 22, fontWeight: FontWeight.bold, color: color)
        : (color != null ? TextStyle(color: color) : null);
    return Row(children: [
      Text(label, style: style),
      const Spacer(),
      Text(formatSar(amount), style: style),
    ]);
  }
}

class _SyncBadge extends StatelessWidget {
  const _SyncBadge({required this.sync});
  final SyncService sync;

  @override
  Widget build(BuildContext context) {
    final (icon, label, color) = switch (sync.state) {
      SyncState.online => (Icons.cloud_done, tr('متصل'), Colors.green),
      SyncState.syncing => (Icons.sync, tr('مزامنة…'), Colors.blue),
      SyncState.offline => (Icons.cloud_off, tr('بدون إنترنت'), Colors.orange),
    };
    final skew = sync.clockSkew;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12),
      child: Row(children: [
        Icon(icon, color: color),
        const SizedBox(width: 4),
        Text(sync.pending > 0 ? tr('{0} · {1} معلّق', [label, sync.pending]) : label),
        // ساعة الجهاز خاطئة: مبيعات الوردية قد تُحسب ليوم آخر وتظهر الفاتورة بوقت خاطئ
        if (sync.clockWrong && skew != null) ...[
          const SizedBox(width: 8),
          Tooltip(
            message: tr('اضبط التاريخ والوقت من إعدادات الجهاز (تلقائي)، ثم أعد فتح الوردية إن كان اليوم خاطئًا'),
            child: Chip(
              avatar: const Icon(Icons.schedule, color: Colors.white, size: 18),
              backgroundColor: Colors.red.shade700,
              label: Text(
                skew.isNegative
                    ? tr('ساعة الجهاز متأخرة {0}', [_span(skew.abs())])
                    : tr('ساعة الجهاز متقدمة {0}', [_span(skew)]),
                style: const TextStyle(color: Colors.white),
              ),
            ),
          ),
        ],
      ]),
    );
  }

  static String _span(Duration d) {
    if (d.inDays >= 1) return tr('{0} يوم', [d.inDays]);
    if (d.inHours >= 1) return tr('{0} ساعة', [d.inHours]);
    return tr('{0} دقيقة', [d.inMinutes]);
  }
}
