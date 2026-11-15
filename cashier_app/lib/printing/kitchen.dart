import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';

import '../models/cart.dart';
import '../models/menu.dart';
import 'escpos.dart';

/// مفتاح الأصناف التي ليس لها قسم مطبخ في إعداد الطابعات
const noStationKey = '';

const _typeLabels = {
  OrderType.DRIVE_THRU: 'درايف ثرو Drive-thru',
  OrderType.DINE_IN: 'محلي Dine-in',
  OrderType.TAKEAWAY: 'سفري Takeaway',
  OrderType.DELIVERY: 'توصيل Delivery',
};

/// قسم المطبخ للصنف؛ المقاس يرث قسم الصنف الأب إن لم يُحدَّد له قسم
String stationOf(Product p, Menu menu) {
  final own = p.kitchenStation?.trim();
  if (own != null && own.isNotEmpty) return own;
  if (p.parentId != null) {
    for (final x in menu.products) {
      if (x.id == p.parentId) {
        final s = x.kitchenStation?.trim();
        if (s != null && s.isNotEmpty) return s;
      }
    }
  }
  return noStationKey;
}

/// أقسام المطبخ المعرّفة في المنيو (لشاشة إعداد الطابعات)
List<String> menuStations(Menu menu) {
  final s = <String>{};
  for (final p in menu.products) {
    final k = p.kitchenStation?.trim();
    if (k != null && k.isNotEmpty) s.add(k);
  }
  return s.toList()..sort();
}

/// سطر في تذكرة المطبخ
class KitchenItem {
  KitchenItem({required this.qty, required this.name, this.nameEn, this.modifiers = const [], this.notes, this.cancel = false});
  final int qty;
  final String name;
  final String? nameEn;
  final List<String> modifiers;
  final String? notes;
  /// إلغاء كمية سبق إرسالها
  final bool cancel;
}

/// بيانات رأس التذكرة
class KitchenHeader {
  KitchenHeader({required this.type, this.orderNumber, this.table, this.label, this.carPlate, this.provider, this.cashier, this.addition = false});
  final OrderType type;
  final int? orderNumber;
  final String? table;
  /// اسم الطلب المعلّق (العميل أو الملاحظة)
  final String? label;
  final String? carPlate;
  final String? provider;
  final String? cashier;
  /// إضافة على طلب سبق إرساله للمطبخ
  final bool addition;
}

/// الأصناف التي لم تُرسل للمطبخ بعد، مجمّعة حسب القسم.
/// يعتمد على CartLine.sentQty: يُرسل الفرق فقط، والنقص بعد الإرسال يُطبع «إلغاء».
Map<String, List<KitchenItem>> pendingKitchenItems(Cart cart, Menu menu) {
  final out = <String, List<KitchenItem>>{};
  for (final l in cart.lines) {
    final diff = l.quantity - l.sentQty;
    if (diff == 0) continue;
    out.putIfAbsent(stationOf(l.product, menu), () => []).add(KitchenItem(
          qty: diff.abs(),
          name: l.product.shortName ?? l.product.name,
          nameEn: l.product.nameEn,
          modifiers: [for (final m in l.modifiers) m.nameEn?.isNotEmpty == true ? '${m.name} - ${m.nameEn}' : m.name],
          notes: l.notes,
          cancel: diff < 0,
        ));
  }
  // أسطر حُذفت من السلة بعد إرسالها
  for (final r in cart.removedSent) {
    out.putIfAbsent(stationOf(r.product, menu), () => []).add(KitchenItem(
          qty: r.sentQty,
          name: r.product.shortName ?? r.product.name,
          nameEn: r.product.nameEn,
          modifiers: [for (final m in r.modifiers) m.name],
          cancel: true,
        ));
  }
  return out;
}

