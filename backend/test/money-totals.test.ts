/** فحص أرقام الطلب القادم من الجهاز: كل الفلوس بالهللة والمجاميع تتطابق (بلا قاعدة بيانات) */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateTotals } from '../src/sync/sync.service';

// مولّد عشوائي ثابت البذرة حتى يتكرر الفشل إن حدث
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

/** طلب متسق كما يبنيه الجهاز: الأسعار شاملة الضريبة، الضريبة 15% من الأصل */
function makeOrder(r: () => number, status = 'PAID') {
  const n = 1 + Math.floor(r() * 8);
  const items = Array.from({ length: n }, () => ({ lineTotal: 1 + Math.floor(r() * 20000) }));
  const gross = items.reduce((s, i) => s + i.lineTotal, 0);
  const discount = Math.floor(r() * gross * 0.5);
  const subtotal = gross - discount;
  const vatAmount = Math.round((subtotal * 15) / 100);
  const total = subtotal + vatAmount;
  const payments = [{ amount: total }];
  return { items, discount, subtotal, vatAmount, total, status, payments } as any;
}

describe('فحص مجاميع الطلب', () => {
  it('2000 طلب عشوائي متسق: كلها مقبولة', () => {
    const r = rng(42);
    for (let i = 0; i < 2000; i++) {
      const o = makeOrder(r);
      assert.equal(validateTotals(o), null, JSON.stringify(o));
    }
  });

  it('أي تغيير بهللة واحدة في المجموع أو الضريبة أو الصافي: مرفوض', () => {
    const r = rng(7);
    for (let i = 0; i < 500; i++) {
      for (const k of ['total', 'vatAmount', 'subtotal'] as const) {
        for (const d of [1, -1]) {
          const o = makeOrder(r);
          o[k] += d;
          assert.notEqual(validateTotals(o), null, `${k} ${d}`);
        }
      }
    }
  });

  it('الخصم لا يطابق الصافي: مرفوض', () => {
    const o = makeOrder(rng(1));
    o.discount += 1;
    assert.match(validateTotals(o)!, /subtotal mismatch/);
  });

  it('الدفع أقل من الإجمالي بهللة: مرفوض، وبالضبط أو أكثر (دفعة واحدة): مقبول', () => {
    const o = makeOrder(rng(3));
    o.payments = [{ amount: o.total - 1 }];
    assert.match(validateTotals(o)!, /underpaid/);
    o.payments = [{ amount: o.total }];
    assert.equal(validateTotals(o), null);
    o.payments = [{ amount: o.total + 500 }];
    assert.equal(validateTotals(o), null);
  });

  it('دفع مختلط: المجموع يساوي الإجمالي بالضبط، والزيادة أو النقص مرفوض', () => {
    const o = makeOrder(rng(5));
    const a = Math.floor(o.total / 3);
    o.payments = [{ amount: a }, { amount: o.total - a }];
    assert.equal(validateTotals(o), null);
    o.payments = [{ amount: a }, { amount: o.total - a + 1 }];
    assert.match(validateTotals(o)!, /split payments/);
    o.payments = [{ amount: a }, { amount: o.total - a - 1 }];
    assert.match(validateTotals(o)!, /underpaid/);
  });

  it('حالات حدّية: 0.01 ريال وكمية كبيرة وخصم كامل', () => {
    const one = { items: [{ lineTotal: 1 }], discount: 0, subtotal: 1, vatAmount: 0, total: 1, status: 'PAID', payments: [{ amount: 1 }] } as any;
    assert.equal(validateTotals(one), null);
    const big = { items: [{ lineTotal: 99_999_999 }], discount: 0, subtotal: 99_999_999, vatAmount: 15_000_000, total: 114_999_999, status: 'PAID', payments: [{ amount: 114_999_999 }] } as any;
    assert.equal(validateTotals(big), null);
    const free = { items: [{ lineTotal: 1500 }], discount: 1500, subtotal: 0, vatAmount: 0, total: 0, status: 'PAID', payments: [{ amount: 0 }] } as any;
    assert.equal(validateTotals(free), null);
  });

  it('طلب غير مدفوع (مثل OPEN) لا يُفحص دفعه', () => {
    const o = makeOrder(rng(9), 'OPEN');
    o.payments = [];
    assert.equal(validateTotals(o), null);
  });
});
