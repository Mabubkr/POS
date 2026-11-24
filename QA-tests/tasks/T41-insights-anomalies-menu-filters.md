# T41-insights-anomalies-menu-filters: Anomalies period filter and menu engineering filters

| Field | Value |
|---|---|
| Route | `/insights` |
| Source | `dashboard/app/insights/page.tsx` |
| Flow | Read-only: period buttons, class KPI filter, category filter, empty states |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 22 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- Dev server http://localhost:3001, API http://localhost:3000/api/v1.

## Test data
- Run marker: QA-<runId> (read-only task; nothing created).
- Anomalies periods: 7, 14, 30. Menu periods: 30, 60, 90.

## Steps
### TC-01: Anomalies period buttons
1. Navigate to http://localhost:3001/insights?tab=anomalies.
2. Assert: the group with aria-label "الفترة" shows buttons "آخر 7 يومًا", "آخر 14 يومًا", "آخر 30 يومًا" and "آخر 7 يومًا" has class `on`.
3. Click "آخر 30 يومًا".
4. Assert: network request GET /admin/insights/anomalies?days=30 returns 200 and "آخر 30 يومًا" has class `on`.
5. Assert: either the text "لا حالات غير معتادة في هذه الفترة. ✓" is visible, or a table with headers الأهمية, المجال, الكاشير / الفرع, النسبة, الزملاء, المعتاد, العدد, القيمة, التفاصيل is visible.
6. Assert: the summary text contains "فُحص" followed by cashier and branch counts.
7. Click the summary "كيف تُرصد الحالات؟".
8. Assert: the list is expanded and contains the text "عجز الصندوق: عجز أكثر من 10 ر.س في ورديتين على الأقل وإجمالي 50 ر.س فأكثر."

### TC-02: Menu engineering KPI and category filters
1. Click tab "هندسة المنيو".
2. Assert: request GET /admin/insights/menu?days=30 returns 200; "آخر 30 يومًا" has class `on`.
3. Assert: 5 KPI buttons with labels نجوم, أحصنة عمل, ألغاز, تحتاج مراجعة, بلا تكلفة and hints مطلوبة ومربحة, مطلوبة وربحها أقل, مربحة وقليلة الطلب, قليلة الطلب والربح, لا وصفة بتكلفة.
4. Assert: table headers are الصنف, الفئة, التصنيف, الكمية, الحصة في الفئة, سعر الوحدة, تكلفة الوحدة, ربح الوحدة, الهامش, صافي المبيعات, التوصية.
5. Click "آخر 90 يومًا".
6. Assert: request GET /admin/insights/menu?days=90 returns 200.
7. Click the KPI "نجوم".
8. Assert: the KPI has class `on`; every visible row has the badge "نجوم" (or the row "لا أصناف" is shown when the count is 0).
9. Click the KPI "نجوم" again.
10. Assert: the `on` class is removed and the unfiltered rows return.
11. If the select aria-label "الفئة" has an option other than "كل الفئات", select it.
12. Assert: every visible row's الفئة cell equals the selected option.
13. Select "كل الفئات".
14. Assert: all rows are visible again.

## Assertions
- [ ] Period buttons trigger the correct API query and highlight state
- [ ] Anomalies shows either the exact empty text or the findings table
- [ ] KPI toggle filters and clears the class filter
- [ ] Category select filters rows
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T41-01-anomalies-30d.png
- T41-02-menu-star-filter.png

## Pass criteria
All Assert lines hold and API calls return 200.
