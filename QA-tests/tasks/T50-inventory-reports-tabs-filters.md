# T50-inventory-reports-tabs-filters: Inventory reports tabs and filters

| Field | Value |
|---|---|
| Route | `/inventory/reports` |
| Source | `dashboard/app/inventory/reports/page.tsx` |
| Flow | Read-only: valuation, item card, trial balance, journal |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 24 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- T42 and T46 completed (item `QA-<runId> حليب` has a posted purchase movement).

## Test data
- Item for the card: `QA-<runId> حليب`.
- Date range: first day of current month to today (defaults).

## Steps
### TC-01: Valuation tab
1. Navigate to http://localhost:3001/inventory/reports.
2. Assert: page title "تقارير المخزون"; tabs "تقييم المخزون" (active), "كرت الصنف", "ميزان المراجعة", "دفتر اليومية".
3. Assert: GET /admin/inventory/reports/valuation returns 200 (with branchId of the first branch).
4. Assert: the text "إجمالي قيمة المخزون:" is visible; card heading "القيمة حسب التصنيف" with headers التصنيف, الأصناف, تحت حد الطلب, القيمة, النسبة; card heading starting "تفاصيل الأصناف" with headers الصنف, التصنيف, الفرع, الكمية, متوسط التكلفة, القيمة; footer row "الإجمالي".
5. Select "كل الفروع" in the first select.
6. Assert: a new valuation request is sent without branchId and returns 200.
7. Select category `QA-<runId> ألبان` in the select aria-label "التصنيف".
8. Assert: the details heading becomes "تفاصيل الأصناف — QA-<runId> ألبان" and every visible row has التصنيف `QA-<runId> ألبان`.

### TC-02: Item card tab
1. Click tab "كرت الصنف".
2. Assert: the select shows "— اختر الصنف —" and no table is displayed.
3. Select `QA-<runId> حليب` and the first branch.
4. Assert: GET /admin/inventory/reports/item-card?itemId=<id>&branchId=<id>&from=<month start>&to=<today> returns 200.
5. Assert: headers التاريخ, الحركة, الكمية, تكلفة الوحدة, القيمة, الرصيد, قيمة الرصيد, المتوسط بعدها; a movement row labelled "شراء" is visible when the T46 branch equals the selected branch, otherwise "لا توجد حركات في الفترة".
6. Set "إلى" to a date before "من".
7. Assert: "لا توجد حركات في الفترة" is shown.

### TC-03: Trial balance and journal
1. Click tab "ميزان المراجعة".
2. Assert: GET /admin/inventory/reports/trial-balance returns 200; headers الحساب, مدين, دائن, الرصيد; the footer cell "الإجمالي" and a badge "متوازن" (class b-ok); the note "يشمل قيود المخزون والمشتريات والموردين وتكلفة المبيعات." is visible.
3. Click tab "دفتر اليومية".
4. Assert: GET /admin/inventory/reports/journal?page=1 returns 200; entries are shown as cards with memo and date, or the text "لا توجد قيود بعد".
5. Assert: if total entries exceed 50 the pager shows "صفحة 1 من N" with "الأحدث" disabled; otherwise no pager is present.

### TC-04: Trial balance for one branch (sync 2026-11-29)
1. In "ميزان المراجعة" choose a single branch that sent or received transfers in the period (e.g. "فرع العليا + المطبخ المركزي").
2. Assert: when debit and credit differ, the footer shows the badge "فرق تحويلات بين الفروع: <amount>" (class b-warn) with an explanation paragraph, NOT "غير متوازن".
3. Choose "كل الفروع" again. Assert: the badge is "متوازن" (class b-ok). "غير متوازن" (b-err) may only appear for all branches.

## Assertions
- [ ] Single-branch trial balance shows "فرق تحويلات بين الفروع" (warn) instead of "غير متوازن"
- [ ] Four tabs with exact labels
- [ ] Valuation totals, by-category and details tables rendered; category filter narrows rows
- [ ] Item card requires item selection; empty state text exact
- [ ] Trial balance shows "متوازن"
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T50-01-valuation.png
- T50-02-item-card.png
- T50-03-trial-balance.png
- T50-04-journal.png

## Pass criteria
All tabs load with 200 responses and every Assert holds.
