# T02-dashboard-filters-presets: Dashboard period presets and filters

| Field | Value |
|---|---|
| Route | `/` |
| Source | `dashboard/app/page.tsx` |
| Flow | Period presets, date inputs, branch filter |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 16 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- At least one branch exists.

## Test data
- Run marker: QA-<runId>.
- Custom range: from 2026-01-01 to 2026-01-07 (7 days).

## Steps
### TC-01: Period presets
1. Navigate to http://localhost:3001/.
2. Assert: the preset buttons "اليوم", "أمس", "7 أيام", "30 يومًا", "هذا الشهر" and "الشهر الماضي" are visible inside the group labelled "الفترة".
3. Assert: the button "اليوم" has class "on".
4. Click "7 أيام".
5. Assert: the button "7 أيام" has class "on" and "اليوم" does not.
6. Assert: the "من" date input value is 6 days before the "إلى" date input value.
7. Click "30 يومًا".
8. Assert: the "من" date input is 29 days before the "إلى" input.
9. Assert: the heading "اتجاه المبيعات اليومية" is visible on the overview tab.
10. Click "اليوم".
11. Assert: the heading "المبيعات خلال اليوم" is visible.

### TC-02: Custom date range and compare note
1. Set the "من" input to 2026-01-01 and the "إلى" input to 2026-01-07.
2. Assert: no preset button has class "on".
3. Assert: the compare note reads "مقارنة بـ 2025-12-25 ← 2025-12-31".
4. Assert: the "من" input has max=2026-01-07 and the "إلى" input has min=2026-01-01.

### TC-03: Branch filter
1. Assert: the select labelled "الفرع" has the first option "كل الفروع".
2. Select the first branch option other than "كل الفروع".
3. Assert: the request GET /admin/reports/sales is sent with a branchId query parameter and returns 200.
4. Select "كل الفروع".
5. Assert: the next GET /admin/reports/sales request has no branchId parameter.

## Assertions
- [ ] Presets switch the date inputs and the active class
- [ ] Compare note shows the previous period of equal length
- [ ] Branch filter adds/removes branchId in the request
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T02-preset-7-days.png
- T02-custom-range.png

## Pass criteria
All TC assertions hold.
