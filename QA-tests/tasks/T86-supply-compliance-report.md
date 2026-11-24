# T86-supply-compliance-report: Franchise compliance report

| Field | Value |
|---|---|
| Route | `/supply/compliance` |
| Source | `dashboard/app/supply/compliance/page.tsx` |
| Flow | Read-only report with date filters and row expansion |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 12 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json) at http://localhost:3001.

## Test data
- Date range: from `2026-01-01`, to `2026-01-31`

## Steps
### TC-01: Page elements
1. Navigate to http://localhost:3001/supply/compliance.
2. Assert: title "التزام الامتياز بالتوريد"; inputs "من" and "إلى" visible; "من" defaults to 30 days ago.
3. Assert: explanatory text starting "للمواد الإلزامية فقط" and footer text "التقرير تقديري، ودقته من دقة وصفات المنيو" are visible.
4. Assert: table headers "الفرع", "شركة الامتياز", "مواد فيها فجوة", "القيمة التقديرية".
5. Assert: either rows exist (with badge "ملتزم" or a numeric badge), or the empty row "لا فروع امتياز، أو لا مواد إلزامية".

### TC-02: Filters and expand
1. Set "من" `2026-01-01` and "إلى" `2026-01-31`. Assert: table reloads and no error box shows.
2. If KPI "فروع فيها فجوة" and "قيمة التوريد المفقود (تقديري)" are shown (rows exist), assert both are visible.
3. If at least one row exists, click it. Assert: row has aria-expanded true and nested headers "المادة", "الاستهلاك النظري", "الرصيد أول الفترة", "المستلم من المنشأة", "الفجوة", "التغطية" or the text "لا استهلاك ولا توريد في الفترة" appears.
4. Click the row again. Assert: nested table collapses.

## Assertions
- [ ] Filters trigger reload
- [ ] Row expansion toggles
- [ ] Empty state text is exact
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Default view; expanded row (if data).

## Pass criteria
All assertions hold with no error box.
