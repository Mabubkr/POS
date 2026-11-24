# T71-products-create-edit: Create a product with modifier group, then edit it

| Field | Value |
|---|---|
| Route | `/products` |
| Source | `dashboard/app/products/page.tsx` |
| Flow | Create product with price, calories, kitchen station; verify card; edit and deactivate |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 24 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- At least one active category exists (create via `/categories` first if not). The `+ منتج جديد` button is disabled when no category exists.
- Optional: a modifier group exists (for example the one from T64).

## Test data
- Name (Arabic): `QA-<runId> قهوة`
- Name (English): `QA-<runId> Coffee`
- Category: first active category in the select
- Price: `12.50`
- Kitchen station: `مشروبات`
- Description: `QA-<runId> وصف تجريبي`
- Calories: `190`
- Short receipt name: `QA قهوة`
- Edited price: `14`

## Steps
### TC-01: Page layout
1. Navigate to `http://localhost:3001/products`.
2. Assert: title `المنتجات`, button `+ منتج جديد` enabled, search input placeholder `بحث بالاسم أو SKU`, select with first option `كل التصنيفات`, checkbox `إظهار الموقوفة`, and a count text `N منتج`.

### TC-02: Create
1. Click `+ منتج جديد`.
2. Assert: dialog `منتج جديد` opens; `نوع المنتج` is `FG · مُحضّر بوصفة (مشروبات، أطباق)`, `متاح للبيع` is checked, the sizes section `المقاسات` shows the text starting `بدون مقاسات يُباع المنتج بسعر واحد.`.
3. Fill `الاسم بالعربية *` with `QA-<runId> قهوة`.
4. Fill `الاسم بالإنجليزية` with `QA-<runId> Coffee`.
5. Choose the first real category in `التصنيف *`.
6. Fill `السعر شامل الضريبة (ر.س) *` with `12.50`.
7. Fill `الاسم المختصر للإيصال` with `QA قهوة`, `قسم المطبخ` with `مشروبات`.
8. Fill `الوصف (يظهر في المنيو الإلكتروني)` with `QA-<runId> وصف تجريبي` and `السعرات الحرارية` with `190`.
9. If a modifier group chip exists, click it; assert the chip gets class `on`.
10. Click `حفظ`.
11. Assert: `POST /api/v1/admin/menu/products` returns 2xx with `price:1250`, `calories:190`, `kind:"FG"`, `kitchenStation:"مشروبات"`.
12. Assert: the dialog closes and a product card shows `QA-<runId> قهوة`, a mono SKU matching `FG-` followed by digits, the category name, and a price containing `12.50`.

### TC-03: Edit and deactivate
1. Click the new card.
2. Assert: dialog title `تعديل: QA-<runId> قهوة`, the SKU input is read-only, and the section `الأسعار حسب الفرع` is visible when branches exist.
3. Change `السعر شامل الضريبة (ر.س) *` to `14` and uncheck `متاح للبيع`.
4. Click `حفظ`.
5. Assert: `PUT /api/v1/admin/menu/products/<id>` returns 2xx with `price:1400`, `isActive:false`.
6. Assert: the card disappears from the grid because `إظهار الموقوفة` is unchecked.
7. Check `إظهار الموقوفة`.
8. Assert: the card reappears with class `inactive`, the text ` · موقوف` and a price containing `14`.

### TC-04: Cancel path
1. Click the card, change the name to `QA-<runId> temp`, click `إلغاء`.
2. Assert: the dialog closes, the card name is unchanged and no PUT is sent.

## Assertions
- [ ] Product created with price 1250 halalas and calories 190
- [ ] Auto SKU generated in `FG-NNNN` form
- [ ] Edit persists price and inactive status
- [ ] Inactive products hidden unless `إظهار الموقوفة` is checked
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- `T71-01-products-list.png` after TC-01
- `T71-02-create-filled.png` before TC-02 step 10
- `T71-03-card-created.png` after TC-02 step 12
- `T71-04-card-inactive.png` after TC-03 step 8

## Pass criteria
Product `QA-<runId> قهوة` exists, inactive, priced 14. The page offers no product delete; leave the QA record in place.
