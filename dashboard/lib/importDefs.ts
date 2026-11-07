// تعريف نماذج الاستيراد: الأعمدة بالعربية ↔ مفاتيح الخادم، مع مثال وشرح لكل عمود

export interface Column {
  key: string;
  header: string;
  required?: boolean;
  example: string | number;
  example2?: string | number;
  hint: string;
}

export interface ImportDef {
  entity: string;
  title: string;
  description: string;
  order: number; // ترتيب الاستيراد المقترح
  columns: Column[];
}

const ACTIVE: Column = { key: 'isActive', header: 'نشط', example: 'نعم', example2: 'نعم', hint: 'نعم أو لا (الافتراضي: نعم)' };

export const IMPORTS: ImportDef[] = [
  {
    entity: 'branches',
    title: 'الفروع',
    description: 'الفرع الموجود بنفس الاسم يُحدَّث. العنوان التفصيلي مطلوب في فاتورة ZATCA.',
    order: 1,
    columns: [
      { key: 'name', header: 'اسم الفرع', required: true, example: 'فرع العليا', example2: 'فرع النخيل', hint: 'فريد لكل فرع' },
      { key: 'nameEn', header: 'الاسم بالإنجليزية', example: 'Olaya', example2: 'Nakheel', hint: '' },
      { key: 'city', header: 'المدينة', example: 'الرياض', example2: 'الرياض', hint: '' },
      { key: 'district', header: 'الحي', example: 'العليا', example2: 'النخيل', hint: 'مطلوب لـ ZATCA' },
      { key: 'street', header: 'الشارع', example: 'طريق الملك فهد', example2: 'شارع الأمير تركي', hint: 'مطلوب لـ ZATCA' },
      { key: 'buildingNumber', header: 'رقم المبنى', example: '1234', example2: '5678', hint: '4 أرقام' },
      { key: 'postalCode', header: 'الرمز البريدي', example: '12211', example2: '12382', hint: '5 أرقام' },
      { key: 'address', header: 'العنوان المختصر', example: 'العليا، الرياض', example2: '', hint: 'يظهر في رأس الفاتورة' },
      ACTIVE,
    ],
  },
  {
    entity: 'categories',
    title: 'التصنيفات',
    description: 'التصنيف الموجود بنفس الاسم يُحدَّث.',
    order: 2,
    columns: [
      { key: 'name', header: 'اسم التصنيف', required: true, example: 'برجر', example2: 'مشروبات', hint: '' },
      { key: 'nameEn', header: 'الاسم بالإنجليزية', example: 'Burgers', example2: 'Drinks', hint: '' },
      { key: 'sortOrder', header: 'الترتيب', example: 1, example2: 2, hint: 'رقم: الأصغر يظهر أولًا' },
      { key: 'color', header: 'اللون', example: '#DC2626', example2: '#2563EB', hint: 'اختياري بصيغة #RRGGBB' },
      ACTIVE,
    ],
  },
  {
    entity: 'modifiers',
    title: 'الإضافات',
    description: 'كل سطر = خيار واحد. الخيارات بنفس اسم المجموعة تُجمع في مجموعة واحدة.',
    order: 3,
    columns: [
      { key: 'group', header: 'اسم المجموعة', required: true, example: 'الحجم', example2: 'الحجم', hint: 'مثل: الحجم، الصوص، بدون' },
      { key: 'groupEn', header: 'المجموعة بالإنجليزية', example: 'Size', example2: 'Size', hint: '' },
      { key: 'minSelect', header: 'أقل اختيار', example: 1, example2: 1, hint: '0 = اختياري، 1 = إلزامي' },
      { key: 'maxSelect', header: 'أكثر اختيار', example: 1, example2: 1, hint: 'عدد الخيارات المسموح بها معًا' },
      { key: 'option', header: 'اسم الخيار', required: true, example: 'عادي', example2: 'كبير', hint: '' },
      { key: 'optionEn', header: 'الخيار بالإنجليزية', example: 'Regular', example2: 'Large', hint: '' },
      { key: 'price', header: 'السعر الإضافي', example: 0, example2: 5, hint: 'بالريال شامل الضريبة' },
      ACTIVE,
    ],
  },
  {
    entity: 'products',
    title: 'المنتجات',
    description: 'يُطابق المنتج الموجود بالـ SKU إن وُجد، وإلا بالاسم. التصنيف غير الموجود يُنشأ تلقائيًا. الصور تُضاف من صفحة المنتجات.',
    order: 4,
    columns: [
      { key: 'name', header: 'اسم المنتج', required: true, example: 'برجر لحم', example2: 'بيبسي', hint: '' },
      { key: 'nameEn', header: 'الاسم بالإنجليزية', example: 'Beef Burger', example2: 'Pepsi', hint: '' },
      { key: 'category', header: 'التصنيف', required: true, example: 'برجر', example2: 'مشروبات', hint: 'اسم التصنيف كما هو' },
      { key: 'price', header: 'السعر', required: true, example: 28, example2: 5, hint: 'بالريال شامل الضريبة' },
      { key: 'sku', header: 'SKU', example: 'B001', example2: 'D001', hint: 'رمز فريد (اختياري)' },
      { key: 'kitchenStation', header: 'قسم المطبخ', example: 'مشويات', example2: 'مشروبات', hint: 'لتوجيه الطلب للطابعة/الشاشة' },
      { key: 'modifierGroups', header: 'مجموعات الإضافات', example: '', example2: 'الحجم', hint: 'أسماء مفصولة بـ | مثل: الحجم | الصوص' },
      { key: 'description', header: 'الوصف', example: '', example2: '', hint: '' },
      { key: 'sortOrder', header: 'الترتيب', example: 1, example2: 1, hint: '' },
      ACTIVE,
    ],
  },
  {
    entity: 'inventoryItems',
    title: 'أصناف المخزون',
    description: 'يُطابق الصنف بالـ SKU إن وُجد وإلا بالاسم. الأرصدة الافتتاحية تُدخل بعدها من "حركات المخزون ← رصيد افتتاحي".',
    order: 5,
    columns: [
      { key: 'name', header: 'اسم الصنف', required: true, example: 'صدر دجاج', example2: 'خبز برجر', hint: '' },
      { key: 'nameEn', header: 'بالإنجليزية', example: 'Chicken breast', example2: 'Burger bun', hint: '' },
      { key: 'sku', header: 'SKU', example: 'RM-001', example2: 'RM-002', hint: 'اختياري — اجعل الخلية نصًا' },
      { key: 'type', header: 'النوع', example: 'خام', example2: 'خام', hint: 'خام أو مُحضّر' },
      { key: 'group', header: 'التصنيف', example: 'لحوم', example2: 'مخبوزات', hint: 'يُنشأ التصنيف تلقائيًا إن لم يكن موجودًا' },
      { key: 'baseUnit', header: 'الوحدة الأساسية', required: true, example: 'جم', example2: 'حبة', hint: 'وحدة التخزين والوصفات: جم، مل، حبة' },
      { key: 'purchaseUnit', header: 'وحدة الشراء', example: 'كرتون', example2: 'كيس', hint: 'اختياري' },
      { key: 'purchaseFactor', header: 'معامل التحويل', example: 10000, example2: 24, hint: 'كم وحدة أساسية في وحدة الشراء' },
      { key: 'reorderLevel', header: 'حد إعادة الطلب', example: 5000, example2: 48, hint: 'بالوحدة الأساسية' },
      ACTIVE,
    ],
  },
  {
    entity: 'suppliers',
    title: 'الموردون',
    description: 'المورد الموجود بنفس الاسم يُحدَّث.',
    order: 6,
    columns: [
      { key: 'name', header: 'اسم المورد', required: true, example: 'شركة الدواجن الوطنية', example2: 'مخابز الريف', hint: '' },
      { key: 'vatNumber', header: 'الرقم الضريبي', example: '300000000000003', example2: '', hint: 'اجعل الخلية نصًا' },
      { key: 'crNumber', header: 'السجل التجاري', example: '', example2: '', hint: '' },
      { key: 'phone', header: 'الجوال', example: '0500000000', example2: '', hint: 'اجعل الخلية نصًا' },
      { key: 'email', header: 'البريد', example: '', example2: '', hint: '' },
      { key: 'address', header: 'العنوان', example: 'الرياض', example2: '', hint: '' },
      { key: 'paymentTermsDays', header: 'مدة السداد (أيام)', example: 30, example2: 0, hint: '0 = نقدًا' },
      ACTIVE,
    ],
  },
  {
    entity: 'roles',
    title: 'الأدوار',
    description: 'الصلاحيات مفصولة بـ | وتُكتب بالاسم العربي (من ورقة الصلاحيات في النموذج) أو "الكل".',
    order: 7,
    columns: [
      { key: 'name', header: 'اسم الدور', required: true, example: 'كاشير', example2: 'مدير فرع', hint: '' },
      {
        key: 'permissions', header: 'الصلاحيات', required: true,
        example: 'إنشاء طلبات | استلام الدفع | فتح وردية | إغلاق وردية',
        example2: 'الكل', hint: 'انظر ورقة "الصلاحيات"',
      },
    ],
  },
  {
    entity: 'users',
    title: 'الموظفون',
    description: 'يُطابق الموظف بالبريد إن وُجد، وإلا بالاسم. استورد الفروع والأدوار قبلهم.',
    order: 8,
    columns: [
      { key: 'name', header: 'اسم الموظف', required: true, example: 'أحمد محمد', example2: 'سارة علي', hint: '' },
      { key: 'role', header: 'الدور', required: true, example: 'كاشير', example2: 'مدير فرع', hint: 'اسم الدور كما هو' },
      { key: 'branches', header: 'الفروع', required: true, example: 'فرع العليا', example2: 'الكل', hint: 'أسماء مفصولة بـ | أو "الكل"' },
      { key: 'pin', header: 'PIN', example: '1234', example2: '9876', hint: '4–6 أرقام فريدة — اجعل الخلية نصًا' },
      { key: 'email', header: 'البريد', example: '', example2: 'sara@example.com', hint: 'للدخول إلى لوحة التحكم' },
      { key: 'password', header: 'كلمة المرور', example: '', example2: 'Change-me1', hint: '6 أحرف على الأقل' },
      ACTIVE,
    ],
  },
];
