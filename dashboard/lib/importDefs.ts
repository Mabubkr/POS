// تعريف نماذج الاستيراد: الأعمدة بالعربية ↔ مفاتيح الخادم، مع مثال وشرح لكل عمود

export interface Column {
  key: string;
  header: string;
  required?: boolean;
  example: string | number;
  example2?: string | number;
  hint: string;
  /** أسماء الأعمدة نفسها في ملفات أنظمة أخرى (تصدير فودكس) — تُقرأ كما هي */
  aliases?: string[];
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
      { key: 'type', header: 'النوع', example: 'خام', example2: 'تغليف', hint: 'خام، تغليف، مُحضّر أو جاهز للبيع (الافتراضي: خام)' },
      { key: 'group', header: 'التصنيف', example: 'لحوم', example2: 'مخبوزات', hint: 'يُنشأ التصنيف تلقائيًا إن لم يكن موجودًا' },
      { key: 'baseUnit', header: 'الوحدة الأساسية', required: true, example: 'جم', example2: 'حبة', hint: 'وحدة التخزين والوصفات: جم، مل، حبة' },
      { key: 'purchaseUnit', header: 'وحدة الشراء', example: 'كرتون', example2: 'كيس', hint: 'اختياري' },
      { key: 'purchaseFactor', header: 'معامل التحويل', example: 10000, example2: 24, hint: 'كم وحدة أساسية في وحدة الشراء' },
      { key: 'storageUnit', header: 'وحدة التخزين', example: 'كجم', example2: '', hint: 'اختياري: وحدة الجرد وعرض الأرصدة (ويُستعمل لتحويل الكمية عند طلب التوريد)' },
      { key: 'storageFactor', header: 'معامل التخزين', example: 1000, example2: '', hint: 'كم وحدة أساسية في وحدة التخزين (مطلوب مع وحدة التخزين)' },
      { key: 'reorderLevel', header: 'حد إعادة الطلب', example: 5000, example2: 48, hint: 'بالوحدة الأساسية' },
      { key: 'shelfLifeDays', header: 'الصلاحية (أيام)', example: 3, example2: '', hint: 'اختياري: مدة الصلاحية من الاستلام، وتُقترح تاريخ الانتهاء عند الاستلام' },
      { key: 'supplyMode', header: 'مصدر التوريد', example: 'المستودع', example2: 'المورّد', hint: 'المستودع (يطلبه الفرع من المستودع) أو المورّد (يورّده المورّد مباشرة). الفارغ = لا تغيير' },
      ACTIVE,
    ],
  },
  {
    entity: 'recipes',
    title: 'الوصفات',
    description:
      'كل سطر = مكوّن واحد في وصفة منتج. المنتج والمكوّن بالاسم أو الـ SKU. المكوّن الموجود في وصفة المنتج يُحدَّث، والجديد يُضاف، ولا يُحذف ما لم يرد في الملف. ' +
      'نسبة الهدر تزيد المخصوم والمكلَّف (1000 جم بهدر 10% يخصم 1100 جم). البدائل بالترتيب: الأول يُستعمل إن لم يكفِ رصيد الأساسي في الفرع. استورد المنتجات وأصناف المخزون قبلها.',
    order: 6,
    columns: [
      { key: 'product', header: 'المنتج', required: true, example: 'برجر لحم', example2: 'برجر لحم', hint: 'اسم المنتج أو SKU (عند تكرار الاسم استخدم SKU)' },
      { key: 'item', header: 'المكوّن', required: true, example: 'خبز برجر', example2: 'لحم مفروم', hint: 'اسم صنف المخزون أو SKU' },
      { key: 'quantity', header: 'الكمية', example: 1, example2: 150, hint: 'بالوحدة الأساسية للمكوّن لكل طبق' },
      { key: 'lossPct', header: 'نسبة الهدر %', example: '', example2: 10, hint: 'اختياري. الفارغ = لا تغيير (0 لصنف جديد)' },
      { key: 'sub1', header: 'بديل 1', example: 'خبز برجر كبير', example2: '', hint: 'اختياري: يُستعمل أولًا إن نفد الأساسي' },
      { key: 'sub1Qty', header: 'كمية بديل 1', example: 1, example2: '', hint: 'الفارغ = نفس كمية الأساسي' },
      { key: 'sub2', header: 'بديل 2', example: '', example2: '', hint: 'اختياري' },
      { key: 'sub2Qty', header: 'كمية بديل 2', example: '', example2: '', hint: '' },
      { key: 'sub3', header: 'بديل 3', example: '', example2: '', hint: 'اختياري' },
      { key: 'sub3Qty', header: 'كمية بديل 3', example: '', example2: '', hint: '' },
    ],
  },
  {
    entity: 'parLevels',
    title: 'مستويات الفروع',
    description:
      'سطر لكل فرع وصنف: إذا نزل الرصيد (مع ما في الطريق) عن الحد الأدنى يُقترح طلب يكمّله للحد الأعلى. الكميات بالوحدة الأساسية. ' +
      'اترك الحدّين فارغين لحذف المستوى. للأصناف التي تُورَّد من المستودع فقط. استورد الفروع وأصناف المخزون قبلها.',
    order: 7,
    columns: [
      { key: 'branch', header: 'الفرع', required: true, aliases: ['Branch_reference'], example: 'فرع العليا', example2: 'فرع النخيل', hint: 'اسم الفرع كما هو' },
      { key: 'item', header: 'الصنف', required: true, example: 'لحم مفروم', example2: 'لحم مفروم', hint: 'اسم صنف المخزون أو SKU' },
      { key: 'minQty', header: 'الحد الأدنى', example: 2000, example2: 3000, hint: 'بالوحدة الأساسية' },
      { key: 'maxQty', header: 'الحد الأعلى', example: 8000, example2: 12000, hint: 'لا يقل عن الأدنى' },
    ],
  },
  {
    entity: 'suppliers',
    title: 'الموردون',
    description: 'المورد الموجود بنفس الاسم يُحدَّث.',
    order: 8,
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
    order: 9,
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
    order: 10,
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
  {
    entity: 'sales',
    title: 'المبيعات السابقة',
    description: 'مبيعات النظام السابق لتظهر في التقارير والمقارنات: سطر لكل صنف، والفاتورة تُجمع برقمها. ملف «تصدير الطلبات» من فودكس يُرفع كما هو (فاتورة بمجاميعها بلا أصناف). لا تُرسل للهيئة ولا تخصم مخزونًا. لا يُقبل يوم له مبيعات في النظام الجديد، وإعادة الملف لا تكرر.',
    order: 99,
    columns: [
      { key: 'invoice', header: 'رقم الفاتورة', required: true, aliases: ['Reference'], example: 'F-1001', example2: 'F-1001', hint: 'رقم الفاتورة في النظام السابق؛ أسطر الفاتورة الواحدة بنفس الرقم' },
      { key: 'branch', header: 'الفرع', required: true, example: 'فرع العليا', example2: 'فرع العليا', hint: 'اسم الفرع أو رمزه كما في النظام' },
      { key: 'createdAt', header: 'تاريخ ووقت الفاتورة', required: true, aliases: ['Created_at'], example: '2026-01-10 21:15', example2: '2026-01-10 21:15', hint: 'بتوقيت الفرع: 2026-01-10 21:15 أو 10/01/2026 21:15' },
      { key: 'businessDate', header: 'يوم العمل', aliases: ['Business_date'], example: '', example2: '', hint: 'اختياري؛ يُحسب من الوقت ووقت بداية اليوم' },
      { key: 'product', header: 'الصنف', example: 'لاتيه - كبير', example2: 'كيك الشوكولاتة', hint: 'الاسم كما في المنيو (والمقاس بعد شرطة)؛ غير الموجود يُنشأ مخفيًا في «أصناف النظام السابق»' },
      { key: 'sku', header: 'رمز الصنف', example: '', example2: 'CK-12', hint: 'اختياري؛ يُطابق قبل الاسم' },
      { key: 'quantity', header: 'الكمية', required: true, example: 2, example2: 1, hint: 'عدد صحيح' },
      { key: 'unitPrice', header: 'سعر الوحدة شامل الضريبة', example: 18, example2: 23, hint: 'بالريال' },
      { key: 'discount', header: 'الخصم', example: 1, example2: 0, hint: 'خصم السطر بالريال شامل الضريبة' },
      { key: 'taxRate', header: 'نسبة الضريبة', example: 15, example2: 15, hint: 'الافتراضي 15' },
      { key: 'type', header: 'نوع الطلب', aliases: ['Type'], example: 'سفري', example2: 'سفري', hint: 'محلي، سفري، توصيل، سيارة (الافتراضي سفري)' },
      { key: 'status', header: 'الحالة', aliases: ['Status'], example: 'مدفوعة', example2: 'مدفوعة', hint: 'مدفوعة أو ملغاة أو مرتجعة (الافتراضي مدفوعة)' },
      { key: 'originalInvoice', header: 'الفاتورة الأصلية للمرتجع', aliases: ['Original_order_reference'], example: '', example2: '', hint: 'للمرتجع: رقم فاتورة البيع' },
      { key: 'payment', header: 'طريقة الدفع', example: 'مدى', example2: 'مدى', hint: 'نقدي، مدى/شبكة/بطاقة، تطبيق — الفاتورة كلها بطريقة واحدة' },
      { key: 'customerPhone', header: 'جوال العميل', aliases: ['Customer_phone'], example: '', example2: '', hint: 'اختياري' },
      { key: 'branchName', header: 'اسم الفرع', aliases: ['Branch_name'], example: '', example2: '', hint: 'إن لم يطابق رمز الفرع' },
      { key: 'orderSubtotal', header: 'مجموع الفاتورة', aliases: ['Subtotal'], example: '', example2: '', hint: 'لملف بلا أصناف (تصدير الطلبات): مجموع الأصناف' },
      { key: 'orderDiscount', header: 'خصم الفاتورة', aliases: ['Discounts'], example: '', example2: '', hint: 'لملف بلا أصناف' },
      { key: 'orderTaxes', header: 'ضريبة الفاتورة', aliases: ['Total_taxes'], example: '', example2: '', hint: 'لملف بلا أصناف' },
      { key: 'orderCharges', header: 'رسوم الفاتورة', aliases: ['Total_charge'], example: '', example2: '', hint: 'لملف بلا أصناف' },
      { key: 'rounding', header: 'التقريب', aliases: ['Rounding'], example: '', example2: '', hint: 'لملف بلا أصناف' },
    ],
  },
];