/// بعد الإرسال الناجح: الكميات الحالية أصبحت «مُرسلة»
void markKitchenSent(Cart cart, {Set<String>? onlyStations, required Menu menu}) {
  for (final l in cart.lines) {
    if (onlyStations == null || onlyStations.contains(stationOf(l.product, menu))) l.sentQty = l.quantity;
  }
  cart.removedSent.removeWhere((r) => onlyStations == null || onlyStations.contains(stationOf(r.product, menu)));
}

/// يطبع تذكرة لكل قسم له طابعة. يُرجع الأقسام التي طُبعت، والأقسام التي فشلت طباعتها.
Future<({Set<String> printed, List<String> failed})> printKitchenTickets(
  BuildContext context, {
  required Map<String, String> printers,
  required Map<String, List<KitchenItem>> items,
  required KitchenHeader header,
  int widthDots = 576,
}) async {
  final printed = <String>{};
  final failed = <String>[];
  for (final e in items.entries) {
    final target = printers[e.key]?.trim() ?? '';
    if (target.isEmpty || e.value.isEmpty) continue;
    final parts = target.split(':');
    final host = parts.first;
    final port = parts.length > 1 ? int.tryParse(parts[1]) ?? 9100 : 9100;
    try {
      if (!context.mounted) break;
      await _renderAndPrint(
        context,
        KitchenTicketView(station: e.key, items: e.value, header: header),
        EscPosPrinter(host, port: port),
        widthDots,
      );
      printed.add(e.key);
    } catch (err) {
      debugPrint('kitchen print failed (${e.key}): $err');
      failed.add(e.key.isEmpty ? 'بلا قسم' : e.key);
    }
  }
  return (printed: printed, failed: failed);
}

/// يرسم التذكرة خارج الشاشة في طبقة مؤقتة ويلتقطها صورة للطابعة
Future<void> _renderAndPrint(BuildContext context, Widget ticket, EscPosPrinter printer, int widthDots) async {
  final key = GlobalKey();
  final entry = OverlayEntry(
    builder: (_) => Positioned(
      left: -5000,
      top: 0,
      child: Material(
        type: MaterialType.transparency,
        child: RepaintBoundary(key: key, child: ticket),
      ),
    ),
  );
  Overlay.of(context, rootOverlay: true).insert(entry);
  try {
    // إطاران: الأول للبناء والتخطيط، والثاني للتأكد من اكتمال الرسم
    WidgetsBinding.instance.scheduleFrame();
    await WidgetsBinding.instance.endOfFrame;
    WidgetsBinding.instance.scheduleFrame();
    await WidgetsBinding.instance.endOfFrame;
    final boundary = key.currentContext!.findRenderObject() as RenderRepaintBoundary;
    await printer.printBoundary(boundary, widthDots: widthDots);
  } finally {
    entry.remove();
  }
}

/// تذكرة المطبخ: بلا أسعار، بخط كبير، الاسم العربي والإنجليزي معًا لطاقم المطبخ
class KitchenTicketView extends StatelessWidget {
  const KitchenTicketView({super.key, required this.station, required this.items, required this.header});
  final String station;
  final List<KitchenItem> items;
  final KitchenHeader header;

  static const width = 384.0;

