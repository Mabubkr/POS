# T84-settings-company-save: Company settings save and field limits

| Field | Value |
|---|---|
| Route | `/settings` |
| Source | `dashboard/app/settings/page.tsx` |
| Flow | Edit company fields, validate input limits, save, verify persistence, restore |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 24 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json) at http://localhost:3001.
- Record the original values of "الاسم بالإنجليزية" and "رقم السجل التجاري" before editing, so they can be restored.

## Test data
- English name: `QA-<runId> Co`
- Commercial record: `QA-<runId>-CR`
- VAT input typed: `3a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5` (expected stored value `312345678901234` after stripping non digits and the 15 char limit)
- Invoice format typed: `{region}-{branch}-{seq}` (expected `{REGION}-{BRANCH}-{SEQ}`)

## Steps
### TC-01: Page elements
1. Navigate to http://localhost:3001/settings.
2. Assert: title "بيانات المنشأة"; headings "الشعار" and "البيانات النظامية".
3. Assert: labeled fields "اسم المنشأة (كما في السجل) *", "الاسم بالإنجليزية", "الرقم الضريبي (15 رقمًا)", "رقم السجل التجاري", "بداية يوم العمل" are visible and "اسم المنشأة (كما في السجل) *" is non-empty.
4. Assert: checkboxes for order types "درايف ثرو", "سفري", "محلي", "توصيل" are visible and exactly one carries the suffix "(افتراضي)".
5. Assert: the checkbox label "العدّ الأعمى: لا يرى الكاشير النقد المتوقع حتى يُدخل ما عدّه" is visible.
6. Assert: the select "التحقق الثنائي لدخول لوحة التحكم" has the three options "اختياري — يفعّله كل مستخدم من «حسابي»", "إلزامي للمديرين (كل الصلاحيات أو إدارة الموظفين والإعدادات)", "إلزامي لكل مستخدمي اللوحة".

### TC-02: Input limits
1. Type the VAT test string into "الرقم الضريبي (15 رقمًا)". Assert: the field value is `312345678901234`.
2. Click the invoice format chip "المنطقة - الفرع - الجهاز - التسلسل". Assert: the format input (aria-label "صيغة رقم الفاتورة") equals `{REGION}-{BRANCH}-{DEVICE}-{SEQ}` and the example text shows `R-QSM-BR-0014-2-0000153`.
3. Clear the format input and type `{region}-{branch}-{seq}`. Assert: value is uppercased to `{REGION}-{BRANCH}-{SEQ}`.
4. Uncheck order types until only one is checked. Assert: the remaining checked order type checkbox is disabled.
5. Re-check the order types "سفري" and "محلي".
6. If "محلي" is not default, click its ★ button (title "اجعله الافتراضي"). Assert: "محلي" now shows "(افتراضي)".

### TC-03: Save and persist
1. Fill "الاسم بالإنجليزية" with `QA-<runId> Co` and "رقم السجل التجاري" with `QA-<runId>-CR`.
2. Click "حفظ".
3. Assert: green box "تم الحفظ — تصل للكاشير خلال 5 دقائق أو عند إعادة تشغيله" appears and no error box shows.
4. Reload the page. Assert: "الاسم بالإنجليزية" equals `QA-<runId> Co` and "رقم السجل التجاري" equals `QA-<runId>-CR`.
5. Restore the original English name, commercial record, order types and invoice format recorded in Preconditions; click "حفظ". Assert: the green box appears again.

## Assertions
- [ ] VAT field keeps digits only and at most 15 chars
- [ ] Invoice format is uppercased and limited to 40 chars
- [ ] Last remaining order type cannot be unchecked
- [ ] Saved values persist after reload
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Page on load; input-limit state; saved confirmation.

## Pass criteria
All assertions hold and original values are restored at the end. The logo upload and "حذف الشعار" actions are not exercised.

## تصحيح بيانات الاختبار (من التنفيذ الأول 2026-11-23)
- قبل «حفظ» في TC-03 يجب أن يكون الرقم الضريبي يبدأ وينتهي بـ 3 (مثل `312345678901233`)، وإلا يرجع الخادم 400 بالرسالة «الرقم الضريبي 15 رقمًا يبدأ وينتهي بـ 3».
- صيغة الفاتورة المحفوظة يجب أن تحتوي {DEVICE} مرة واحدة، وإلا يرجع 400 بالرسالة «الصيغة يجب أن تحتوي {DEVICE} مرة واحدة…». صيغة التحقق من التحويل لحروف كبيرة `{region}-{branch}-{seq}` لا تُحفظ؛ استبدلها بـ `{branch}-{device}-{seq}` قبل الحفظ.
- عند الاستعادة أعد أيضًا الرقم الضريبي الأصلي (`310000000000003`) وأنواع الطلب والافتراضي (سفري) وصيغة الفاتورة (`{BRANCH}-{DEVICE}-{SEQ}`).
