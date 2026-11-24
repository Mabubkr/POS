# T87-supply-expiry-report: Expiry and batches report

| Field | Value |
|---|---|
| Route | `/supply/expiry` |
| Source | `dashboard/app/supply/expiry/page.tsx` |
| Flow | Read-only report with location and days filters |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 12 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json) at http://localhost:3001.
- At least one non-closed branch/location exists.

## Test data
- Days options: `3`, `14`, `60`

## Steps
### TC-01: Page elements
1. Navigate to http://localhost:3001/supply/expiry.
2. Assert: title "الصلاحية والدفعات"; select "الموقع" has at least one option; select "ينتهي خلال" has options "3 يوم", "7 يوم", "14 يوم", "30 يوم", "60 يوم" with "7 يوم" selected.
3. Assert: table headers "الصنف", "تاريخ الانتهاء", "المتبقي", "الكمية", "القيمة".
4. Assert: KPI labels "منتهٍ في الرصيد" and "ينتهي خلال 7 يوم" are visible after loading.
5. Assert: footer text starting "تاريخ الدفعة من الاستلام" is visible.

### TC-02: Change filters
1. Select "60 يوم" in "ينتهي خلال". Assert: KPI label becomes "ينتهي خلال 60 يوم".
2. Select "3 يوم". Assert: KPI label becomes "ينتهي خلال 3 يوم"; table shows rows or the text "لا دفعات تنتهي خلال 3 يوم".
3. If more than one location exists, choose the second in "الموقع". Assert: table reloads with no error box.
4. If rows exist, assert each "المتبقي" cell shows "منتهٍ منذ N يوم", "ينتهي اليوم" or "N يوم".

## Assertions
- [ ] KPI label follows the selected days
- [ ] Empty-state text is exact
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Default view; 3-day view.

## Pass criteria
All assertions hold with no error box.
