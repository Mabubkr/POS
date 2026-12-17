import 'cart.dart';


/// يبني الطلب المدفوع كما يُحفظ على الجهاز ويُرسل للخادم.
/// دالة مستقلة عن الشاشة حتى تختبرها اختبارات تطابق الأرقام بالكود نفسه الذي يبيع به الكاشير.
Map<String, dynamic> paidOrderMap({
  required Cart cart,
  required String id,
  required Map<String, dynamic> invoice,
  required String? shiftId,
  required String userId,
  required int orderNumber,
  required List<Map<String, dynamic>> payments,
  required String now,
  String phone = '',
}) =>
    <String, dynamic>{
      'id': id,
      ...invoice,
      'shiftId': shiftId,
      'userId': userId,
      if (cart.table != null) 'tableId': cart.table!.id,
      'orderNumber': orderNumber,
      'type': cart.type.name,
      if (cart.provider != null) 'deliveryProviderId': cart.provider!.id,
      'status': 'PAID',
      'subtotal': cart.subtotal,
      'discount': cart.discountNet,
      if (cart.discountById != null && cart.hasManualDiscount) 'discountById': cart.discountById,
      if (!cart.promo.isEmpty) 'promotions': cart.promo.snapshot,
      'vatAmount': cart.vat,
      'total': cart.total,
      'createdAt': now,
      'paidAt': now,
      if (cart.startedAt != null) 'startedAt': cart.startedAt!.toUtc().toIso8601String(),
      if (cart.carPlate.trim().isNotEmpty) 'carPlate': cart.carPlate.trim(),
      if (cart.carColor != null) 'carColor': cart.carColor,
      if (phone.isNotEmpty) 'customerPhone': phone,
      'items': [
        for (final l in cart.lines)
          {
            'id': l.id,
            'productId': l.product.id,
            'nameSnapshot': l.title,
            'quantity': l.quantity,
            'unitPrice': l.unitGross,
            'taxRateBp': l.product.taxRateBp,
            'lineTotal': l.lineNet,
            'modifiers': l.modifiers.map((m) => m.toJson()).toList(),
            if (l.notes != null) 'notes': l.notes,
            // التجزئة: الخادم يعيد حساب سعر الجزء من الوزن وسعر الكيلو ويرفض أي فرق
            if (l.measureMilli != null) ...{
              'measureMilli': l.measureMilli,
              'measureUnit': l.product.measureUnit ?? 'KG',
              'measureUnitPrice': l.basePrice,
            },
            if (l.scanCode != null) 'scanCode': l.scanCode,
          }
      ],
      'payments': payments,
    };
