# T29-franchise-fees-list-issue: Franchise fees list, statement modal and issue statement

| Field | Value |
|---|---|
| Route | `/franchise-fees` |
| Source | `dashboard/app/franchise-fees/page.tsx` |
| Flow | Verify list, open statement, issue, save SAP number |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 20 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- At least one franchisee exists with branches. The default month (previous month) is complete and has no issued statement for that franchisee (badge "جاهز للإصدار"). If all are already issued, skip TC-03 issue step and run only the SAP step.
- Correction (2026-11-24): a franchisee on a quarterly period is "ready" only at quarter end (e.g. month 2026-09), so for TC-03 use a franchisee whose period is monthly, or set the month input to a completed quarter-end month. Issuing a statement requires the franchisee to have a linked branch; cancelling is refused (400) while a SAP number is saved, so clear the SAP number first in TC-05 if the cancel is actually confirmed.

## Test data
- SAP invoice number: `QA-<runId>-SAP-001`

## Steps
### TC-01: List elements
1. Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
2. Navigate to http://localhost:3001/franchise-fees.
3. Assert: title "مستحقات الامتياز"; month input "الشهر" defaults to the previous month.
4. Assert: KPI labels "صافي مبيعات فروع الامتياز", "الإتاوة", "الدعاية والإعلان", "المستحق شامل الضريبة", "الكشوف الصادرة" are visible.
5. Assert: headers "الكود", "شركة الامتياز", "الفترة", "الفروع", "صافي المبيعات", "الإتاوة", "حد الدعاية", "الدعاية", "الضريبة", "المستحق", "الكشف".
6. Assert: when there are no franchisees the row text "لا توجد شركات امتياز. أضفها من «الفروع ← شركات الامتياز» واربط بها فروعها." shows.

### TC-02: Open statement
1. Click the first franchisee row.
2. Assert: modal titled "كشف مستحقات — <franchisee name>" opens with "كشف مستحقات الامتياز", "المبيعات والمستحقات حسب الفرع", "ملخص المستحق" and rows "الإتاوة", "الدعاية والإعلان", "الإجمالي قبل الضريبة", "المستحق شامل الضريبة".
3. Assert: buttons "طباعة / PDF" and "إغلاق" exist.
4. Assert: sum of the "الإجمالي" row equals the summary values.

### TC-03: Issue statement
1. In a row with badge "جاهز للإصدار", open the modal; Assert "مسودة غير صادرة" is shown.
2. Click "إصدار الكشف".
3. Assert: POST /api/v1/admin/franchise-fees/issue with body month and franchiseeId returns 2xx.
4. Assert: the list row badge changes to the statement number and KPI "الكشوف الصادرة" increments by 1.

### TC-04: Save SAP number
1. Open the issued row modal.
2. Assert: input placeholder "رقم فاتورة SAP" and "حفظ رقم SAP" is disabled while unchanged.
3. Type `QA-<runId>-SAP-001`; click "حفظ رقم SAP".
4. Assert: PUT /admin/franchise-fees/<id>/sap returns 2xx and the list shows "SAP QA-<runId>-SAP-001" under the badge.

### TC-05: Cancel statement dismissed
1. In the issued modal click "إلغاء الكشف".
2. Assert: a prompt "سبب إلغاء الكشف (لإعادة إصداره بأرقام محدثة):" appears; dismiss it (Cancel).
3. Assert: no DELETE request is sent and the badge remains.

## Assertions
- [ ] KPIs and headers present
- [ ] Issue and SAP save work
- [ ] Cancel dismissal sends nothing
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- List
- Statement modal
- Issued row with SAP

## Pass criteria
All TCs pass (TC-03 may be skipped only per Preconditions).
