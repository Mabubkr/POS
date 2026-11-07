import { Fx } from './fx';

/**
 * محرك التكلفة — المتوسط المرجّح المتحرك (Moving Weighted Average) لكل صنف في كل فرع.
 * دوال خالصة بدون قاعدة بيانات حتى يمكن اختبارها بدقة.
 *
 * القواعد:
 * 1) الوارد بتكلفة معروفة (شراء، تصنيع، تحويل وارد، افتتاحي):
 *      القيمة الجديدة = القيمة السابقة + الكمية × التكلفة، والمتوسط = القيمة ÷ الكمية.
 * 2) الصادر بالمتوسط (بيع، هالك، تحويل صادر، مكونات تصنيع):
 *      يُقيَّم بالمتوسط الحالي. إذا أصبح الرصيد صفرًا تُصفّر القيمة بالكامل (لا بواقي تقريب).
 * 3) البيع مسموح حتى لو نفد الرصيد (لا نوقف الكاشير): يصبح الرصيد سالبًا بآخر متوسط معروف.
 *    عند أول وارد بعدها: الكمية المغطّاة للعجز تُعاد تقييمها بتكلفة الوارد، والفرق → فروق تكلفة.
 * 4) الصادر بتكلفة محددة (مرتجع مشتريات بتكلفة سطر الفاتورة):
 *      يُخصم بالتكلفة الأصلية، إلا إذا أدى ذلك لمتوسط سالب للمتبقي أو رصيد صفري بقيمة غير صفرية؛
 *      عندها يُخصم بما يحافظ على صحة المتوسط، ويُرحّل الفرق لحساب فروق الأسعار.
 */

export interface Level {
  quantity: Fx;
  value: Fx; // بالهللة
  lastCost: Fx; // آخر تكلفة وحدة واردة
}

export interface Applied {
  quantity: Fx; // بإشارتها
  unitCost: Fx;
  /** التغير الفعلي في قيمة المخزون (بإشارته). دائمًا: valueAfter = valueBefore + value */
  value: Fx;
  /**
   * المبلغ المرحّل لحساب فروق التكلفة: موجب = مدين (مصروف)، سالب = دائن (ربح).
   * الطرف المقابل للمستند (مورد، تكلفة مبيعات…) = value + variance دائمًا.
   */
  variance: Fx;
  after: Level;
}

export const avgCost = (l: Level): Fx =>
  l.quantity.isPos() ? l.value.div(l.quantity) : l.lastCost;

/** وارد بتكلفة وحدة معروفة */
export function receive(l: Level, qty: Fx, unitCost: Fx): Applied {
  if (!qty.isPos()) throw new Error('كمية الوارد يجب أن تكون موجبة');
  const value = qty.mul(unitCost);
  const qAfter = l.quantity.add(qty);
  const expected = l.value.add(value);
  let vAfter = expected;

  if (l.quantity.isNeg()) {
    // كان الرصيد سالبًا (بيع قبل الاستلام): الوحدات المغطّاة للعجز تُعاد تقييمها بتكلفة الوارد
    const oldAvg = l.value.div(l.quantity);
    vAfter = qAfter.isPos() ? qAfter.mul(unitCost) : qAfter.mul(oldAvg);
  }
  return {
    quantity: qty,
    unitCost,
    value: vAfter.sub(l.value),
    variance: expected.sub(vAfter),
    after: { quantity: qAfter, value: vAfter, lastCost: unitCost },
  };
}

/** صادر بمتوسط التكلفة الحالي */
export function issueAtAverage(l: Level, qty: Fx): Applied {
  if (!qty.isPos()) throw new Error('كمية الصادر يجب أن تكون موجبة');
  const cost = l.quantity.isPos() ? avgCost(l) : l.lastCost;
  const qAfter = l.quantity.sub(qty);
  // صرف كامل الرصيد: نأخذ القيمة كلها حتى لا تبقى بواقي تقريب
  const value = qAfter.isZero() ? l.value : qty.mul(cost);
  return {
    quantity: qty.neg(),
    unitCost: cost,
    value: value.neg(),
    variance: Fx.ZERO,
    after: { quantity: qAfter, value: l.value.sub(value), lastCost: l.lastCost },
  };
}

/** صادر بتكلفة محددة (مرتجع مشتريات بتكلفة سطر الفاتورة الأصلية) */
export function issueAtCost(l: Level, qty: Fx, unitCost: Fx): Applied {
  if (!qty.isPos()) throw new Error('الكمية يجب أن تكون موجبة');
  if (l.quantity.cmp(qty) < 0) {
    throw new Error(`الرصيد المتاح (${l.quantity.toFixed(2)}) أقل من الكمية المرتجعة (${qty.toFixed(2)})`);
  }
  const original = qty.mul(unitCost);
  const qAfter = l.quantity.sub(qty);
  let credit = original;
  if (qAfter.isZero()) {
    credit = l.value; // يخرج كل الرصيد: نخصم كامل القيمة
  } else if (l.value.sub(original).isNeg()) {
    credit = qty.mul(avgCost(l)); // التكلفة الأصلية تجعل المتبقي بقيمة سالبة: نخصم بالمتوسط
  }
  return {
    quantity: qty.neg(),
    unitCost: credit.div(qty),
    value: credit.neg(),
    // المورد يرد التكلفة الأصلية؛ الفرق مع ما خُصم من المخزون يذهب لفروق الأسعار
    // (credit < original ⇒ سالب ⇒ دائن فروق الأسعار)
    variance: credit.sub(original),
    after: { quantity: qAfter, value: l.value.sub(credit), lastCost: l.lastCost },
  };
}

/** جرد: ضبط الرصيد إلى الكمية المعدودة */
export function adjustTo(l: Level, counted: Fx): Applied | null {
  const diff = counted.sub(l.quantity);
  if (diff.isZero()) return null;
  if (diff.isPos()) {
    const cost = avgCost(l).isPos() ? avgCost(l) : l.lastCost;
    return receive(l, diff, cost);
  }
  return issueAtAverage(l, diff.abs());
}
