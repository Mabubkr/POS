# T15-categories-deactivate-confirm: Deactivate a category (cancel then confirm)

| Field | Value |
|---|---|
| Route | `/categories` |
| Source | `dashboard/app/categories/page.tsx` |
| Flow | Create a record, cancel deactivation, confirm deactivation |
| Requires auth | yes |
| Required role | admin |
| Destructive | yes |
| Estimated steps | 14 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).

## Test data
- Code: CAT-QAD<runId>
- Name: تصنيف QA-<runId> للإيقاف
- Only this record, created in TC-01, may be deactivated. Never deactivate a pre-existing category.

## Steps
### TC-01: Create the target category
1. Navigate to http://localhost:3001/categories and click "+ تصنيف جديد".
2. Fill "كود الفئة" with "CAT-QAD<runId>" and "الاسم بالعربية *" with "تصنيف QA-<runId> للإيقاف".
3. Click "حفظ".
4. Assert: POST /admin/menu/categories returns 2xx and the row "تصنيف QA-<runId> للإيقاف" appears with status "نشط".

### TC-02: Cancel deactivation
1. Register a dialog handler that dismisses the next confirm dialog.
2. Click "إيقاف" on the row "تصنيف QA-<runId> للإيقاف".
3. Assert: the dialog text is "إيقاف التصنيف \"تصنيف QA-<runId> للإيقاف\"؟ لن يظهر في الكاشير." and it was dismissed.
4. Assert: no DELETE request was sent and the row status is still "نشط".

### TC-03: Confirm deactivation (record created in TC-01)
1. Register a dialog handler that accepts the next confirm dialog.
2. Click "إيقاف" on the row "تصنيف QA-<runId> للإيقاف".
3. Assert: DELETE /admin/menu/categories/<id> returns 2xx.
4. Assert: the row now shows status "موقوف", has class "dim" and no longer has the button "إيقاف".
5. Assert: the button "تعديل" is still available on the row.

## Assertions
- [ ] Dismissing the confirm sends no request
- [ ] Accepting the confirm deactivates only the QA record
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T15-before-confirm.png
- T15-after-deactivate.png

## Pass criteria
The QA category ends in status "موقوف"; no other category changes.
