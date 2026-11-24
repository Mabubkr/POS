# T44-inventory-production-order-create-complete: Plan a production order and complete it

| Field | Value |
|---|---|
| Route | `/inventory/production` |
| Source | `dashboard/app/inventory/production/page.tsx` |
| Flow | Plan order, check availability, complete and post, view result |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 28 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- T42 and T43 completed: raw item `QA-<runId> حليب` (base unit مل) and PREPARED item `QA-<runId> صوص` (output 1000 مل, recipe: `QA-<runId> حليب` 800 مل) exist. At least one branch exists.

## Test data
- Planned quantity: 500 (مل). Standard ingredient need: 400 مل of `QA-<runId> حليب`.
- Actual output: 480. Actual consumption of `QA-<runId> حليب`: 420.
- Extra cost: 5 ر.س. Notes: `QA-<runId> إنتاج الصباح`.

## Steps
### TC-01: Plan the order
1. Navigate to http://localhost:3001/inventory/production.
2. Assert: page title "التصنيع"; tabs "أوامر التصنيع" and "تقرير الإنتاج والانحرافات"; filter buttons "الكل", "قيد التنفيذ", "مكتملة".
3. Assert: button "+ أمر تصنيع" is enabled (a prepared item exists).
4. Click "+ أمر تصنيع".
5. Assert: modal "تخطيط أمر تصنيع" is open and "إنشاء الأمر" is disabled.
6. Select "الصنف المُنتج *" = `QA-<runId> صوص`.
7. Assert: "الكمية المخططة (مل)" is auto-filled with 1000 (recipe output) and the heading "المكونات القياسية حسب الوصفة" is visible.
8. Set "الكمية المخططة (مل)" to 500.
9. Assert: the ingredient table row `QA-<runId> حليب` shows "المطلوب" = "400 مل".
10. Fill "ملاحظات" with `QA-<runId> إنتاج الصباح`.
11. Click "إنشاء الأمر".
12. Assert: POST /admin/inventory/production/orders returns 201.

### TC-02: Complete the order
1. Assert: the modal title starts with "تنفيذ أمر التصنيع" and ends with "— QA-<runId> صوص"; the field "المخطط" is disabled and shows "500 مل".
2. Assert: GET /admin/inventory/production/orders/<id>/availability returns 200.
3. Set "الكمية الفعلية المنتجة (مل) *" to 480.
4. Assert: KPI "الإنتاجية (الفعلي ÷ المخطط)" shows "96.0%".
5. Set the "المستهلك فعليًا" input of `QA-<runId> حليب` to 420.
6. Fill "تكاليف إضافية — عمالة، غاز، تغليف (ر.س)" with 5.
7. Assert: the warning "⚠ 1 مكوّن الكمية المستهلكة منه أكبر من رصيد الفرع" is shown when on-hand stock of the ingredient is below 420, otherwise it is not shown.
8. Click "إكمال وترحيل"; accept the confirm dialog (text begins "إكمال الأمر وترحيله؟").
9. Assert: POST /admin/inventory/production/orders/<id>/complete returns 200/201.
10. Assert: a modal titled "أمر التصنيع <number> — QA-<runId> صوص" opens with KPIs "الناتج الفعلي" = "480 مل" ("من 500 مل"), "الإنتاجية" = "96.0%", "التكلفة الفعلية", "الانحراف عن القياسي".
11. Assert: the table row `QA-<runId> حليب` shows المستهلك فعليًا "420 مل".
12. Click "إغلاق".

### TC-03: Result in list
1. Click filter "مكتملة".
2. Assert: a row with strong text `QA-<runId> صوص`, status badge "مكتمل", output "480 مل / 500 مل", yield badge "96.0%" and action "عرض" is listed.
3. Click filter "قيد التنفيذ".
4. Assert: no row for `QA-<runId> صوص`.

## Assertions
- [ ] Order created with planned 500 and required 400 مل
- [ ] Completion posts with actual 480 / 420 and extra cost 5 ر.س
- [ ] View modal and list reflect status "مكتمل"
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T44-01-plan-modal.png
- T44-02-complete-modal.png
- T44-03-view-modal.png

## Pass criteria
Order is posted exactly once with the values above and appears under "مكتملة".
