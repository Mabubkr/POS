# T47-inventory-purchases-validation-modals: Purchases returns tab, import modal and cancel paths

| Field | Value |
|---|---|
| Route | `/inventory/purchases` |
| Source | `dashboard/app/inventory/purchases/page.tsx` |
| Flow | Return modal validation, draft delete cancel, returns tab, form cancel |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 26 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- T46 completed: posted invoice `QAINV-<runId>` for `QA-<runId> حليب` exists.

## Test data
- Draft invoice (created here): supplier `QA-<runId> مورد ألبان`, رقم فاتورة المورد `QAINV-<runId>-D`, item `QA-<runId> حليب` quantity 1, price 5.
- Return reason: `QA-<runId> تالف`.

## Steps
### TC-01: Invoice form cancel and draft delete cancel
1. Navigate to http://localhost:3001/inventory/purchases and click "+ فاتورة مشتريات".
2. Fill "رقم فاتورة المورد" with `QAINV-<runId>-D`, select the line item `QA-<runId> حليب`, quantity 1, price 5.
3. Click "إلغاء".
4. Assert: modal closes and no POST /admin/inventory/purchase-invoices request is sent.
5. Click "+ فاتورة مشتريات" again, fill the same data and click "حفظ كمسودة".
6. Assert: the row `QAINV-<runId>-D` has badge "مسودة".
7. Click "حذف" on it.
8. Assert: confirm text "حذف المسودة؟"; dismiss (cancel) it; no DELETE request is sent and the row remains.
9. Click "تعديل", then "إلغاء".
10. Assert: the row still exists unchanged.
11. In the editor, the "+ سطر" button adds a second line and the "✕" (aria-label "حذف") removes it; verify the line count goes 1 → 2 → 1 (open "تعديل" again for this check, then "إلغاء").

### TC-02: Return modal validation (posted invoice)
1. Click "مرتجع" on the row `QAINV-<runId>`.
2. Assert: GET /admin/inventory/purchase-invoices/<id>/returnable returns 200; modal title starts with "مرتجع من الفاتورة" and contains "— QA-<runId> مورد ألبان".
3. Assert: "حفظ كمسودة" and "حفظ وترحيل" are disabled (no quantity entered).
4. Read "المتبقي" from the quantity placeholder "حتى <N>" and enter a quantity larger than N (for example N+1).
5. Assert: the error box shows `الكمية في "QA-<runId> حليب" أكبر من المتبقي في الفاتورة أو من الرصيد` and both save buttons are disabled.
6. Enter 100 (مل), fill "السبب" with `QA-<runId> تالف`.
7. Assert: the footnote shows "التكلفة التقديرية للمرتجع:" with a value greater than 0 and "حفظ كمسودة" is enabled when 100 does not exceed remaining and on-hand.
8. Click "حفظ كمسودة".
9. Assert: POST /admin/inventory/purchase-invoices/<id>/returns returns 201; the page switches to the tab "مرتجعات المشتريات".

### TC-03: Returns tab and import modal
1. Assert: the returns table headers are الرقم, الفاتورة الأصلية, المورد, التاريخ, المسترد من المورد, المخصوم من المخزون, فرق مرحّل, الحالة.
2. Assert: a row with الفاتورة الأصلية showing the T46 invoice number has badge "مسودة" and amounts "—"; buttons "ترحيل" and "حذف".
3. Click "ترحيل" and dismiss the confirm (text begins "ترحيل المرتجع؟"); assert no POST /post request is sent and the badge stays "مسودة".
4. Do not click "حذف" on the return row (the action has no confirm dialog and is destructive).
5. Click tab "فواتير المشتريات", then "استيراد من Excel".
6. Assert: the import modal/panel opens; close it using its close or cancel button.

## Assertions
- [ ] Cancelled invoice form and cancelled draft delete send no write requests
- [ ] Return modal blocks quantity above remaining
- [ ] Draft return created and listed with status "مسودة"
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T47-01-return-modal-error.png
- T47-02-returns-tab.png

## Pass criteria
All Assert lines hold; no posted data is changed (return left as draft).
