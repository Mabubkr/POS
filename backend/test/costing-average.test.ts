/** المتوسط المرجّح المتحرك: أمثلة محسوبة يدويًا + اختبار خصائص على آلاف الحركات العشوائية (بلا قاعدة بيانات) */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Fx } from '../src/inventory/fx';
import { adjustTo, avgCost, issueAtAverage, issueAtCost, receive, type Applied, type Level } from '../src/inventory/costing';

const L = (q: number, v: number, last = 0): Level => ({ quantity: Fx.of(q), value: Fx.of(v), lastCost: Fx.of(last) });
const eq = (a: Fx, b: number | string, msg?: string) => assert.equal(a.cmp(Fx.of(b)), 0, `${msg ?? ''} ${a.toFixed(6)} != ${b}`);
const near = (a: Fx, b: Fx, tol = '0.0005', msg?: string) => assert.ok(a.sub(b).abs().cmp(Fx.of(tol)) <= 0, `${msg ?? ''} ${a.toFixed(6)} vs ${b.toFixed(6)}`);

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

describe('المتوسط المرجّح المتحرك: أمثلة', () => {
  it('شراء 10 بـ10.00 ثم 10 بـ20.00: المتوسط 15.00', () => {
    const a = receive(L(0, 0), Fx.of(10), Fx.of(1000));
    const b = receive(a.after, Fx.of(10), Fx.of(2000));
    eq(b.after.quantity, 20);
    eq(b.after.value, 30000);
    eq(avgCost(b.after), 1500);
  });

  it('الصرف بالمتوسط يقيّم بـ15.00 ولا يغيّر المتوسط', () => {
    const lv = L(20, 30000, 2000);
    const r = issueAtAverage(lv, Fx.of(5));
    eq(r.value, -7500);
    eq(r.after.value, 22500);
    eq(avgCost(r.after), 1500);
    eq(r.variance, 0);
  });

  it('صرف كامل الرصيد: القيمة تصفّر تمامًا بلا بواقي', () => {
    const lv = L(3, 1000); // 333.333… للوحدة
    const r = issueAtAverage(lv, Fx.of(3));
    eq(r.after.value, 0);
    eq(r.value, -1000);
  });

  it('بيع قبل الاستلام: الرصيد يسالب بآخر تكلفة، وأول وارد يعيد تقييم العجز والفرق إلى فروق التكلفة', () => {
    const sold = issueAtAverage(L(0, 0, 1000), Fx.of(5));
    eq(sold.after.quantity, -5);
    eq(sold.after.value, -5000);
    const rec = receive(sold.after, Fx.of(10), Fx.of(2000));
    eq(rec.after.quantity, 5);
    eq(rec.after.value, 10000); // 5 متبقية × 20.00
    eq(rec.variance, 5000); // (−5000 + 20000) − 10000
    // الطرف المقابل = القيمة + الفروق = كمية الوارد × تكلفته
    eq(rec.value.add(rec.variance), 20000);
  });

  it('مرتجع مشتريات بتكلفة الفاتورة: يخصم الأصلية، والمتوسط الأقل يذهب فرقه لفروق الأسعار', () => {
    const lv = L(10, 10000, 1000);
    const r = issueAtCost(lv, Fx.of(4), Fx.of(1200));
    eq(r.after.quantity, 6);
    eq(r.value.add(r.variance), -4800); // ما يردّه المورد = الكمية × تكلفة الفاتورة
  });

  it('مرتجع أكبر من الرصيد مرفوض', () => {
    assert.throws(() => issueAtCost(L(2, 2000), Fx.of(3), Fx.of(1000)), /الرصيد المتاح/);
  });

  it('الكميات غير الموجبة مرفوضة', () => {
    assert.throws(() => receive(L(0, 0), Fx.of(0), Fx.of(100)));
    assert.throws(() => issueAtAverage(L(5, 500), Fx.of(-1)));
  });

  it('جرد: زيادة تدخل بالمتوسط الحالي، ونقص يخرج بالمتوسط، وتطابق لا يُنتج حركة', () => {
    const lv = L(10, 15000, 1500);
    eq(adjustTo(lv, Fx.of(12))!.after.value, 18000);
    eq(adjustTo(lv, Fx.of(8))!.after.value, 12000);
    assert.equal(adjustTo(lv, Fx.of(10)), null);
  });
});

