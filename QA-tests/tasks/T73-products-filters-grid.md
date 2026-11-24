# T73-products-filters-grid: Product grid search, category filter and inactive toggle

| Field | Value |
|---|---|
| Route | `/products` |
| Source | `dashboard/app/products/page.tsx` |
| Flow | Filter the grid by search text, category and inactive flag; empty result; open and close a card |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 16 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- At least two products exist (T71 creates `QA-<runId> قهوة`; its state is inactive after T71, otherwise active).

## Test data
- Search term (name): `QA-<runId>`
- Search term (no match): `QA-<runId>-zzz-nomatch`
- Category: the category of the QA product

## Steps
### TC-01: Search
1. Navigate to `http://localhost:3001/products` and note the count text `N منتج` (N0).
2. Type `QA-<runId>` in the search input `بحث بالاسم أو SKU`.
3. Assert: every visible card name contains `QA-<runId>` (case-insensitive for English) and the count text matches the number of cards.
4. Type `QA-<runId>-zzz-nomatch`.
5. Assert: no cards are shown and the count is `0 منتج`.
6. Clear the search.
7. Assert: the count returns to N0.

### TC-02: Category filter
1. Select the QA product's category in the select (default `كل التصنيفات`).
2. Assert: every visible card shows that category name in its sub line and the count updates.
3. Select `كل التصنيفات`.
4. Assert: the count returns to N0.

### TC-03: Inactive toggle
1. Check `إظهار الموقوفة`.
2. Assert: the count is greater than or equal to N0 and any card with class `inactive` shows ` · موقوف`.
3. Uncheck `إظهار الموقوفة`.
4. Assert: no card has class `inactive`.

### TC-04: Open and cancel
1. Click the first card.
2. Assert: a dialog `تعديل: <name>` opens containing a section `مجموعات الإضافات` and, for products with branches, `الأسعار حسب الفرع` with the text `اترك السعر فارغًا لاستخدام السعر الأساسي.`.
3. Click `إلغاء`.
4. Assert: the dialog closes and no PUT request is sent.
5. If the page shows `ابدأ بإضافة تصنيف من صفحة التصنيفات.` instead of categories, assert `+ منتج جديد` is disabled.

## Assertions
- [ ] Search filters by name and updates count
- [ ] Category filter works and resets
- [ ] Inactive products hidden by default and shown when toggled
- [ ] Card dialog opens and cancels without writes
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- `T73-01-grid.png` after TC-01 step 1
- `T73-02-empty-search.png` after TC-01 step 5
- `T73-03-card-dialog.png` after TC-04 step 2

## Pass criteria
Counts and visible cards follow each filter state and nothing is modified.
