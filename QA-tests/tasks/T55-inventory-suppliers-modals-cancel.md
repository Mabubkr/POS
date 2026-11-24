# T55-inventory-suppliers-modals-cancel: Supplier modal cancel paths and field behaviour

| Field | Value |
|---|---|
| Route | `/inventory/suppliers` |
| Source | `dashboard/app/inventory/suppliers/page.tsx` |
| Flow | Cancel new supplier, cancel edit, LTR fields, modal close buttons |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 16 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- Supplier `QA-<runId> مورد ألبان` exists (T46).

## Test data
- Discarded supplier name: `QA-<runId> مورد ملغي`.
- Discarded edit value: الجوال `0599999999`.

## Steps
### TC-01: Cancel new supplier
1. Navigate to http://localhost:3001/inventory/suppliers and click "+ مورد".
2. Fill "الاسم *" with `QA-<runId> مورد ملغي` and "مدة السداد (أيام)" with 45.
3. Assert: fields الرقم الضريبي, السجل التجاري, الجوال, البريد and مدة السداد have dir="ltr"; الاسم and العنوان have no dir attribute.
4. Click "إلغاء".
5. Assert: modal closes, no POST /admin/inventory/suppliers request was sent, and no row `QA-<runId> مورد ملغي` exists.

### TC-02: Cancel edit
1. Click "تعديل" on `QA-<runId> مورد ألبان`.
2. Assert: modal "تعديل مورد" shows the stored phone.
3. Change "الجوال" to 0599999999 and click "إلغاء".
4. Assert: no PUT request was sent and the row phone is unchanged.
5. Reopen "تعديل" and assert "الجوال" shows the original stored value, not 0599999999; click "إلغاء".

### TC-03: Statement and payment modals open and close
1. Click "كشف حساب" then "إغلاق".
2. Click "سداد" then "إلغاء".
3. Assert: after each action the modal is removed from the page and no write request (POST/PUT/DELETE) was sent.

## Assertions
- [ ] Cancel discards new and edited values
- [ ] LTR direction on numeric/contact fields
- [ ] No writes during cancel flows
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T55-01-supplier-modal-ltr.png

## Pass criteria
No supplier data changes during the task.