describe('المتوسط المرجّح المتحرك: خصائص عشوائية', () => {
  it('5000 حركة: القيمة بعد = قبل + التغيّر، والطرف المقابل صحيح، والرصيد الموجب لا ينزل قيمته تحت الصفر', () => {
    const r = rng(2026);
    let lv = L(0, 0);
    let checked = 0;
    for (let i = 0; i < 5000; i++) {
      const roll = r();
      const qty = Fx.of(1 + Math.floor(r() * 50));
      const cost = Fx.of(50 + Math.floor(r() * 5000));
      let a: Applied;
      let counterpart: Fx | null = null;
      if (roll < 0.45) {
        a = receive(lv, qty, cost);
        counterpart = qty.mul(cost); // ما يدفع للمورد
      } else if (roll < 0.85) {
        a = issueAtAverage(lv, qty);
      } else if (roll < 0.93 && lv.quantity.cmp(qty) >= 0 && lv.quantity.isPos()) {
        a = issueAtCost(lv, qty, cost);
        counterpart = qty.mul(cost).neg();
      } else {
        const counted = Fx.of(Math.floor(r() * 80));
        const x = adjustTo(lv, counted);
        if (!x) continue;
        a = x;
      }
      // قيمة بعد = قيمة قبل + التغيّر (بلا تسرّب هللات)
      near(a.after.value, lv.value.add(a.value), '0.000001', `حركة ${i} قيمة`);
      // الطرف المقابل = القيمة + فروق التكلفة
      if (counterpart) near(a.value.add(a.variance), counterpart, '0.000001', `حركة ${i} طرف مقابل`);
      // الكمية بعد = قبل + الحركة
      near(a.after.quantity, lv.quantity.add(a.quantity), '0.000001', `حركة ${i} كمية`);
      // الرصيد الموجب: قيمة غير سالبة
      if (a.after.quantity.isPos()) assert.ok(!a.after.value.isNeg(), `قيمة سالبة لرصيد موجب عند ${i}: ${a.after.value.toFixed(4)}`);
      // رصيد صفر: قيمة صفر
      if (a.after.quantity.isZero()) eq(a.after.value, 0, `رصيد صفر بقيمة عند ${i}`);
      lv = a.after;
      checked++;
    }
    assert.ok(checked > 4000);
  });

  it('الصرف بالمتوسط لا يغيّر المتوسط (ما دام الرصيد موجبًا بعده)', () => {
    const r = rng(99);
    for (let i = 0; i < 2000; i++) {
      const q = 5 + Math.floor(r() * 100);
      const lv = L(q, Math.floor(r() * 500000) + 100);
      const out = Fx.of(1 + Math.floor(r() * (q - 1)));
      const a = issueAtAverage(lv, out);
      near(avgCost(a.after), avgCost(lv), '0.0005', `متوسط تغيّر عند ${i}`);
    }
  });

  it('مجموع قيود أي حركة متوازن: القيمة + الفروق = الطرف المقابل', () => {
    const r = rng(5);
    for (let i = 0; i < 2000; i++) {
      const lv = L(Math.floor(r() * 40) - 10, Math.floor(r() * 100000) - 20000, 800);
      const qty = Fx.of(1 + Math.floor(r() * 30));
      const a = receive(lv, qty, Fx.of(100 + Math.floor(r() * 3000)));
      near(a.value.add(a.variance), qty.mul(a.unitCost), '0.000001', `وارد ${i}`);
    }
  });
});
