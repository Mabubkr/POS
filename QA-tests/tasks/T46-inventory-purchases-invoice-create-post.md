# T46-inventory-purchases-invoice-create-post: Create a purchase invoice as draft, edit, then post

| Field | Value |
|---|---|
| Route | `/inventory/purchases` |
| Source | `dashboard/app/inventory/purchases/page.tsx` |
| Flow | Create supplier, save draft invoice with discount and charges, edit, post, view |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 34 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json).
- T42 completed: item `QA-<runId> حليب` (base مل, purchase unit لتر, factor 1000) exists. At least one branch exists.

## Test data
- Supplier (created here): name `QA-<runId> مورد ألبان`, الجوال 0500000000, مدة السداد 30.
- Invoice: رقم فاتورة المورد `QAINV-<runId>`, line 1: `QA-<runId> حليب`, unit لتر, quantity 10, price 5.00, discount 0, VAT 15%.
- Invoice discount 2, extra charges 3, charges VAT 0.45, notes `QA-<runId> فاتورة`.
- Expected: lines subtotal 50.00; discount -2.00; charges 3.00; VAT = (50-2)*15% + 0.45 = 7.65; total 58.65 ر.س.

## Steps
### TC-01: Supplier prerequisite
1. Navigate to http://localhost:3001/inventory/suppliers, click "+ مورد".
2. Fill "الاسم *" with `QA-<runId> مورد ألبان`, "الجوال" 0500000000, "مدة السداد (أيام)" 30; click "حفظ".
3. Assert: POST /admin/inventory/suppliers returns 201 and the row appears with "30 يوم".

### TC-02: Save a draft invoice
1. Navigate to http://localhost:3001/inventory/purchases.
2. Assert: page title "المشتريات"; buttons "استيراد من Excel" and "+ فاتورة مشتريات" enabled; tabs "فواتير المشتريات" and "مرتجعات المشتريات".
3. Click "+ فاتورة مشتريات".
4. Assert: modal "فاتورة مشتريات جديدة".
5. Select "المورد *" = `QA-<runId> مورد ألبان`; keep the default "الفرع المستلم *".
6. Fill "رقم فاتورة المورد" with `QAINV-<runId>`.
7. In line 1 select item `QA-<runId> حليب`.
8. Assert: the unit select shows "لتر (1000 مل)" and is enabled.
9. Fill quantity 10 and price 5.
10. Assert: the line "الصافي" shows "50.00 ر.س", "الضريبة" shows "7.50 ر.س", "الإجمالي" shows "57.50 ر.س" and "تكلفة الوحدة الأساسية" shows "0.005000 ر.س/مل".
11. Fill "خصم على الفاتورة (ر.س، قبل الضريبة)" 2, "مصاريف إضافية تُحمّل على التكلفة — شحن، تحميل (ر.س، قبل الضريبة)" 3, "ضريبة المصاريف الإضافية (ر.س)" 0.45, "ملاحظات" `QA-<runId> فاتورة`.
12. Assert: totals box shows "مجموع الأسطر" 50.00 ر.س, "الخصم" -2.00 ر.س, "المصاريف الإضافية" 3.00 ر.س, "ضريبة المدخلات" 7.65 ر.س, "المستحق للمورد" 58.65 ر.س.
13. Click "حفظ كمسودة".
14. Assert: POST /admin/inventory/purchase-invoices returns 201; the modal closes.
15. Assert: table row with `QAINV-<runId>`, supplier `QA-<runId> مورد ألبان`, total "58.65 ر.س", badge "مسودة" and buttons "تعديل" and "حذف".

### TC-03: Edit and post
1. Click "تعديل" on the row.
2. Assert: modal title "تعديل فاتورة مشتريات" and quantity shows 10.
3. Change quantity to 12 and click "حفظ كمسودة".
4. Assert: PUT /admin/inventory/purchase-invoices/<id> returns 200; the list total updates to "70.15 ر.س" (lines 60.00 - discount 2.00 + charges 3.00 + VAT 9.15).
5. Click "تعديل" again, click "حفظ وترحيل"; accept the confirm dialog (text begins "ترحيل الفاتورة؟").
6. Assert: PUT then POST /admin/inventory/purchase-invoices/<id>/post both succeed.
7. Assert: the row now shows badge "مرحّل" and buttons "عرض" and "مرتجع" (no "تعديل"/"حذف").
8. Click "عرض".
9. Assert: modal title starts with "فاتورة" and ends with "— QA-<runId> مورد ألبان"; row for `QA-<runId> حليب`; totals box includes "المستحق للمورد".
10. Click "إغلاق".

## Assertions
- [ ] Preview math matches the stated expected values
- [ ] Draft saved, edited and posted with status badges "مسودة" then "مرحّل"
- [ ] Posted invoice offers "عرض" and "مرتجع" only
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- T46-01-invoice-form-preview.png
- T46-02-draft-row.png
- T46-03-posted-view.png

## Pass criteria
Invoice `QAINV-<runId>` ends in status "مرحّل" and the view modal totals equal the previewed total.
