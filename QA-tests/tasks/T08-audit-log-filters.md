# T08-audit-log-filters: Audit log table and filters

| Field | Value |
|---|---|
| Route | `/audit` |
| Source | `dashboard/app/audit/page.tsx` |
| Flow | Read-only: table, filters, empty state |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 16 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).

## Test data
- Search text with no match: QA-<runId>-no-such-entry
- Action filter option: "المنتجات والأسعار"

## Steps
### TC-01: Page elements
1. Navigate to http://localhost:3001/audit.
2. Assert: title "سجل التدقيق" is visible.
3. Assert: table headers "الوقت", "المستخدم", "الحدث", "العنصر", "ما تغيّر" are visible.
4. Assert: the note containing "السجل للقراءة فقط ولا يمكن تعديله أو حذفه." is visible.
5. Assert: the "من" input defaults to 29 days before the "إلى" input, and the "إلى" input equals today (UTC+3).
6. Assert: the request GET /admin/audit returns 200.

### TC-02: Filters
1. Open the select labelled "نوع الحدث".
2. Assert: options include "كل الأحداث", "المنتجات والأسعار", "الإضافات", "الوصفات", "الأدوار والصلاحيات", "المستخدمون", "الدخول وكلمات المرور", "بيانات المنشأة", "الفروع", "الأجهزة", "طرق الدفع", "أصناف المخزون", "المشتريات", "مستندات المخزون", "الاستيراد", "الإقفالات", "إقفال الأيام".
3. Select "المنتجات والأسعار".
4. Assert: after about 250 ms the request GET /admin/audit includes action=product.
5. Select "كل الأحداث".
6. Assert: the select labelled "المستخدم" has the first option "كل المستخدمين".

### TC-03: Search empty state
1. Type "QA-<runId>-no-such-entry" in the input with placeholder "بحث باسم المنتج أو المستخدم".
2. Assert: the request GET /admin/audit includes q=QA-<runId>-no-such-entry.
3. Assert: the table row "لا توجد أحداث بهذه الفلاتر" is visible.
4. Clear the search input.
5. Assert: rows are shown again or the empty row remains only if the log is empty.

### TC-04: Single entity view
1. If a row has a button "السجل", click it.
2. Assert: the button "سجل عنصر واحد ✕" appears and the request includes entity and entityId.
3. Click "سجل عنصر واحد ✕" and assert the button disappears.

## Assertions
- [ ] Table headers and default date range are correct
- [ ] Action filter sends action param
- [ ] Empty state "لا توجد أحداث بهذه الفلاتر" shown for unmatched search
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T08-audit-default.png
- T08-audit-empty.png

## Pass criteria
All assertions hold.