  @override
  Widget build(BuildContext context) {
    const base = TextStyle(color: Colors.black, fontSize: 16, height: 1.35);
    const bold = TextStyle(color: Colors.black, fontSize: 18, fontWeight: FontWeight.bold, height: 1.35);
    final now = DateTime.now();
    String two(int n) => n.toString().padLeft(2, '0');
    Widget line() => Container(height: 2, color: Colors.black, margin: const EdgeInsets.symmetric(vertical: 6));

    return Directionality(
      textDirection: TextDirection.rtl,
      child: Container(
        width: width,
        color: Colors.white,
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(station.isEmpty ? 'المطبخ Kitchen' : station, textAlign: TextAlign.center,
              style: const TextStyle(color: Colors.black, fontSize: 24, fontWeight: FontWeight.bold)),
          if (header.addition)
            Container(
              color: Colors.black,
              margin: const EdgeInsets.only(top: 4),
              padding: const EdgeInsets.symmetric(vertical: 2),
              child: const Text('إضافة على الطلب ADD-ON', textAlign: TextAlign.center,
                  style: TextStyle(color: Colors.white, fontSize: 18, fontWeight: FontWeight.bold)),
            ),
          line(),
          if (header.orderNumber != null)
            Text('طلب Order #${header.orderNumber}', textAlign: TextAlign.center,
                style: const TextStyle(color: Colors.black, fontSize: 26, fontWeight: FontWeight.bold)),
          Text(_typeLabels[header.type]!, textAlign: TextAlign.center, style: bold),
          if (header.table != null) Text('طاولة Table: ${header.table}', textAlign: TextAlign.center,
              style: const TextStyle(color: Colors.black, fontSize: 22, fontWeight: FontWeight.bold)),
          if (header.label != null && header.label!.isNotEmpty) Text(header.label!, textAlign: TextAlign.center, style: bold),
          if (header.carPlate != null && header.carPlate!.isNotEmpty)
            Text('السيارة Car: ${header.carPlate}', textAlign: TextAlign.center, style: bold),
          if (header.provider != null) Text(header.provider!, textAlign: TextAlign.center, style: bold),
          Text(
            '${two(now.hour)}:${two(now.minute)}${header.cashier != null ? '  •  ${header.cashier}' : ''}',
            textAlign: TextAlign.center,
            style: base,
          ),
          line(),
          for (final it in items) ...[
            Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              SizedBox(
                width: 48,
                child: Text('${it.qty}×', style: const TextStyle(color: Colors.black, fontSize: 22, fontWeight: FontWeight.bold)),
              ),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(it.cancel ? 'إلغاء CANCEL: ${it.name}' : it.name,
                      style: TextStyle(
                        color: Colors.black,
                        fontSize: 20,
                        fontWeight: FontWeight.bold,
                        decoration: it.cancel ? TextDecoration.lineThrough : null,
                      )),
                  if (it.nameEn != null && it.nameEn!.trim().isNotEmpty)
                    Text(it.nameEn!, textDirection: TextDirection.ltr, style: base),
                  for (final m in it.modifiers) Text('+ $m', style: base),
                  if (it.notes != null && it.notes!.trim().isNotEmpty)
                    Text('ملاحظة Note: ${it.notes}', style: bold),
                ]),
              ),
            ]),
            const SizedBox(height: 6),
          ],
          line(),
          Text('عدد الأصناف Items: ${items.where((i) => !i.cancel).fold<int>(0, (s, i) => s + i.qty)}',
              textAlign: TextAlign.center, style: base),
        ]),
      ),
    );
  }
}

/// أصناف طلب محفوظ مجمّعة حسب القسم (لإعادة طباعة تذكرة المطبخ)
Map<String, List<KitchenItem>> kitchenItemsFromOrder(Map<String, dynamic> order, Menu menu) {
  final byId = {for (final p in menu.products) p.id: p};
  final out = <String, List<KitchenItem>>{};
  for (final i in (order['items'] as List).cast<Map<String, dynamic>>()) {
    final p = byId[i['productId']];
    final station = p == null ? noStationKey : stationOf(p, menu);
    out.putIfAbsent(station, () => []).add(KitchenItem(
          qty: i['quantity'] as int,
          name: p == null ? '${i['nameSnapshot']}' : (p.shortName ?? p.name),
          nameEn: p?.nameEn,
          modifiers: [
            for (final m in (i['modifiers'] as List? ?? const []).cast<Map<String, dynamic>>())
              (m['nameEn'] as String?)?.isNotEmpty == true ? '${m['name']} - ${m['nameEn']}' : '${m['name']}'
          ],
          notes: i['notes'] as String?,
        ));
  }
  return out;
}
