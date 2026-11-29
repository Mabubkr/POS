/** أسباب حركات النقد في الدرج (الأكواد ثابتة، تُرحَّل لحساباتها لاحقًا) */
export const CASH_REASONS = {
  OUT: { BANK_DEPOSIT: 'إيداع بنكي', PETTY_EXPENSE: 'مصروف نثري', PETTY_PURCHASE: 'مشتريات نقدية للمخزون', SUPPLIER_PAYMENT: 'دفع لمورد', OTHER_OUT: 'إخراج آخر' },
  IN: { FLOAT_IN: 'إضافة فكة / عهدة', OTHER_IN: 'إدخال آخر' },
} as const;
export const ALL_CASH_REASONS = [...Object.keys(CASH_REASONS.OUT), ...Object.keys(CASH_REASONS.IN)];
export const cashReasonLabel = (r: string) =>
  (CASH_REASONS.OUT as Record<string, string>)[r] ?? (CASH_REASONS.IN as Record<string, string>)[r] ?? r;
