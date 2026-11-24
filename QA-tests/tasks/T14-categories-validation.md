# T14-categories-validation: Category form validation

| Field | Value |
|---|---|
| Route | `/categories` |
| Source | `dashboard/app/categories/page.tsx` |
| Flow | Required-name validation, cancel and close behaviour |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 11 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).

## Test data
- Whitespace-only name: three spaces
- Long code: QA-<runId>-0123456789-0123456789-0123456789 (more than 32 chars)

## Steps
### TC-01: Name required
1. Navigate to http://localhost:3001/categories and click "+ تصنيف جديد".
2. Click "حفظ" with all fields empty.
3. Assert: the error "الاسم مطلوب" is visible in the modal footer and no POST /admin/menu/categories request is sent.
4. Type three spaces in "الاسم بالعربية *" and click "حفظ".
5. Assert: the error "الاسم مطلوب" is still visible and no request is sent.

### TC-02: Code length limit
1. Type "QA-<runId>-0123456789-0123456789-0123456789" in "كود الفئة (اتركه فارغًا للتوليد التلقائي)".
2. Assert: the input value length is at most 32.

### TC-03: Cancel paths
1. Click "إلغاء".
2. Assert: the modal "تصنيف جديد" closes and no request was sent.
3. Click "+ تصنيف جديد" again and press Escape.
4. Assert: the modal closes.
5. Assert: the table either lists categories or shows "لا توجد تصنيفات بعد".

## Assertions
- [ ] "الاسم مطلوب" shown for empty and whitespace-only names
- [ ] Code input capped at 32 chars
- [ ] No create request sent
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T14-name-required.png

## Pass criteria
The validation message appears and no category is created.
