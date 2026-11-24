# T51-inventory-stock-opening-create-post: Opening balance document as draft then post

| Field | Value |
|---|---|
| Route | `/inventory/stock` |
| Source | `dashboard/app/inventory/stock/page.tsx` |
| Flow | Create OPENING draft, post from list, create and post directly |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 26 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- T42 completed: active items `QA-<runId> حليب` (مل) and `QA-<runId> أكياس` (حبة) exist. At least one branch exists.

## Test data
- Document 1 (draft then post from list): first branch, notes `QA-<runId> افتتاحي 1`, line `QA-<runId> حليب` quantity 5000, unit cost 0.005 (value 25.00 ر.س).
- Document 2 (save and post): notes `QA-<runId> افتتاحي 2`, line `QA-<runId> أكياس` quantity 400, unit cost 0.5 (value 200.00 ر.س).

## Steps
### TC-01: Draft opening balance
1. Navigate to http://localhost:3001/inventory/stock.
2. Assert: page title "حركات المخزون"; tabs "رصيد افتتاحي", "جرد" (active), "هالك", "تحويل بين الفروع"; the hint "إدخال الكميات المعدودة؛ الفرق يُسوّى بمتوسط التكلفة" is visible.
3. Click tab "رصيد افتتاحي".
4. Assert: the hint "إدخال الكميات الموجودة عند بدء النظام بتكلفتها" is visible and the primary button reads "+ رصيد افتتاحي".
5. Click "+ رصيد افتتاحي".
6. Assert: modal title "رصيد افتتاحي"; headers الصنف, الكمية, تكلفة الوحدة (ر.س); the note "مثال: الدجاج بالجرام وتكلفة الكيلو 22 ر.س ← تكلفة الوحدة 0.022" is visible.
7. Fill "ملاحظات" with `QA-<runId> افتتاحي 1`.
8. In line 1 select `QA-<runId> حليب`.
9. Assert: unit text "مل" appears beside the quantity and the cost placeholder is "لكل مل".
10. Enter quantity 5000 and unit cost 0.005.
11. Click "حفظ كمسودة".
12. Assert: POST /admin/inventory/documents returns 201 and the modal closes.
13. Assert: a row appears with number `OP-...` style code, البيان "1 صنف", note `QA-<runId> افتتاحي 1`, القيمة "—", badge "مسودة", and buttons "ترحيل" and "حذف".

### TC-02: Post from list
1. Click "ترحيل" on that row and accept the confirm dialog "ترحيل المستند؟".
2. Assert: POST /admin/inventory/documents/<id>/post returns 200/201.
3. Assert: the row shows القيمة "25.00 ر.س", badge "مرحّل" and no action buttons.

### TC-03: Save and post directly
1. Click "+ رصيد افتتاحي", fill "ملاحظات" `QA-<runId> افتتاحي 2`, select `QA-<runId> أكياس`, quantity 400, unit cost 0.5.
2. Click "+ صنف".
3. Assert: a second empty line appears; click its "✕" (aria-label "حذف") and assert the line count returns to 1.
4. Click "حفظ وترحيل" and accept the confirm "ترحيل المستند؟ لا يمكن تعديله بعد ذلك.".
5. Assert: POST /admin/inventory/documents then POST /admin/inventory/documents/<id>/post succeed and the modal closes.
6. Assert: the row for `QA-<runId> افتتاحي 2` shows القيمة "200.00 ر.س" and badge "مرحّل".
7. Navigate to http://localhost:3001/inventory.
8. Assert: row `QA-<runId> حليب` shows balance "5,000 مل" and row `QA-<runId> أكياس` shows "400 حبة" for branch filter = the first branch.

## Assertions
- [ ] Draft shows "مسودة" and value "—"; posted shows exact values 25.00 and 200.00
- [ ] Balances on /inventory match posted quantities
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T51-01-opening-form.png
- T51-02-draft-row.png
- T51-03-posted-rows.png

## Pass criteria
Both documents end "مرحّل" with the expected values and stock balances reflect them.
