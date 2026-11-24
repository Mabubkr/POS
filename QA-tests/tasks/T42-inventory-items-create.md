# T42-inventory-items-create: Create inventory category and raw item, verify list row

| Field | Value |
|---|---|
| Route | `/inventory` |
| Source | `dashboard/app/inventory/page.tsx` |
| Flow | Create category via التصنيفات modal, create item with purchase unit, search and edit |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 30 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- At least one branch exists (Dev URL http://localhost:3001/inventory, API http://localhost:3000/api/v1).

## Test data
- Category name: `QA-<runId> ألبان`
- Item 1: name `QA-<runId> حليب`, English `QA-<runId> Milk`, type "RM · مادة خام", base unit مل, purchase unit لتر, factor 1000 (auto-filled), SKU `QAMILK<runId>`, reorder level 500, shelf life 7.
- Item 2: name `QA-<runId> أكياس`, base unit حبة, purchase unit كرتون, factor 200, type "PK · تغليف".

## Steps
### TC-01: Create a category
1. Navigate to http://localhost:3001/inventory.
2. Assert: page title "أصناف المخزون"; buttons "التصنيفات" and "+ صنف" are visible; table headers الصنف, التصنيف, النوع, الرصيد, متوسط التكلفة, القيمة.
3. Click "التصنيفات".
4. Assert: modal "تصنيفات المخزون" is open and the "إضافة" button is disabled while the input (placeholder starts "تصنيف جديد") is empty.
5. Type `QA-<runId> ألبان` in the input and click "إضافة".
6. Assert: POST /admin/inventory/categories returns 201; a row with `QA-<runId> ألبان` appears with item count 0 and the checkbox "نشط" checked.
7. Click "إغلاق".
8. Assert: the category filter select (aria-label "التصنيف") contains the option `QA-<runId> ألبان (0)`.

### TC-02: Create a raw item with purchase unit
1. Click "+ صنف".
2. Assert: modal title "صنف مخزون جديد".
3. Fill "الاسم *" with `QA-<runId> حليب` and "بالإنجليزية" with `QA-<runId> Milk`.
4. Select category `QA-<runId> ألبان` in "التصنيف".
5. In "وحدة الاستهلاك *" choose مل.
6. In "وحدة الشراء (اختياري)" choose لتر.
7. Assert: the field labelled "كم مل في وحدة الشراء" is enabled and automatically contains 1000.
8. Fill "الكود" with `qamilk<runId>`.
9. Assert: the field value is uppercased to `QAMILK<runId>` (uppercase). Note (verified 2026-11-24): the saved SKU shown in the list carries the type prefix, i.e. `RM-QAMILK<runId>`; assertions on the SKU use "contains `QAMILK<runId>`".
10. Fill "الصلاحية بالأيام من الاستلام" with `7x`.
11. Assert: the field value is `7` (non-digits stripped).
12. Fill "حد إعادة الطلب (مل)" with 500.
13. Click "حفظ".
14. Assert: POST /admin/inventory/items returns 201 and the modal closes.
15. Assert: the table has a row with strong text `QA-<runId> حليب`, SKU text containing `QAMILK<runId>`, category `QA-<runId> ألبان`, type "مادة خام", balance "0 مل", sub-line "≈ 0 لتر" and a badge "تحت حد الطلب" (0 < 500).

### TC-03: Second item, search and edit
1. Click "+ صنف", fill "الاسم *" with `QA-<runId> أكياس`, choose type "PK · تغليف", base unit حبة, purchase unit كرتون, set "كم حبة في وحدة الشراء" to 200, click "حفظ".
2. Assert: row `QA-<runId> أكياس` with type "تغليف" appears and the summary text shows an item count that includes it.
3. Type `QA-<runId> حليب` into the search input (placeholder "بحث بالاسم أو التصنيف أو الكود").
4. Assert: exactly 1 row is visible.
5. Select type filter "RM · مادة خام" then "PK · تغليف".
6. Assert: with "PK · تغليف" and the same search text, the row "لا توجد أصناف — أضفها هنا أو من صفحة الاستيراد" is shown.
7. Clear the search and set the type filter to "كل الأنواع".
8. Click "تعديل" on `QA-<runId> حليب`.
9. Assert: modal title is `تعديل: QA-<runId> حليب` and the "الكود" input is read-only with tooltip "الكود ثابت لا يتغير".
10. Change "حد إعادة الطلب (مل)" to 800 and click "حفظ".
11. Assert: PUT /admin/inventory/items/<id> returns 200 and the modal closes.

## Assertions
- [ ] Category created and listed in the modal and filter
- [ ] Item row shows name, SKU, category, type label, base-unit balance
- [ ] Purchase factor auto-filled 1000 for مل/لتر
- [ ] Shelf-life accepts digits only; SKU uppercased
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T42-01-category-modal.png
- T42-02-item-form-filled.png
- T42-03-item-row.png

## Pass criteria
Both items and the category exist after the run with the exact data above; every Assert holds.
