/** التجزئة: قاعدة سعر القياس وقراءة الباركود وملصقات الموازين (بلا قاعدة بيانات) */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  LabelFormat, labelFormatError, measuredLineError, measuredPrice, normalizeBarcode, parseScaleLabel, ublQuantity, MAX_MEASURE_MILLI,
} from '../src/retail/measure';

// نفس الحالات يختبرها الكاشير (cashier_app/test/retail_measure_test.dart)
const V = JSON.parse(readFileSync(join(__dirname, '..', '..', 'shared', 'retail-vectors.json'), 'utf8'));

describe('سعر الجزء المقيس', () => {
  for (const c of V.measuredPrice) {
    it(`${c.unitPrice} × ${c.milli}/1000 = ${c.expected} (${c.source})`, () => {
      assert.equal(measuredPrice(c.unitPrice, c.milli), c.expected);
    });
  }
  it('أعداد صحيحة دائمًا، ولا تجاوز للدقة في أكبر قيمة ممكنة', () => {
    const big = measuredPrice(99_999_999, MAX_MEASURE_MILLI);
    assert.ok(Number.isSafeInteger(big));
    assert.equal(big, Math.floor((99_999_999 * MAX_MEASURE_MILLI + 500) / 1000));
  });
});

describe('الباركود', () => {
  for (const c of V.barcodes) {
    it(`${JSON.stringify(c.raw)} ← ${c.valid ? c.normalized : 'مرفوض'} (${c.source})`, () => {
      assert.equal(normalizeBarcode(c.raw), c.valid ? c.normalized : null);
    });
  }
});

describe('ملصقات الموازين', () => {
  const formats: LabelFormat[] = V.labelFormats;
  it('صيغ الاختبار نفسها سليمة', () => {
    for (const f of formats) assert.equal(labelFormatError(f), null, f.id);
  });
  for (const c of V.labels) {
    it(`${c.code}${c.source ? ` (${c.source})` : ''}`, () => {
      const got = parseScaleLabel(c.code, formats);
      if (c.expected === null) return assert.equal(got, null);
      assert.deepEqual(got, c.expected);
    });
  }
  for (const c of V.invalidFormats) {
    it(`صيغة مرفوضة: ${c.source}`, () => assert.notEqual(labelFormatError(c.format), null));
  }
  it('صيغة غير سليمة لا تُستخدم في القراءة حتى لو طابقت البادئة', () => {
    const bad = { ...V.invalidFormats[0].format, id: 'bad' };
    assert.equal(parseScaleLabel('2230154002171', [bad]), null);
  });
  it('بلا صيغ: لا شيء ملصق ميزان', () => assert.equal(parseScaleLabel('2230154002171', []), null));
});

describe('سطر القياس في الطلب', () => {
  const ok = { quantity: 1, unitPrice: 237, measureMilli: 365, measureUnit: 'KG', measureUnitPrice: 650 };
  it('السطر العادي لا يُفحص بشيء جديد (منتج المطاعم كما هو)', () => {
    assert.equal(measuredLineError({ quantity: 3, unitPrice: 1900 }), null);
    assert.equal(measuredLineError({ quantity: 2, unitPrice: 1900, measureMilli: null, measureUnit: null, measureUnitPrice: null }), null);
  });
  it('سطر وزن صحيح يُقبل', () => assert.equal(measuredLineError(ok), null));
  it('سعر لا يطابق الوزن × سعر الكيلو يُرفض', () => {
    assert.match(measuredLineError({ ...ok, unitPrice: 238 }) ?? '', /mismatch/);
  });
  it('حقل قياس ناقص يُرفض', () => {
    assert.notEqual(measuredLineError({ ...ok, measureUnitPrice: null }), null);
    assert.notEqual(measuredLineError({ ...ok, measureUnit: null }), null);
    assert.notEqual(measuredLineError({ quantity: 1, unitPrice: 237, measureMilli: 365 }), null);
  });
  it('وحدة غير معروفة أو قياس خارج المدى يُرفض', () => {
    assert.notEqual(measuredLineError({ ...ok, measureUnit: 'LB' }), null);
    assert.notEqual(measuredLineError({ ...ok, measureMilli: 0, unitPrice: 0 }), null);
    assert.notEqual(measuredLineError({ ...ok, measureMilli: MAX_MEASURE_MILLI + 1 }), null);
    assert.notEqual(measuredLineError({ ...ok, measureMilli: 36.5 }), null);
  });
  it('كمية غير 1 في سطر القياس تُرفض (كل ملصق سطر مستقل)', () => {
    assert.notEqual(measuredLineError({ ...ok, quantity: 2 }), null);
  });
  it('إضافة بسعر على سطر القياس تُرفض، والمجانية مقبولة', () => {
    assert.notEqual(measuredLineError({ ...ok, modifiers: [{ price: 100 }] }), null);
    assert.equal(measuredLineError({ ...ok, modifiers: [{ price: 0 }] }), null);
  });
});

describe('كمية الفاتورة الإلكترونية', () => {
  it('السطر العادي كما هو: الكمية بالحبات وبلا وحدة (يبقى PCE)', () => {
    assert.deepEqual(ublQuantity({ quantity: 3 }), { quantity: 3 });
    assert.deepEqual(ublQuantity({ quantity: 2, measureMilli: null, measureUnit: null }), { quantity: 2 });
  });
  it('سطر الوزن بالكيلو ووحدة KGM، واللتر والمتر', () => {
    assert.deepEqual(ublQuantity({ quantity: 1, measureMilli: 365, measureUnit: 'KG' }), { quantity: 0.365, unitCode: 'KGM' });
    assert.deepEqual(ublQuantity({ quantity: 1, measureMilli: 1750, measureUnit: 'L' }), { quantity: 1.75, unitCode: 'LTR' });
    assert.deepEqual(ublQuantity({ quantity: 1, measureMilli: 2500, measureUnit: 'M' }), { quantity: 2.5, unitCode: 'MTR' });
  });
});
