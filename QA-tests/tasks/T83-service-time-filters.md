# T83-service-time-filters: Service time report filters and tables

| Field | Value |
|---|---|
| Route | `/service-time` |
| Source | `dashboard/app/service-time/page.tsx` |
| Flow | Read-only report: period, date, order type filters, KPI cards, tables |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 16 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json) at http://localhost:3001.

## Test data
- Order types: "درايف ثرو" (default), "كل أنواع الطلب", "سفري"
- Dates: from `2026-01-01`, to `2026-01-02`

## Steps
### TC-01: Default view
1. Navigate to http://localhost:3001/service-time.
2. Assert: title "وقت الخدمة"; period buttons "اليوم", "أمس", "7 أيام", "30 يومًا"; "7 أيام" highlighted.
3. Assert: the order type select (aria-label "نوع الطلب") has value "درايف ثرو" selected and an option "كل أنواع الطلب".
4. Assert: explanatory text starting "أخذ الطلب: من أول صنف حتى الدفع." is visible.
5. Wait for loading text "جارٍ التحميل…" to disappear.
6. Assert: KPI labels "متوسط الخدمة الإجمالي", "أخذ الطلب", "التحضير والتسليم", "الطلبات / السيارات", "تجاوزت 5 دقائق" are visible.
7. Assert: card headings "متوسط الخدمة حسب الساعة", "الفروع الأبطأ", "حسب الفرع" visible and table headers "الفرع", "الطلبات", "السيارات", "أخذ الطلب", "التسليم", "الإجمالي", "90% خلال", "فوق 5 د" visible.
8. Assert: heading "حسب نوع الطلب" is NOT visible (a type is selected).

### TC-02: Change filters
1. Select "كل أنواع الطلب" in "نوع الطلب". Assert: either heading "حسب نوع الطلب" appears (when more than one type has data) or remains hidden; no error box.
2. Click "اليوم". Assert: "اليوم" highlighted; "من" and "إلى" inputs both equal today's business date.
3. Set "من" `2026-01-01` and "إلى" `2026-01-02`. Assert: no period button is highlighted.
4. Assert: if no data, the table row text "لا توجد طلبات بأوقات خدمة في هذه الفترة" is shown.
5. Select "سفري". Assert: table reloads without error and the page header export info contains "سفري".
6. Click "30 يومًا". Assert: "30 يومًا" highlighted.

## Assertions
- [ ] KPIs, charts and branch table render for the default range
- [ ] Empty-state text appears for a period with no data
- [ ] "من" input max equals "إلى" value and "إلى" input min equals "من" value
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- Default view; empty period view.

## Pass criteria
All assertions hold and no error box appears.
