/** تسميات الدعم الفني المشتركة بين لوحة الشركة ولوحة المنصة: [النص، صنف الشارة] */
export const STATUS: Record<string, [string, string]> = {
  NEW: ['جديدة', 'b-warn'],
  OPEN: ['قيد المعالجة', 'b-wait'],
  WAITING: ['بانتظار ردك', 'b-warn'],
  RESOLVED: ['تم الحل', 'b-ok'],
  CLOSED: ['مغلقة', 'b-wait'],
};
/** في لوحة المنصة «بانتظار ردك» تعني بانتظار العميل */
export const PLATFORM_WAITING = 'بانتظار العميل';
export const CATEGORY: Record<string, string> = { QUESTION: 'سؤال', PROBLEM: 'مشكلة', REQUEST: 'طلب ميزة أو تعديل', BILLING: 'الاشتراك والفواتير' };
export const PRIORITY: Record<string, [string, string]> = {
  LOW: ['منخفضة', 'b-wait'], NORMAL: ['عادية', 'b-wait'], HIGH: ['مرتفعة', 'b-warn'], URGENT: ['عاجلة', 'b-err'],
};
