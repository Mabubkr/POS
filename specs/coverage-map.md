# خريطة تغطية الاختبارات في POS

تاريخ الجرد: 2026-12-09. الطريقة: مسح آلي لكل `@Controller` في `backend/src` ومطابقة مساراته بنصوص اختبارات `backend/test`. التقدير تقريبي (مطابقة نصية): مسار غير مذكور في اختبار يُحسب غير مغطى، وقد يكون مغطى بشكل غير مباشر. عدّلوا الأرقام لو لقيتم تغطية فعلية.

## الأرقام

| الطبقة | الموجود | الملاحظة |
|---|---|---|
| backend (node:test) | 48 ملف | 241 من 363 مسارًا ظاهرة في اختبار (حوالي 66%) |
| dashboard (Playwright) | 13 ملف | `crawl.spec.ts` يمر على كل الشاشات بثلاثة أدوار ويتأكد من غياب أخطاء الخادم، لكنه لا يتحقق من أي سلوك |
| cashier (flutter_test) | 22 ملف | المال والمزامنة وZATCA والعروض مغطاة؛ شاشات الطلب الكاملة محدودة |

## الفجوات مرتبة بالخطورة

### P0: فلوس وضريبة وقيود محاسبية
1. `inventory`: `POST supplier-payments` (دفعات الموردين، تنشئ قيودًا).
2. `inventory`: `purchase-returns` (إنشاء/ترحيل/حذف مرتجع مشتريات، يعكس مخزونًا وقيودًا).
3. `inventory`: `production/orders` (أوامر الإنتاج والإكمال، تستهلك مخزونًا وتنشئ تكلفة) و`modifier-recipes`.
4. `franchise-fees`: كل المسارات الخمسة (إصدار رسوم الامتياز وSAP وحذفها).
5. `zatca`: `documents`، `retry`، `run`، `settings`، `summary` (الإرسال وإعادة المحاولة؛ الجهاز مغطى والإدارة لا).
6. `admin/reports`: `sales` و`service-time`، و`insights` (`margin`, `channels`, `franchise`, `menu`, `benchmark`).

### P1: صلاحيات وعزل شركات وإعدادات تغيّر الحساب
7. `tenders` (طرق الدفع) و`channels/providers` و`channels/prices` و`menu/products/:id/branch-price` (تغيّر أسعار البيع).
8. `structure` (المناطق والامتياز) و`audit` و`support/access` (وصول الدعم).
9. `platform`: `plans` و`support` و`ops` و`demo` و`contact` (عزل المنصة عن الشركات).
10. ✅ `org`: `DELETE tables/:id`، `GET permissions`، `company/logo` — `admin-org-ops.test.ts` (T1–T7)؛ الثغرة: اسم طاولة مكرر 500 (`docs/bugs/2026-12-09-duplicate-table-name-500.md`).

