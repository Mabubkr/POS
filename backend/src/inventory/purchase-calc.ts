import { Fx, allocate } from './fx';

/**
 * حسابات فاتورة المشتريات (كل المبالغ بالهللة، قبل الضريبة ما لم يُذكر):
 *  صافي السطر      = round(الكمية × سعر الوحدة) − خصم السطر
 *  خصم الفاتورة    يُوزَّع على الأسطر بنسبة صافيها (مجموعه يساوي الخصم تمامًا)
 *  المصاريف الإضافية (شحن، تحميل) تُوزَّع بنفس النسبة وتدخل في التكلفة
 *  ضريبة السطر     = round((صافي السطر − نصيبه من الخصم) × النسبة)
 *  التكلفة الداخلة = صافي السطر − نصيبه من الخصم + نصيبه من المصاريف
 *  تكلفة الوحدة الأساسية = التكلفة الداخلة ÷ الكمية بالوحدة الأساسية
 *  ضريبة المشتريات لا تدخل في التكلفة (قابلة للاسترداد كضريبة مدخلات).
 */

/** أقصى مبلغ لسطر أو لفاتورة: 100 مليار هللة (مليار ريال) */
const MAX_AMOUNT = 1e11;

export interface LineIn {
  quantity: string | number;
  factor: string | number; // وحدات أساسية في الوحدة المُدخلة
  unitPrice: string | number; // هللة لكل وحدة مُدخلة
  lineDiscount?: number;
  taxRateBp?: number;
}

export interface LineOut {
  baseQty: Fx;
  lineNet: number;
  allocDiscount: number;
  allocCharges: number;
  vatAmount: number;
  landedCost: number;
  unitCost: Fx;
}

export function computeInvoice(
  lines: LineIn[],
  discount = 0,
  otherCharges = 0,
  chargesVat = 0,
): { lines: LineOut[]; subtotal: number; vatAmount: number; total: number } {
  if (!lines.length) throw new Error('الفاتورة بدون أسطر');
  const nets = lines.map((l, i) => {
    const q = Fx.of(l.quantity);
    if (!q.isPos()) throw new Error(`السطر ${i + 1}: الكمية يجب أن تكون موجبة`);
    if (Fx.of(l.factor).cmp(0) <= 0) throw new Error(`السطر ${i + 1}: معامل التحويل غير صحيح`);
    const net = q.mul(l.unitPrice).round() - (l.lineDiscount ?? 0);
    if (net < 0) throw new Error(`السطر ${i + 1}: الخصم أكبر من قيمة السطر`);
    // سقف معقول: أكبر من ذلك خطأ إدخال (وإلا فاض عمود الحساب في القاعدة وصار 500)
    if (!Number.isSafeInteger(net) || net > MAX_AMOUNT) throw new Error(`السطر ${i + 1}: القيمة كبيرة جدًا`);
    return net;
  });
  const subtotal = nets.reduce((a, b) => a + b, 0);
  if (discount < 0 || otherCharges < 0 || chargesVat < 0) throw new Error('القيم لا تكون سالبة');
  if (discount > subtotal) throw new Error('خصم الفاتورة أكبر من مجموع الأسطر');
  if (subtotal > MAX_AMOUNT || otherCharges > MAX_AMOUNT || chargesVat > MAX_AMOUNT) throw new Error('قيمة الفاتورة كبيرة جدًا');

  const discounts = allocate(discount, nets);
  const charges = allocate(otherCharges, nets);
  const out = lines.map((l, i) => {
    const baseQty = Fx.of(l.quantity).mul(l.factor);
    const taxable = nets[i] - discounts[i];
    const vatAmount = Fx.of(taxable).mul(l.taxRateBp ?? 1500).div(10000).round();
    const landedCost = taxable + charges[i];
    return {
      baseQty,
      lineNet: nets[i],
      allocDiscount: discounts[i],
      allocCharges: charges[i],
      vatAmount,
      landedCost,
      unitCost: Fx.of(landedCost).div(baseQty),
    };
  });
  const vatAmount = out.reduce((a, l) => a + l.vatAmount, 0) + chargesVat;
  return { lines: out, subtotal, vatAmount, total: subtotal - discount + otherCharges + vatAmount };
}

/**
 * مبالغ مرتجع سطر من فاتورة. إذا أرجعنا كل المتبقي من السطر نحسب بالباقي
 * (إجمالي السطر − ما أُرجع سابقًا) حتى تتطابق المجاميع مع الفاتورة بلا فروق تقريب.
 */
export function computeReturnLine(
  line: { baseQty: Fx; lineNet: number; allocDiscount: number; allocCharges: number; vatAmount: number; landedCost: number; returnedBaseQty: Fx },
  qty: Fx,
  previous: { supplierAmount: number; vatAmount: number; costValue: number },
) {
  const remaining = line.baseQty.sub(line.returnedBaseQty);
  if (!qty.isPos()) throw new Error('كمية المرتجع يجب أن تكون موجبة');
  if (qty.cmp(remaining) > 0) {
    throw new Error(`الكمية المرتجعة (${qty.toFixed(2)}) أكبر من المتبقي في الفاتورة (${remaining.toFixed(2)})`);
  }
  const lineSupplier = line.lineNet - line.allocDiscount; // ما دفعناه للمورد عن السطر قبل الضريبة
  if (qty.cmp(remaining) === 0) {
    return {
      supplierAmount: lineSupplier - previous.supplierAmount,
      vatAmount: line.vatAmount - previous.vatAmount,
      costValue: line.landedCost - previous.costValue,
    };
  }
  const ratio = (v: number) => Fx.of(v).mul(qty).div(line.baseQty).round();
  return { supplierAmount: ratio(lineSupplier), vatAmount: ratio(line.vatAmount), costValue: ratio(line.landedCost) };
}
