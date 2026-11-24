# T13-categories-create-edit: Create and edit a category

| Field | Value |
|---|---|
| Route | `/categories` |
| Source | `dashboard/app/categories/page.tsx` |
| Flow | Create category via modal, edit, verify table |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 16 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).

## Test data
- Code: CAT-QA<runId> (field upper-cases input, max 32 chars)
- Name: تصنيف QA-<runId>
- English name: QA-<runId> Category
- Sort order: 99
- Colour: the swatch with aria-label #2563EB
- Edited name: تصنيف QA-<runId> معدّل

## Steps
### TC-01: Create category
1. Navigate to http://localhost:3001/categories.
2. Assert: title "التصنيفات" and the table headers "الكود", "الاسم", "بالإنجليزية", "الترتيب", "المنتجات", "الحالة" are visible.
3. Click "+ تصنيف جديد".
4. Assert: the modal "تصنيف جديد" opens; the code label reads "كود الفئة (اتركه فارغًا للتوليد التلقائي)" with placeholder "CAT-0001"; the checkbox "نشط" is checked.
5. Fill "كود الفئة" with "qa-cat-<runId>" and assert the value is upper-cased.
6. Fill "الاسم بالعربية *" with "تصنيف QA-<runId>" and "الاسم بالإنجليزية" with "QA-<runId> Category".
7. Fill "ترتيب العرض" with "99".
8. Click the colour swatch with aria-label "#2563EB" and assert it has class "on".
9. Click "حفظ".
10. Assert: POST /admin/menu/categories returns 2xx and the modal closes.
11. Assert: a row exists with code "CAT-QA<RUNID>", name "تصنيف QA-<runId>", English "QA-<runId> Category", order 99, products 0, status "نشط".

### TC-02: Edit category
1. Click "تعديل" on that row.
2. Assert: the modal "تعديل التصنيف" opens, the code field is disabled and its label reads "كود الفئة (ثابت)".
3. Replace "الاسم بالعربية *" with "تصنيف QA-<runId> معدّل" and uncheck "نشط".
4. Click "حفظ".
5. Assert: PUT /admin/menu/categories/<id> returns 2xx and the modal closes.
6. Assert: the row shows the new name and status "موقوف", the row has class "dim" and the button "إيقاف" is no longer shown on it.

## Assertions
- [ ] Category created with exact data
- [ ] Code locked after creation
- [ ] Edit persists name and status
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T13-create-modal.png
- T13-row-created.png
- T13-row-edited.png

## Pass criteria
The category appears with correct data and the edit persists. The record is left in place.
