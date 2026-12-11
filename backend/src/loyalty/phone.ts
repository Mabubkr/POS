/** جوال سعودي بصيغة موحّدة 05XXXXXXXX (يقبل +966 و00966 و5XXXXXXXX ومسافات وشرطات). غير صالح ← null */
export function normalizePhone(raw?: string | null): string | null {
  if (!raw) return null;
  let d = raw.replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x660)).replace(/\D/g, '');
  if (d.startsWith('00966')) d = d.slice(5);
  else if (d.startsWith('966')) d = d.slice(3);
  if (d.length === 9 && d.startsWith('5')) d = `0${d}`;
  return /^05\d{8}$/.test(d) ? d : null;
}
