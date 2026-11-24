/** صيغة العدد والمعدود في العربية: 1، 2، 3–10 (جمع)، 11 فأكثر (تمييز منصوب). */
export function arCount(n: number, one: string, two: string, few: string, many: string): string {
  if (n === 1) return one;
  if (n === 2) return two;
  if (n >= 3 && n <= 10) return `${n} ${few}`;
  return `${n} ${many}`;
}

/** «يوم واحد»، «يومان»، «3 أيام»، «30 يومًا» */
export const arDays = (n: number) => arCount(n, 'يوم واحد', 'يومان', 'أيام', 'يومًا');
