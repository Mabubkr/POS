# T32-import-templates-tabs: Import page tabs, template download and bad-file errors

| Field | Value |
|---|---|
| Route | `/import` |
| Source | `dashboard/app/import/page.tsx` |
| Flow | Verify tabs, switch entity, download template, upload invalid files |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 16 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- Prepare local files in a temp folder: `/tmp/QA-<runId>-empty.csv` containing only the header line `اسم التصنيف *`; `/tmp/QA-<runId>-wrongcols.csv` containing header `foo` and one row `bar`.

## Test data
- Files above.

## Steps
### TC-01: Tabs and description
1. Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
2. Navigate to http://localhost:3001/import.
3. Assert: title "استيراد البيانات" and the hint "الترتيب المقترح: الفروع ← التصنيفات ← الإضافات ← المنتجات ← أصناف المخزون ← الموردون ← الأدوار ← الموظفون." are visible.
4. Assert: 8 tabs exist in order: "1 الفروع", "2 التصنيفات", "3 الإضافات", "4 المنتجات", "5 أصناف المخزون", "6 الموردون", "7 الأدوار", "8 الموظفون"; "الفروع" is active.
5. Assert: card heading "استيراد الفروع".
6. Click the tab "التصنيفات". Assert: heading "استيراد التصنيفات" and description "التصنيف الموجود بنفس الاسم يُحدَّث." visible.

### TC-02: Template download
1. Assert: steps "1. نزّل النموذج" and "2. ارفع الملف بعد تعبئته" are visible.
2. Click "⬇ نموذج التصنيفات (Excel)".
3. Assert: a file named "نموذج-التصنيفات.xlsx" is downloaded.

### TC-03: Wrong-column file
1. On the "التصنيفات" tab upload `/tmp/QA-<runId>-wrongcols.csv` via "⬆ اختيار ملف".
2. Assert: the file name is displayed and the error "أعمدة إلزامية غير موجودة: اسم التصنيف — استخدم النموذج نفسه" is shown; no preview table.

### TC-04: Empty-data file
1. Upload `/tmp/QA-<runId>-empty.csv`.
2. Assert: error "الملف لا يحتوي بيانات" is shown.

### TC-05: Tab switch resets state
1. Click the tab "الفروع".
2. Assert: the error and file name are cleared.

## Assertions
- [ ] 8 tabs with exact titles
- [ ] Template downloaded with exact name
- [ ] Both file errors shown with exact text
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Tabs view
- Missing-columns error

## Pass criteria
All TCs pass.
