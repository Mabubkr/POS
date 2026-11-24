# T01-dashboard-overview-kpis: Dashboard overview, KPIs and tabs

| Field | Value |
|---|---|
| Route | `/` |
| Source | `dashboard/app/page.tsx` |
| Flow | Read-only: key elements, KPI tiles, tabs |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 14 |

## Preconditions
- Dev server at http://localhost:3001 and API at http://localhost:3000/api/v1 are running.
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).

## Test data
- Run marker: QA-<runId> (no records are created by this task).

## Steps
### TC-01: Page header and KPI tiles
1. Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
2. Navigate to http://localhost:3001/.
3. Assert: the page title "لوحة القيادة" is visible.
4. Assert: the KPI tiles with labels "صافي المبيعات (شامل الضريبة)", "عدد الطلبات", "متوسط الفاتورة", "الخصومات" and "الطلبات الملغاة" are visible.
5. Assert: the fourth KPI tile shows either "مجمل الربح" or "ضريبة القيمة المضافة".
6. Assert: the note beginning "مقارنة بـ" is visible in the toolbar.

### TC-02: Tabs
1. Assert: the tabs "نظرة عامة", "المبيعات", "الأصناف", "القنوات والدفع" and "الربحية" are visible and "نظرة عامة" has aria-selected=true.
2. Assert: the cards "قنوات البيع", "طرق الدفع", "الأصناف الأكثر مبيعًا" and "التصنيفات" are visible on the overview tab.
3. Click tab "المبيعات".
4. Assert: the headings "المبيعات حسب الساعة", "المبيعات حسب الفرع", "المبيعات اليومية" and "المبيعات حسب الكاشير" are visible.
5. Click tab "الأصناف".
6. Assert: the heading "الأصناف الأكثر مبيعًا" and the footnote "الحصة من مجموع أعلى 20 صنفًا." are visible.
7. Click tab "القنوات والدفع".
8. Assert: the headings "توزيع المبيعات على القنوات" and "تفاصيل القنوات ومزودي التوصيل" are visible.
9. Click tab "الربحية".
10. Assert: the heading "قائمة الربح المختصرة" and the table rows "صافي المبيعات (قبل الضريبة وبعد الخصم)", "تكلفة المبيعات (المكونات المستهلكة)", "مجمل الربح" and "نسبة تغطية الوصفات" are visible.

## Assertions
- [ ] Title "لوحة القيادة" and the five tabs are rendered
- [ ] KPI tiles render with currency values
- [ ] Each tab shows its expected headings
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T01-overview.png (overview tab)
- T01-profit-tab.png (profit tab)

## Pass criteria
All TC assertions hold and no console errors occur.
