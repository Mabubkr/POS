// التجزئة: قاعدة سعر القياس وقراءة الباركود وملصقات الموازين.
// نفس الحالات يختبرها الخادم (backend/test/retail-measure.test.ts) من shared/retail-vectors.json
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pos_cashier/retail/measure.dart';

void main() {
  final v = jsonDecode(File('../shared/retail-vectors.json').readAsStringSync()) as Map<String, dynamic>;
  final formats = [for (final f in v['labelFormats'] as List) LabelFormat.fromJson(f as Map<String, dynamic>)];

  group('سعر الجزء المقيس', () {
    for (final c in (v['measuredPrice'] as List).cast<Map<String, dynamic>>()) {
      test('${c['unitPrice']} × ${c['milli']}/1000 = ${c['expected']} (${c['source']})', () {
        expect(measuredPrice(c['unitPrice'] as int, c['milli'] as int), c['expected']);
      });
    }
    test('أكبر قيمة ممكنة بلا تجاوز', () {
      expect(measuredPrice(99999999, maxMeasureMilli), (99999999 * maxMeasureMilli + 500) ~/ 1000);
    });
  });

  group('الباركود', () {
    for (final c in (v['barcodes'] as List).cast<Map<String, dynamic>>()) {
      test('${jsonEncode(c['raw'])} (${c['source']})', () {
        expect(normalizeBarcode(c['raw'] as String), c['valid'] == true ? c['normalized'] : null);
      });
    }
  });

  group('ملصقات الموازين', () {
    test('صيغ الاختبار نفسها سليمة', () {
      for (final f in formats) {
        expect(f.error, isNull, reason: f.id);
      }
    });
    for (final c in (v['labels'] as List).cast<Map<String, dynamic>>()) {
      test('${c['code']} ${c['source'] ?? ''}', () {
        final got = parseScaleLabel(c['code'] as String, formats);
        final e = c['expected'] as Map<String, dynamic>?;
        if (e == null) return expect(got, isNull);
        expect(got, isNotNull);
        expect(got!.formatId, e['formatId']);
        expect(got.identity, e['identity']);
        expect(got.valueKind, e['valueKind']);
        expect(got.milli, e['milli']);
        expect(got.price, e['price']);
      });
    }
    for (final c in (v['invalidFormats'] as List).cast<Map<String, dynamic>>()) {
      test('صيغة مرفوضة: ${c['source']}', () {
        final f = LabelFormat.fromJson({'id': 'x', ...(c['format'] as Map<String, dynamic>)});
        expect(f.error, isNotNull);
      });
    }
    test('بلا صيغ: لا شيء ملصق ميزان', () => expect(parseScaleLabel('2230154002171', const []), isNull));
  });

  group('كمية الفاتورة الإلكترونية', () {
    test('السطر العادي كما هو: الكمية بالحبات وبلا وحدة (PCE)', () {
      final q = ublQuantity({'quantity': 3});
      expect(q.quantity, 3);
      expect(q.unitCode, isNull);
    });
    test('سطر الوزن بالكيلو ووحدة KGM', () {
      final q = ublQuantity({'quantity': 1, 'measureMilli': 365, 'measureUnit': 'KG'});
      expect(q.quantity, 0.365);
      expect(q.unitCode, 'KGM');
    });
  });
}
