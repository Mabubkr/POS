# T23-days-list-filters: End-of-day list, period filters and KPIs

| Field | Value |
|---|---|
| Route | `/days` |
| Source | `dashboard/app/days/page.tsx` |
| Flow | Verify visible elements, period buttons, date range inputs, empty state |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 14 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).

## Test data
- Far-past empty range: from `2000-01-01` to `2000-01-07`

## Steps
### TC-01: Page elements
1. Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
2. Navigate to http://localhost:3001/days.
3. Assert: title "نهاية اليوم" is visible.
4. Assert: period buttons "اليوم", "أمس", "7 أيام", "30 يومًا" exist and "7 أيام" is active by default.
5. Assert: labels "من" and "إلى" date inputs exist; the "إلى" value is today (business date) and "من" is 6 days earlier.
6. Assert: KPI labels "صافي المبيعات", "المرتجعات", "ضريبة المخرجات", "عجز / زيادة الصندوق", "أيام مفتوحة" are visible.
7. Assert: table headers "يوم العمل", "الفرع", "البداية", "النهاية", "الورديات", "المبيعات", "المرتجعات", "الصافي", "الضريبة", "فرق الصندوق", "الحالة" are visible.
8. Assert: the explanatory paragraph beginning "يبدأ يوم العمل" is visible.

### TC-02: Period buttons
1. Click "اليوم".
2. Assert: both date inputs equal today and "اليوم" is active.
3. Click "أمس".
4. Assert: both date inputs equal yesterday.
5. Click "30 يومًا".
6. Assert: "من" is 29 days before "إلى".

### TC-03: Empty state
1. Set "من" to `2000-01-01` and "إلى" to `2000-01-07`.
2. Assert: the table shows "لا توجد أيام عمل في هذه الفترة".
3. Assert: KPI "أيام مفتوحة" shows 0.

## Assertions
- [ ] Headers and KPIs present
- [ ] Period buttons set date inputs correctly
- [ ] Empty state text exact
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Default view
- Empty state

## Pass criteria
All TCs pass.
