# T53-inventory-suppliers-create-edit: Create and edit a supplier

| Field | Value |
|---|---|
| Route | `/inventory/suppliers` |
| Source | `dashboard/app/inventory/suppliers/page.tsx` |
| Flow | Create supplier with all fields, verify row, edit, deactivate |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 22 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- No supplier named `QA-<runId> مورد خضار` exists.

## Test data
- Name `QA-<runId> مورد خضار`, الرقم الضريبي `300000000000003`, السجل التجاري `1010000000`, الجوال `0555000111`, البريد `qa-<runId>@example.com`, العنوان `الرياض QA-<runId>`, مدة السداد (أيام) `15`.
- Edit: مدة السداد `0`, الجوال `0555000222`.

## Steps
### TC-01: Create supplier
1. Navigate to http://localhost:3001/inventory/suppliers.
2. Assert: page title "الموردون"; button "+ مورد"; headers المورد, الرقم الضريبي, الجوال, مدة السداد, الرصيد المستحق.
3. Click "+ مورد".
4. Assert: modal "مورد جديد" with fields الاسم *, الرقم الضريبي, السجل التجاري, الجوال, البريد, العنوان, مدة السداد (أيام) (default 0) and the checkbox "نشط" checked.
5. Fill every field with the Test data values.
6. Click "حفظ".
7. Assert: POST /admin/inventory/suppliers returns 201 and the modal closes.
8. Assert: a row appears with strong text `QA-<runId> مورد خضار`, VAT `300000000000003`, phone `0555000111`, مدة السداد "15 يومًا" and balance "0.00 ر.س" (muted).
9. Assert: the footer row "إجمالي المستحق للموردين" is visible.

### TC-02: Edit supplier
1. Click "تعديل" on the row.
2. Assert: modal title "تعديل مورد" with all values preloaded.
3. Set مدة السداد to 0 and الجوال to 0555000222; click "حفظ".
4. Assert: PUT /admin/inventory/suppliers/<id> returns 200.
5. Assert: the row shows مدة السداد "نقدًا" and phone `0555000222`.

### TC-03: Deactivate
1. Click "تعديل", uncheck "نشط", click "حفظ".
2. Assert: the row has class `dim` (visually dimmed).
3. Navigate to http://localhost:3001/inventory/purchases, click "+ فاتورة مشتريات".
4. Assert: the "المورد *" select does not list `QA-<runId> مورد خضار`; click "إلغاء".

## Assertions
- [ ] Supplier row shows all entered fields
- [ ] Payment term "15 يومًا" becomes "نقدًا" after edit to 0
- [ ] Inactive supplier hidden from purchase invoice supplier list
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T53-01-supplier-form.png
- T53-02-supplier-row.png

## Pass criteria
Supplier exists, edited and inactive at end of run.
