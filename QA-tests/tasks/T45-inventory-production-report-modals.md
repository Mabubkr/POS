# T45-inventory-production-report-modals: Production report filters and plan/complete cancel paths

| Field | Value |
|---|---|
| Route | `/inventory/production` |
| Source | `dashboard/app/inventory/production/page.tsx` |
| Flow | Report tab filters, plan modal validation, cancel and delete-cancel paths |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 26 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- T44 completed (a posted order for `QA-<runId> صوص` exists).

## Test data
- Plan quantity for draft: 250 مل of `QA-<runId> صوص`, notes `QA-<runId> مسودة`.
- Report range: from the first day of the current month to today.

## Steps
### TC-01: Plan modal validation
1. Navigate to http://localhost:3001/inventory/production and click "+ أمر تصنيع".
2. Assert: "إنشاء الأمر" is disabled.
3. Select the product `QA-<runId> صوص`; set "الكمية المخططة (مل)" to 0.
4. Assert: "إنشاء الأمر" is disabled (quantity must be greater than 0).
5. Set the quantity to 250.
6. Assert: "إنشاء الأمر" is enabled; the text "تكلفة الوحدة التقديرية" is visible.
7. Click "إلغاء".
8. Assert: modal closes and no POST /admin/inventory/production/orders was sent.

### TC-02: Draft order, close and delete-cancel
1. Click "+ أمر تصنيع", select `QA-<runId> صوص`, set 250, fill "ملاحظات" with `QA-<runId> مسودة`, click "إنشاء الأمر".
2. Assert: the completion modal opens; click "إغلاق (يبقى قيد التنفيذ)".
3. Assert: the tab label reads "أوامر التصنيع (1 قيد التنفيذ)" or a count that includes this draft; a row with note `QA-<runId> مسودة` and badge "قيد التنفيذ" shows "—" under التكلفة.
4. Click "حذف" on that row.
5. Assert: confirm dialog text "حذف أمر التصنيع؟"; dismiss (cancel) it; assert no DELETE request is sent and the row remains.
6. Click "تنفيذ وإكمال" on the row, then "إغلاق (يبقى قيد التنفيذ)".
7. Assert: the row remains with status "قيد التنفيذ".

### TC-03: Report tab
1. Click tab "تقرير الإنتاج والانحرافات".
2. Assert: GET /admin/inventory/reports/production?from=<month start>&to=<today> returns 200.
3. Assert: KPI labels "أوامر مكتملة", "تكلفة الإنتاج", "الانحراف عن القياسي", "التكاليف الإضافية" are visible; "أوامر مكتملة" value is at least 1.
4. Assert: card headings "حسب الصنف المنتج", "استهلاك المكونات: القياسي مقابل الفعلي", "الأوامر المكتملة" are visible; a row `QA-<runId> صوص` appears under the first and last cards.
5. Set "إلى" date to a date earlier than the "من" date (the first day of the month minus 1 day).
6. Assert: request returns 200 and the empty text "لا توجد أوامر مكتملة في الفترة" is shown in "حسب الصنف المنتج".
7. Restore the "إلى" date to today and select the first branch in the branch select.
8. Assert: a new request includes the `branchId` query param.

## Assertions
- [ ] "إنشاء الأمر" disabled for empty product or zero quantity
- [ ] Cancelled delete confirm sends no DELETE
- [ ] Report KPIs and three sections present with correct filter queries
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T45-01-plan-validation.png
- T45-02-draft-row.png
- T45-03-report-tab.png

## Pass criteria
All Assert lines hold; the draft order remains undeleted and the report shows the T44 order.
