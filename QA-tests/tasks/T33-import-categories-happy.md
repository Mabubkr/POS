# T33-import-categories-happy: Import categories from CSV and re-import to update

| Field | Value |
|---|---|
| Route | `/import` |
| Source | `dashboard/app/import/page.tsx` |
| Flow | Upload valid CSV, preview, import, verify result counters, re-import |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 16 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- Create local file `/tmp/QA-<runId>-categories.csv` (UTF-8) with content:
```
اسم التصنيف *,الاسم بالإنجليزية,الترتيب,اللون,نشط
QA-<runId> برجر,QA Burgers,1,#DC2626,نعم
QA-<runId> مشروبات,QA Drinks,2,#2563EB,نعم
```

## Test data
- Two categories named `QA-<runId> برجر` and `QA-<runId> مشروبات`.

## Steps
### TC-01: Upload and preview
1. Navigate to http://localhost:3001/import and click tab "التصنيفات".
2. Upload `/tmp/QA-<runId>-categories.csv` via "⬆ اختيار ملف".
3. Assert: file name "QA-<runId>-categories.csv" shown; no error and no warning.
4. Assert: "معاينة: 2 صف" is shown and the table headers are "السطر", "اسم التصنيف", "الاسم بالإنجليزية", "الترتيب", "اللون", "نشط".
5. Assert: preview rows show line numbers 2 and 3 and the names from the file; no row has the error style.
6. Assert: button "استيراد 2 صف" is visible.

### TC-02: Run import
1. Click "استيراد 2 صف".
2. Assert: POST /api/v1/admin/import/categories returns 2xx with body rows of length 2.
3. Assert: KPIs "جديد" = 2, "محدَّث" = 0, "أخطاء" = 0; no "الصفوف التي لم تُستورد" table.
4. Navigate to http://localhost:3001/categories (the route `/menu` does not exist; corrected 2026-11-24) and Assert: both QA-<runId> categories appear.

### TC-03: Re-import updates
1. Return to /import, tab "التصنيفات", upload the same file again, click "استيراد 2 صف".
2. Assert: "جديد" = 0, "محدَّث" = 2, "أخطاء" = 0.
3. Click "استيراد ملف آخر".
4. Assert: result card disappears and the file name is cleared.

## Assertions
- [ ] Preview count and headers exact
- [ ] Created 2 then updated 2
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Preview
- Result counters (first and second import)

## Pass criteria
All TCs pass.
