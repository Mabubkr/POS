# T48-inventory-recipes-product-recipe-edit: Add and edit a product recipe

| Field | Value |
|---|---|
| Route | `/inventory/recipes` |
| Source | `dashboard/app/inventory/recipes/page.tsx` |
| Flow | Add recipe lines to a menu product, save, verify list, edit, remove a line |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 24 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- Menu product `QA-<runId> لاتيه` exists and has no recipe (create it on /menu if absent).
- T42 completed: active inventory items `QA-<runId> حليب` (مل) and `QA-<runId> أكياس` (حبة) exist.

## Test data
- Recipe lines: `QA-<runId> حليب` 200 (مل); `QA-<runId> أكياس` 1 (حبة).
- Edit: change حليب to 250.

## Steps
### TC-01: Page structure and missing filter
1. Navigate to http://localhost:3001/inventory/recipes.
2. Assert: page title "وصفات المنيو"; intro text starts "الوصفة تحدد المكونات التي تُخصم من مخزون الفرع تلقائيًا"; tabs "وصفات المنتجات" (active) and "وصفات الإضافات".
3. Assert: filter buttons "الكل (N)" and "بدون وصفة (M)" with M ≤ N; table headers الصنف, سعر البيع (قبل الضريبة), المكونات, تكلفة الطبق, نسبة التكلفة.
4. Click "بدون وصفة (M)".
5. Assert: the row `QA-<runId> لاتيه` is listed with "—" under المكونات and button "إضافة وصفة"; every visible row has no components.

### TC-02: Create the recipe
1. Click "إضافة وصفة" on `QA-<runId> لاتيه`.
2. Assert: modal title "وصفة: QA-<runId> لاتيه"; text "الكميات لكل طبق واحد، بالوحدة الأساسية لكل صنف."; button "+ مكوّن".
3. Click "+ مكوّن"; select `QA-<runId> حليب`; enter 200.
4. Assert: the unit "مل" is displayed beside the quantity.
5. Click "+ مكوّن"; select `QA-<runId> أكياس`; enter 1.
6. Assert: the unit "حبة" is displayed.
7. Click "حفظ".
8. Assert: PUT /admin/inventory/recipes/<productId> returns 200 and the modal closes.
9. Click "الكل (N)".
10. Assert: the row `QA-<runId> لاتيه` lists المكونات "QA-<runId> حليب، QA-<runId> أكياس", the button now reads "تعديل" and the "بدون وصفة (M)" count decreased by 1.

### TC-03: Edit recipe and cancel path
1. Click "تعديل" on the row.
2. Assert: two lines with 200 and 1 are preloaded.
3. Change حليب to 250 and click "حفظ".
4. Assert: PUT returns 200.
5. Click "تعديل", click "✕" (aria-label "حذف") on the `QA-<runId> أكياس` line, then click "إلغاء".
6. Assert: no PUT was sent and the row still lists both components.

## Assertions
- [ ] Recipe saved with the two components and shown in the list
- [ ] Unit labels follow the selected item base unit
- [ ] Cancel does not persist line removal
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T48-01-missing-filter.png
- T48-02-recipe-modal.png
- T48-03-recipe-row.png

## Pass criteria
`QA-<runId> لاتيه` ends with حليب 250 مل and أكياس 1 حبة.
