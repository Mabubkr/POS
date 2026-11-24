# T88-supply-purchase-orders-create: Purchase order tabs and draft creation

| Field | Value |
|---|---|
| Route | `/supply/purchase-orders` |
| Source | `dashboard/app/supply/purchase-orders/page.tsx` |
| Flow | Create draft purchase order, view detail, dismiss cancel |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 20 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json) at http://localhost:3001.
- At least one active supplier and one active inventory item exist; admin holds inventory.purchases.

## Test data
- Notes: `ملاحظات QA-<runId>`
- Delivery date: tomorrow (default)
- Price `12.5` and quantity `4` for the first row and first branch column

## Steps
### TC-01: Page and tabs
1. Navigate to http://localhost:3001/supply/purchase-orders.
2. Assert: title "أوامر الشراء للفروع"; button "+ أمر شراء"; tabs "المفتوحة", "بانتظار الفاتورة", "المُفوترة", "الكل".
3. Assert: table headers "الرقم", "المورد", "التوصيل", "الفروع المستلمة", "القيمة قبل الضريبة", "الحالة".
4. Click "الكل", then "المفتوحة". Assert: table shows rows or "لا أوامر هنا".

### TC-02: Create draft order
1. Click "+ أمر شراء". Assert: modal "أمر شراء للفروع" with fields "المورد", "تاريخ التوصيل", "آخر موعد لتعديل الفروع", "ملاحظات للمورد" and buttons "إلغاء", "حفظ كمسودة", "إرسال".
2. Assert: hint "فارغ = حتى الاستلام" is visible and "المورد" has a selected supplier.
3. Fill "ملاحظات للمورد" with `ملاحظات QA-<runId>`.
4. If the item table has no rows, choose an item in "إضافة صنف" (option "— اختر —" is default).
5. In the first row type `12.5` into the price input (aria-label starts "سعر ") and `4` into the first branch quantity input.
6. Assert: typing letters in these inputs is ignored (only digits and a dot are kept).
7. Click "حفظ كمسودة" (do NOT click "إرسال").
8. Assert: detail modal "أمر شراء <number>" opens showing the notes text, status badge "مسودة", the line with quantity for the chosen branch, and footer buttons "إلغاء الأمر" and "إرسال".

### TC-03: Cancel path
1. Click "إلغاء الأمر". In the browser dialog "إلغاء أمر الشراء؟" dismiss (Cancel).
2. Assert: badge still "مسودة".
3. Close the modal. Assert: the new order number is listed in tab "المفتوحة" with status "مسودة".

## Assertions
- [ ] Draft order is created with the exact notes text
- [ ] Dismissing the confirm leaves status unchanged
- [ ] Repeat controls ("تكرار") are NOT shown for DRAFT status
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- List; filled new order modal; detail modal.

## Pass criteria
Draft exists, was never sent or cancelled.
