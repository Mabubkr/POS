# T82-reports-center-run: Reports center search, open a report, filters and sorting

| Field | Value |
|---|---|
| Route | `/reports` |
| Source | `dashboard/app/reports/page.tsx` |
| Flow | Search catalog, open report runner, change period, run, sort, go back |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 20 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json) at http://localhost:3001.
- Report catalog (`/admin/report-center`) returns at least one report.

## Test data
- Search text: `طرق الدفع`
- Nonsense search: `QA-<runId>-zzz`

## Steps
### TC-01: Catalog and search
1. Navigate to http://localhost:3001/reports.
2. Assert: page title "مركز التقارير"; search input with placeholder "ابحث عن تقرير (مثل: طرق الدفع، الأصناف، العجز)" is visible; counter text matches "N تقريرًا في M مجموعات".
3. Assert: at least one group card with a list of report buttons (each shows report number, title, description).
4. Type `QA-<runId>-zzz` in the search. Assert: no report group card remains.
5. Clear and type `طرق الدفع`. Assert: only reports whose title or description contains that text remain.

### TC-02: Open a report and run
1. Click the first remaining report. Assert: URL contains `?id=`; title is "<id> · <title>"; button "كل التقارير" and button "تشغيل" are visible.
2. Assert: period buttons "اليوم", "أمس", "7 أيام", "30 يومًا" visible; "7 أيام" is highlighted by default (unless saved filters exist); date inputs "من" and "إلى" visible.
3. Click "30 يومًا". Assert: "30 يومًا" is highlighted.
4. Click "تشغيل". Assert: button shows "جارٍ التشغيل…" then "تشغيل"; a line "N صفًا · <from> ← <to>" appears, and either a table with column headers or the text "لا توجد بيانات لهذه الفلاتر".
5. If the table has 2 or more rows and a numeric column, click that header. Assert: header shows " ▼"; click again, header shows " ▲".
6. If the table has more than 1 row and totals exist, assert last row's first cell is "الإجمالي".

### TC-03: Persistence and back
1. Reload the page. Assert: the same report opens (id kept in URL) and "30 يومًا" is still highlighted (filters saved in localStorage).
2. Click "كل التقارير". Assert: URL has no `?id=` and catalog is shown again.
3. Use browser back. Assert: the report runner opens again.

## Assertions
- [ ] Search filters the catalog by title/description
- [ ] Runner shows description, period segment and "تشغيل"
- [ ] Row-count line shows the selected date range
- [ ] Sort indicators ▼ / ▲ toggle
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Catalog; filtered catalog; report result table; sorted table.

## Pass criteria
All assertions hold with no error box shown.
