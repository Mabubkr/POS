# T34-import-row-errors-warning: Unknown column warning and per-row import errors

| Field | Value |
|---|---|
| Route | `/import` |
| Source | `dashboard/app/import/page.tsx` |
| Flow | Upload file with extra column and a row missing a required value, verify highlight and result errors |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 12 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- Create `/tmp/QA-<runId>-cat-mixed.csv` (UTF-8):
```
اسم التصنيف *,عمود-مجهول,الترتيب
QA-<runId> حلويات,x,3
,y,4
```

## Test data
- One valid row (`QA-<runId> حلويات`) and one row with empty required name.

## Steps
### TC-01: Warning and preview highlighting
1. Navigate to http://localhost:3001/import and click tab "التصنيفات".
2. Upload `/tmp/QA-<runId>-cat-mixed.csv`.
3. Assert: warning "أعمدة غير معروفة سيتم تجاهلها: عمود-مجهول" is shown.
4. Assert: "معاينة: 2 صف" is shown; row 3 has the error style with hover title "ناقص: اسم التصنيف"; row 2 has no error style.

### TC-02: Import and result errors
1. Click "استيراد 2 صف".
2. Assert: POST /api/v1/admin/import/categories returns 2xx.
3. Assert: "جديد" = 1 and "أخطاء" = 1 (the KPI has warn style).
4. Assert: heading "الصفوف التي لم تُستورد" with table headers "السطر في Excel" and "السبب"; a row for line 3 is listed with a non-empty reason.
5. Assert: note "صحّح هذه الصفوف في الملف وأعد رفعه — الصفوف المستوردة سابقًا ستُحدَّث فقط ولن تتكرر." is visible.

## Assertions
- [ ] Unknown-column warning exact
- [ ] Row error listed with Excel line number
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Warning and highlighted row
- Result with errors table

## Pass criteria
All TCs pass.