### P2: واجهة ومحتوى
11. `menu-qr` و`menu-design` (13 مسارًا بدون أي اختبار؛ `GET /public/menu/:code` عام).
12. ✅ `import` (`branches`, `categories`, `modifiers`, `suppliers` + مصفوفة صلاحيات كل المسارات، وتحديث المنتجات والمخزون الجزئي) — `admin-import-basic.test.ts` (I1–I9)؛ ثغرات: `docs/bugs/2026-12-09-import-overwrites-and-plan-limit.md`. و`roles` و`users` — `admin-import-users.test.ts` (U1–U8)؛ ثغرات: `docs/bugs/2026-12-10-import-users-roles-reactivate-wipe.md`. حماية آخر مدير وكود الموظف: `admin-last-admin.test.ts` (G1–G6)؛ `docs/bugs/2026-12-10-last-admin-and-same-name-cashier.md`. و`recipes` و`parLevels` و`sales` — `admin-import-stock-sales.test.ts` (R1–R2, P1–P2, S1–S5)؛ `docs/bugs/2026-12-10-import-par-levels-scope-and-overflow.md`. ✅ استيراد Excel مكتمل.
13. صفحات الواجهة التي لا يذكرها أي اختبار سلوكي (تغطيها `crawl` فقط). ✅ الخلفية لـ`periods` و`days` (الورديات العابرة لبداية اليوم، إقفال الشهر، المتأخر، المرتجع بعد الإقفال، النطاق) — `days-periods.test.ts` (D1–D7, P1–P3)؛ `docs/bugs/2026-12-10-recount-month-lock-and-concurrent-close.md`. ✅ تصدير دفتر اليومية CSV (`journal-export.test.ts` E1–E8، و`dashboard/e2e/journal-export.spec.ts`)؛ `docs/bugs/2026-12-10-journal-line-entry-index.md`. ✅ `reports` (كل تقارير الكتالوج بتجميعاتها وفلاترها، اتساق الأرقام، النطاق) — `reports-matrix.test.ts` (M1–M5)؛ `docs/bugs/2026-12-10-report-dates-calendar-validation.md`. ✅ `promotions` الخلفية (عزل الشركات، الصلاحيات، المحصور بفرع، حواف المدخلات، الإحصاءات، التدقيق) — `promotions-matrix.test.ts` (P1–P12)؛ `docs/bugs/2026-12-10-promotions-edit-reactivates-and-blank-name.md`. ✅ `payment-methods` (واجهة: `payment-methods.spec.ts` T1–T6؛ خلفية: `tenders-edges.test.ts` T1–T6)؛ `docs/bugs/2026-12-10-tenders-partial-update-and-blank-name.md`. ✅ `inventory/suppliers` و`inventory/stock` (واجهة: `inventory-suppliers.spec.ts` S1–S5، `inventory-stock.spec.ts` K1–K7؛ خلفية: `inventory-edges.test.ts` I1–I5)؛ `docs/bugs/2026-12-10-inventory-blank-names-and-item-reactivate.md`. ✅ `inventory/purchases` و`recipes` (خلفية: فواتير المشتريات والمدفوعات ووصفات المنتج والإضافات — `purchases-recipes-edges.test.ts` Q1–Q7, R1–R3)؛ `docs/bugs/2026-12-10-purchases-huge-amounts-500.md`. ✅ واجهة `inventory/purchases` (`inventory-purchases.spec.ts` U1–U6: معاينة المجاميع، ترحيل، مسودة، عرض، مرتجع، رفض الأخطاء) و`recipes` (`inventory-recipes.spec.ts` RC1–RC6: تكلفة الطبق، الهدر، البدائل، وصفة الإضافة) و`production` (`inventory-production.spec.ts` PD1–PD5: تخطيط، إكمال بالإنتاجية والتكلفة، نقص، حذف، تقرير). لم تظهر ثغرات في الواجهة. المتبقي (واجهة وخلفية): `periods`/`days` من الواجهة, `promotions` من الواجهة, `supply/petty|compliance`, `franchise-fees`, `insights`, `audit`.
13. صفحات الواجهة التي لا يذكرها أي اختبار سلوكي (تغطيها `crawl` فقط). ✅ الخلفية لـ`periods` و`days` (الورديات العابرة لبداية اليوم، إقفال الشهر، المتأخر، المرتجع بعد الإقفال، النطاق) — `days-periods.test.ts` (D1–D7, P1–P3)؛ `docs/bugs/2026-12-10-recount-month-lock-and-concurrent-close.md`. المتبقي (واجهة وخلفية): `periods`/`days` من الواجهة, `reports`, `promotions`, `payment-methods`, `inventory/stock|purchases|recipes|production|suppliers`, `supply/petty|compliance`, `franchise-fees`, `insights`, `audit`.
12. ✅ `import` (`branches`, `categories`, `modifiers`, `suppliers` + مصفوفة صلاحيات كل المسارات، وتحديث المنتجات والمخزون الجزئي) — `admin-import-basic.test.ts` (I1–I9)؛ ثغرات: `docs/bugs/2026-12-09-import-overwrites-and-plan-limit.md`. و`roles` و`users` — `admin-import-users.test.ts` (U1–U8)؛ ثغرات: `docs/bugs/2026-12-10-import-users-roles-reactivate-wipe.md`. حماية آخر مدير وكود الموظف: `admin-last-admin.test.ts` (G1–G6)؛ `docs/bugs/2026-12-10-last-admin-and-same-name-cashier.md`. المتبقي: `recipes` و`parLevels` و`sales` بتفاصيلها.
12. ✅ `import` (`branches`, `categories`, `modifiers`, `suppliers` + مصفوفة صلاحيات كل المسارات، وتحديث المنتجات والمخزون الجزئي) — `admin-import-basic.test.ts` (I1–I9)؛ ثغرات: `docs/bugs/2026-12-09-import-overwrites-and-plan-limit.md`. و`roles` و`users` — `admin-import-users.test.ts` (U1–U8)؛ ثغرات: `docs/bugs/2026-12-10-import-users-roles-reactivate-wipe.md`. المتبقي: `recipes` و`parLevels` و`sales` بتفاصيلها.
12. ✅ `import` (`branches`, `categories`, `modifiers`, `suppliers` + مصفوفة صلاحيات كل المسارات، وتحديث المنتجات والمخزون الجزئي) — `admin-import-basic.test.ts` (I1–I9)؛ ثغرات: `docs/bugs/2026-12-09-import-overwrites-and-plan-limit.md`. المتبقي: `roles` و`users` و`recipes` و`parLevels` و`sales` بتفاصيلها.
11. ✅ `menu-qr` و`menu-design` (13 مسارًا؛ `GET /public/menu/:code` عام) — `menu-qr.test.ts` (M1–M11). لم تظهر ثغرات؛ ملاحظة: الصفحة العامة تُخزَّن دقيقة، فإيقاف المنشأة أو تغيير سعر من شاشة أخرى يظهر خلال 60 ثانية على الأكثر.
12. `import` (`branches`, `categories`, `modifiers`, `suppliers`).
13. صفحات الواجهة التي لا يذكرها أي اختبار سلوكي (تغطيها `crawl` فقط): `periods`, `days`, `reports`, `promotions`, `payment-methods`, `inventory/stock|purchases|recipes|production|suppliers`, `supply/petty|compliance`, `franchise-fees`, `insights`, `audit`.

