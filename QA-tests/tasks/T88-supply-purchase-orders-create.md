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

### TC-04: Receive prices awaiting approval (sync 2026-11-29)
Precondition: a branch received a purchase order line at a price different from the order (cashier "استلام" with a reason) while the setting is "يحتاج اعتمادًا". If none exists, skip with BLOCKED.
1. Open the page. Assert: card "أسعار استلام بانتظار الاعتماد (N)" above the orders table, headers الأمر, الفرع, الصنف, المستلم, سعر الأمر, سعر الاستلام, الفرق, أثر الاعتماد, السبب.
2. Assert: prices are shown per purchase unit (e.g. "5.00 ر.س / لتر"), the difference as a percentage, and the impact in ر.س.
3. Click "رفض" and dismiss the prompt (Cancel). Assert: nothing changes.
4. Click "اعتماد". Assert: POST /admin/supply/purchase-orders/<id>/lines/<lineId>/price returns 2xx and the row disappears.
5. Open that order (tab "بانتظار الفاتورة"). Assert: the line shows "استلام: <price>" with badge "اعتُمد" and the reason.

## Assertions
- [ ] Pending receive price can be approved; order line shows "اعتُمد"
- [ ] Draft order is created with the exact notes text
- [ ] Dismissing the confirm leaves status unchanged
- [ ] Repeat controls ("تكرار") are NOT shown for DRAFT status
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- List; filled new order modal; detail modal.

## Pass criteria
Draft exists, was never sent or cancelled.
