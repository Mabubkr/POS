# T30-franchise-fees-month-filter: Month filter and estimated (incomplete period) statement

| Field | Value |
|---|---|
| Route | `/franchise-fees` |
| Source | `dashboard/app/franchise-fees/page.tsx` |
| Flow | Change month, verify incomplete-period labels and no issue button |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 10 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- At least one active franchisee.

## Test data
- Current month (YYYY-MM of today in Asia/Riyadh); far-past month `2000-01`

## Steps
### TC-01: Current month is estimated
1. Navigate to http://localhost:3001/franchise-fees.
2. Set "الشهر" to the current month.
3. Assert: GET /api/v1/admin/franchise-fees?month=<current month> returns 200.
4. Assert: each row shows under "الفترة" the text "لم تنتهِ" and under "الكشف" the badge "تقديري" (rows not issued).
5. Click the first row.
6. Assert: warning "الفترة لم تنتهِ بعد: الأرقام تقديرية حتى آخر يوم فيها، ويُصدر الكشف بعد انتهائها." shows and no "إصدار الكشف" button exists.
7. Click "إغلاق".

### TC-02: Far-past month
1. Set "الشهر" to `2000-01`.
2. Assert: KPIs show zero amounts and "الكشوف الصادرة" shows "0 من N" with N equal to the visible rows.
3. Assert: rows with zero sales and no statement are hidden unless the franchisee is active.

## Assertions
- [ ] Estimated badge and warning for the current month
- [ ] No issue button for incomplete period
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Current month list
- Estimated modal

## Pass criteria
All TCs pass.
