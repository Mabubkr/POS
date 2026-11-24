# T43-inventory-items-validation-modals: Item form validation, prepared recipe editor and cancel paths

| Field | Value |
|---|---|
| Route | `/inventory` |
| Source | `dashboard/app/inventory/page.tsx` |
| Flow | Required-field validation, PREPARED recipe section, category delete cancel path |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 24 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- T42 completed (category `QA-<runId> ألبان` and item `QA-<runId> حليب` exist).

## Test data
- Prepared item: name `QA-<runId> صوص`, type "SF · نصف مُصنّع", base unit مل, output 1000, one ingredient `QA-<runId> حليب` quantity 800.

## Steps
### TC-01: Required fields validation
1. Navigate to http://localhost:3001/inventory and click "+ صنف".
2. Leave "الاسم *" empty and click "حفظ".
3. Assert: the error box in the modal footer shows exactly "الاسم والوحدة الأساسية مطلوبان" and no POST /admin/inventory/items request is sent.
4. Type `QA-<runId> x` in "الاسم *", choose "أخرى…" in "وحدة الاستهلاك *" (the custom input with placeholder "اكتب الوحدة" appears and is empty) and click "حفظ".
5. Assert: the same error "الاسم والوحدة الأساسية مطلوبان" is shown and no request is sent.
6. Assert: "كم وحدة في وحدة الشراء" input is disabled while "وحدة الشراء (اختياري)" is "— بدون —".
7. Click "إلغاء".
8. Assert: modal closes and no row `QA-<runId> x` exists in the table.

### TC-02: Prepared item recipe section
1. Click "+ صنف".
2. Assert: the heading "وصفة التصنيع" is not visible.
3. Select type "SF · نصف مُصنّع".
4. Assert: heading "وصفة التصنيع", the field "الناتج القياسي" and button "+ مكوّن" are visible.
5. Fill "الاسم *" with `QA-<runId> صوص`; base unit مل.
6. Fill "الناتج القياسي" with 1000.
7. Click "+ مكوّن"; in the new line select `QA-<runId> حليب` and set quantity 800.
8. Assert: the unit text next to the quantity is "مل".
9. Click "حفظ".
10. Assert: POST /admin/inventory/items returns 201 and PUT /admin/inventory/items/<id>/production-recipe returns 200; the row `QA-<runId> صوص` with type "نصف مُصنّع" is listed.
11. Click "تعديل" on that row.
12. Assert: the recipe section shows output 1000 and one line `QA-<runId> حليب` 800; click "إلغاء".

### TC-03: Category modal cancel paths
1. Click "التصنيفات".
2. Click "حذف" on the row `QA-<runId> ألبان`.
3. Assert: a browser confirm dialog text is `حذف "QA-<runId> ألبان"؟ ستبقى أصنافه بدون تصنيف.`; dismiss (cancel) it.
4. Assert: no DELETE request was sent and the row remains.
5. Click "تعديل" on the row; assert an input appears and a "حفظ" button replaces "تعديل".
6. Click "إغلاق".
7. Assert: the modal closes and the category name is unchanged in the filter list.

## Assertions
- [ ] Validation message equals "الاسم والوحدة الأساسية مطلوبان"
- [ ] Prepared type reveals recipe editor and saves the recipe
- [ ] Cancelled confirm sends no DELETE
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T43-01-validation-error.png
- T43-02-prepared-recipe.png

## Pass criteria
All Assert lines hold; item `QA-<runId> صوص` exists with its recipe; no category deleted.
