/**
 * الصلاحيات: مقسّمة حسب أقسام النظام، وكل صفحة في لوحة التحكم لها صلاحية.
 * "*" = كل الصلاحيات (المالك / المدير العام).
 */
export const PERMISSION_GROUPS: { group: string; items: [key: string, label: string][] }[] = [
  {
    group: 'الكاشير',
    items: [
      ['orders.create', 'إنشاء طلبات'],
      ['orders.pay', 'استلام الدفع'],
      ['orders.discount', 'منح خصم'],
      ['orders.void', 'إلغاء طلب'],
      ['orders.refund', 'مرتجع من طلب مدفوع'],
      ['shift.open', 'فتح وردية'],
      ['shift.close', 'إغلاق وردية'],
      ['shift.cash', 'إدخال وإخراج نقد من الدرج (إيداع، مصروف نثري)'],
      ['reports.x', 'تقرير الوردية في الكاشير'],
    ],
  },
  {
    group: 'المبيعات والمنيو',
    items: [
      ['reports.view', 'التقارير'],
      ['insights.view', 'التحليلات الذكية'],
      ['franchise.fees', 'مستحقات الامتياز (رسوم الامتياز والدعاية)'],
      ['periods.close', 'إقفال الأشهر ومتابعة مزامنة الفروع'],
      ['shifts.recount', 'تصحيح النقد المعدود لوردية مغلقة'],
      ['menu.products', 'المنتجات (الأسعار والصور)'],
      ['menu.categories', 'التصنيفات'],
      ['menu.modifiers', 'الإضافات'],
      ['menu.channels', 'قنوات البيع ومزودو التوصيل وأسعارهم'],
      ['promotions.manage', 'العروض (خصومات تلقائية على أصناف أو مقاسات)'],
      ['recipes.manage', 'وصفات المنيو'],
    ],
  },
  {
    group: 'المخزون والمشتريات',
    items: [
      ['inventory.items', 'أصناف المخزون'],
      ['inventory.purchases', 'المشتريات والمرتجعات (إنشاء وتعديل المسودات)'],
      ['inventory.suppliers', 'الموردون وكشوف الحساب'],
      ['inventory.payments', 'تسجيل سداد الموردين'],
      ['inventory.stock', 'حركات المخزون (جرد، هالك، تحويل، افتتاحي)'],
      ['inventory.production', 'التصنيع: تخطيط أوامر الإنتاج وإكمالها'],
      ['inventory.post', 'ترحيل المستندات (اعتماد المشتريات والمرتجعات والحركات)'],
      ['inventory.reports', 'تقارير المخزون والقيود المحاسبية'],
    ],
  },
  {
    group: 'التوريد للفروع',
    items: [
      ['supply.request', 'طلب توريد للفرع من المستودع'],
      ['supply.review', 'مراجعة طلبات التوريد وتسعيرها (المبيعات)'],
      ['supply.approve', 'اعتماد طلبات التوريد (المالية)'],
      ['supply.issue', 'صرف طلبات التوريد (المستودع)'],
      ['supply.receive', 'استلام التوريد في الفرع'],
      ['supply.settings', 'إعدادات التوريد: مستويات الفروع وقوائم أسعار الامتياز ومراحل الاعتماد'],
    ],
  },
  {
    group: 'الأسطول',
    items: [
      ['fleet.manage', 'الأسطول: المركبات والسائقون ووثائقهم، رحلات الاستلام بسيارات الفرع أو الامتياز، وتكاليف الرحلات'],
    ],
  },
  {
    group: 'الإدارة',
    items: [
      ['org.branches', 'الفروع والأجهزة والطاولات'],
      ['org.users', 'الموظفون والصلاحيات'],
      ['zatca.view', 'الفوترة الإلكترونية (عرض)'],
      ['zatca.manage', 'الفوترة الإلكترونية (الإعداد وربط الأجهزة)'],
      ['import.data', 'استيراد البيانات'],
      ['org.settings', 'بيانات المنشأة والشعار'],
      ['customers.manage', 'العملاء ونقاط الولاء'],
      ['audit.view', 'سجل التدقيق (من غيّر ماذا ومتى)'],
    ],
  },
];

/** كل الصلاحيات بأسمائها (مفتاح ← اسم) */
export const PERMISSIONS: Record<string, string> = Object.fromEntries(PERMISSION_GROUPS.flatMap((g) => g.items));

/** الصلاحيات القديمة (قبل التفصيل) وما تعادله — للأدوار والجلسات القائمة */
const LEGACY: Record<string, string[]> = {
  'menu.manage': ['menu.products', 'menu.categories', 'menu.modifiers', 'menu.channels', 'recipes.manage', 'promotions.manage'],
  'org.manage': ['org.branches', 'org.users', 'org.settings', 'zatca.view', 'zatca.manage', 'import.data'],
  'inventory.manage': [
    'inventory.items', 'inventory.purchases', 'inventory.suppliers', 'inventory.payments',
    'inventory.stock', 'inventory.post', 'inventory.reports', 'recipes.manage', 'inventory.production',
  ],
};

/** يحوّل المفاتيح القديمة إلى الجديدة ويزيل غير المعروف */
export function normalizePermissions(perms: string[]): string[] {
  if (perms.includes('*')) return ['*'];
  const out = new Set<string>();
  for (const p of perms) {
    if (LEGACY[p]) LEGACY[p].forEach((x) => out.add(x));
    else if (PERMISSIONS[p]) out.add(p);
  }
  return [...out];
}

export const hasLegacy = (perms: string[]) => perms.some((p) => p in LEGACY);

/** هل يملك أيًّا من الصلاحيات المطلوبة؟ */
export function can(perms: string[], anyOf: string[]): boolean {
  if (!anyOf.length || perms.includes('*')) return true;
  const effective = normalizePermissions(perms);
  return anyOf.some((p) => effective.includes(p));
}