## ترتيب التنفيذ المقترح (`/test-feature`)

1. `supplier-payments` + `purchase-returns` (مالي، طرفا القيد، تحقق من توازن الميزان بعد كل عملية).
2. `production orders` (تكلفة ومخزون).
3. `franchise-fees` (إصدار رسوم وضريبة).
4. `zatca` إدارة المستندات وإعادة المحاولة.
5. تقارير المبيعات والـ insights (مقارنة الأرقام بمجموع الطلبات الحقيقية، مع احترام بداية يوم العمل).
6. صلاحيات `tenders`/`channels`/`branch-price` وعزل الشركات.

كل بند: خطة في `specs/<feature>.md`، اختبارات، تقرير أخطاء في `docs/bugs/` إن وُجد، PR مستقل.

## ما تمت تغطيته

- 2026-12-09: `supplier-payments` و`purchase-returns` ← `backend/test/supplier-returns.test.ts` (11 اختبارًا: توازن القيود، كشف المورد، عدم تجاوز المتبقي، مجموع المرتجعات الجزئية يساوي الفاتورة، الترحيل مرة واحدة مع الطلب المتزامن، الصلاحيات وعزل المنشآت). لم تظهر أخطاء.
- 2026-12-09: أوامر التصنيع (`production/orders`) ← `backend/test/production-orders.test.ts` (11 اختبارًا: تحجيم الوصفة، التكلفة الفعلية وحفظ القيمة، الانحراف والإنتاجية، التوفر والأمر الفرعي، الصلاحيات والعزل). ظهر خطأ واحد: الإكمال المتزامن يعيد 500 بدل 400 (`docs/bugs/2026-12-09-production-complete-concurrent-500.md`، الاختبار P5c مُعلَّم todo). المخزون السالب عند الاستهلاك فوق الرصيد سلوك مقصود (`costing.ts`).
- 2026-12-09: `franchise-fees` ← `backend/test/franchise-fees.test.ts` (9 اختبارات: الحساب والتقريب والضريبة، حد الدعاية، الفترة الربعية، منع الإصدار المبكر، التثبيت والفرق المتأخر، SAP والإلغاء وإعادة الإصدار، الصلاحيات ونطاق الامتياز وعزل المنشآت). وُجد خطأ إصدار مكرر عند التزامن وأُصلح (`docs/bugs/2026-12-09-franchise-statement-duplicate-issue.md`).
- 2026-12-09: `admin/zatca` — `backend/test/zatca-admin.test.ts` (10 اختبارات: الملخص، الإعدادات والتحقق وإخفاء مفتاح المزوّد وإعادة جدولة المعلّق، قائمة المستندات والفلاتر والترقيم والنطاق والعزل، إعادة المحاولة، وضع OFF، تشغيل الدورة للمستحق فقط). كشف خطأ في توقيت طابور الإرسال (`docs/bugs/2026-12-09-zatca-queue-timezone.md`) وأُصلح.
- 2026-12-09: `admin/reports` (sales + service-time) — `backend/test/admin-reports.test.ts` (12 اختبارًا: الإجماليات والمرتجع، حدود الفترة، تطابق مجاميع الأبعاد مع الإجمالي، طرق الدفع، فلتر الفرع، نطاق المستخدم (403 لفرع غير مسموح)، التحقق والصلاحية، العزل، الأصناف، اكتمال الأجهزة، وقت الخدمة بمتوسطاته والاستبعاد). لم يُكتشف خطأ. المتبقي من البند: `insights`.
- 2026-12-09: `admin/insights` — `backend/test/admin-insights.test.ts` (10 اختبارات: الصلاحية على كل المسارات التسعة، الحالات غير المعتادة للكاشير والفرع، قيم days، تنبيهات السلامة ومراجعتها (الملاحظة، الحدود، 404 لمنشأة/نطاق آخر)، هندسة المنيو، الملخص اليومي، تنبيه المزامنة بالنطاق، وقيم days لبقية التقارير). لم يُكتشف خطأ. لم تُغطَّ بعد نتائج `franchise`/`margin`/`benchmark`/`channels` بالأرقام (الشكل وdays فقط).
- 2026-12-09: `admin/regions` و`admin/franchisees` (الهيكل التنظيمي) — `backend/test/admin-structure.test.ts` (11 اختبارًا: المناطق (القيم الافتراضية، الكود المكرر والثابت، تسلسل بلا حلقات، عدد الفروع، نطاق المحصور)، شركات الامتياز (التحقق من الحقول، التعديل الجزئي، الرقم الضريبي بعد ربط الأجهزة بالهيئة، الفروع التابعة ونطاق المحصور)، الصلاحيات والعزل). كشف قبول اسم من مسافات فقط وحفظه فارغًا (`docs/bugs/2026-12-09-structure-blank-name-accepted.md`) وأُصلح. المتبقي من البند: `audit` و`support/access`.
- 2026-12-09: `channels/providers` و`channels/prices` و`menu/products/:id/branch-price` — `backend/test/admin-channel-prices.test.ts` (10 اختبارات: مزودو التوصيل (التحقق والصلاحيات والعزل)، أسعار القناة (الاستبدال الكامل والتكرار ومزود غير صحيح)، سعر الفرع (الإنشاء والإيقاف والإزالة)، مدير فرع (فرعه فقط ولا يلمس المنيو المركزي)، وأثرها على فحص «سعر أقل من المنيو» بترتيب الأولوية: سعر المزود ← سعر النوع ← سعر الفرع/الأساسي مع زيادة المزود). لم يُكتشف خطأ. تكاليف القنوات مغطاة سابقًا في `channel-costs.test.ts`.
- 2026-12-09: `admin/tenders` — `backend/test/admin-tenders.test.ts` (9 اختبارات: الإنشاء التلقائي للافتراضية، الصلاحيات، الإنشاء والتحقق من الكود والاسم والتصنيف، ثبات الكود، منع تغيير التصنيف بعد الاستخدام، إيقاف آخر طريقة مفعّلة، العزل، وظهور الطريقة في تقرير المبيعات). لم يُكتشف خطأ.
- 2026-12-09: `platform` (الباقات، الخصائص، الدعم، الديمو، التواصل، الأخطاء، تصدير وحذف بيانات المنشأة) — `backend/test/platform-ops.test.ts` (12 اختبارًا: مصفوفة صلاحيات أدوار الفريق على 24 مسارًا مع رموز المنشآت وبلا رمز، تذاكر الدعم من الجهتين والعزل والملاحظات الداخلية، حد التذاكر المتزامن، نموذج التواصل والروبوتات والحد، تسجيل الديمو والسباق، التمديد، الباقات، الخصائص وأثرها الفعلي على الشاشات، الأخطاء المرصودة، التصدير والحذف) واختبارا متصفح `dashboard/e2e/support-tickets.spec.ts` (تذكرة بين لوحة المنشأة ولوحة المنصة، وتبويبات كل دور). كشف تمديدًا مجانيًا لاشتراك منشأة مشتركة بدور المبيعات، وتسجيل ديمو مزدوجًا بالبريد نفسه، وتجاوز حد التذاكر، وأخطاء 500 (`docs/bugs/2026-12-09-platform-ops-gaps.md`) وأُصلحت. المتبقي من البند: `ops` النسخة الاحتياطية الكاملة (لم تُشغَّل: تصدّر القاعدة كلها).
- 2026-12-09: `admin/audit` و`support/access` (دخول الدعم الفني المؤقت) — `backend/test/admin-audit-support.test.ts` (40 اختبارًا في ملفين: السجل (الصلاحية، الفلاتر، البحث، التاريخ بتوقيت الرياض، الترقيم، قائمة المستخدمين، العزل)، ودورة الإذن (منح واستبدال وإلغاء وانتهاء)، وجلسة الدعم (قراءة فقط أو تعديل، حد ساعتين، منع الأسرار والصفحات الحساسة، تسجيل كل دخول باسم عضو الفريق، إيقاف العضو، العزل بين المنشآت)). كشف ثلاثة عيوب في فلاتر السجل (`docs/bugs/2026-12-09-audit-filters.md`) وثلاثة أخرى: PIN المختوم وبيانات التحقق الثنائي ظاهرة في السجل، وفلتر userId غير صالح 500، وسباق منح الدعم (`docs/bugs/2026-12-09-audit-secrets-and-support-grant-race.md`) وأُصلحت كلها. الملف الثاني `admin-audit-trail.test.ts` يغطي ما يُسجَّل فعلًا عند التعديل (الفروق، إخفاء الأسرار، عدم تسجيل الفاشل، نسب تعديلات الدعم لعضو الفريق، رموز مزوّرة). المتبقي من البند: لا شيء.
