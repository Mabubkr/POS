# T54-inventory-suppliers-payment-statement: Record a supplier payment and view the account statement

| Field | Value |
|---|---|
| Route | `/inventory/suppliers` |
| Source | `dashboard/app/inventory/suppliers/page.tsx` |
| Flow | Payment modal (bank), balance reduction, statement modal |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 24 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- T46 completed: supplier `QA-<runId> مورد ألبان` has a posted invoice `QAINV-<runId>` with balance 70.15 ر.س (not scoped to a branch, so the statement button is available).

## Test data
- Payment: amount 20.15, method "تحويل بنكي", date today, reference `QA-<runId>-PAY1`.
- Expected balance after payment: 50.00 ر.س.

## Steps
### TC-01: Record payment
1. Navigate to http://localhost:3001/inventory/suppliers.
2. Assert: row `QA-<runId> مورد ألبان` shows balance "70.15 ر.س" and buttons "كشف حساب", "سداد", "تعديل".
3. Click "سداد".
4. Assert: modal title "سداد للمورد QA-<runId> مورد ألبان"; method select default "تحويل بنكي" with other option "نقدًا"; date defaults to today; "تسجيل السداد" is disabled.
5. Enter 0 in "المبلغ (ر.س)".
6. Assert: "تسجيل السداد" remains disabled.
7. Enter 20.15; fill "المرجع" with `QA-<runId>-PAY1`.
8. Assert: "تسجيل السداد" is enabled.
9. Click "تسجيل السداد".
10. Assert: POST /admin/inventory/supplier-payments returns 201 with body amount 2015 (halalas), method BANK; the modal closes.
11. Assert: the row balance shows "50.00 ر.س".

### TC-02: Account statement
1. Click "كشف حساب" on the row.
2. Assert: GET /admin/inventory/suppliers/<id>/statement returns 200; modal title "كشف حساب: QA-<runId> مورد ألبان"; headers التاريخ, البيان, الرقم, مدين, دائن, الرصيد.
3. Assert: a line with البيان "فاتورة مشتريات" and a line "سداد" (with `(QA-<runId>-PAY1)` in muted text) are present; the footer "الرصيد المستحق" shows "50.00 ر.س".
4. Click "إغلاق".
5. Assert: modal closes.

### TC-03: Payment cancel path
1. Click "سداد", enter 5, click "إلغاء".
2. Assert: no POST /admin/inventory/supplier-payments request was sent and the balance is still "50.00 ر.س".
3. Assert: the footer row "إجمالي المستحق للموردين" equals the sum of all visible balances.

## Assertions
- [ ] Payment button gating (amount greater than 0)
- [ ] Balance decreases by exactly 20.15
- [ ] Statement lists invoice and payment, closing balance 50.00
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T54-01-payment-modal.png
- T54-02-statement-modal.png

## Pass criteria
Balance is 50.00 ر.س and statement shows both movements.
