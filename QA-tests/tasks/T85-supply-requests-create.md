# T85-supply-requests-create: Supply requests tabs, new draft request and reject-reason rule

| Field | Value |
|---|---|
| Route | `/supply` |
| Source | `dashboard/app/supply/page.tsx` |
| Flow | Create a supply request as draft, open it, cancel path |
| Requires auth | yes |
| Required role | admin |
| Destructive | no |
| Estimated steps | 22 |

## Preconditions
- Sign in as role admin (resolved from QA-tests/.qa-catalog/auth.local.json) at http://localhost:3001.
- At least one selling branch (type فرع بيع, not closed) exists; ideally with a supply source and some suggestion items.

## Test data
- Note: `ملاحظة QA-<runId>`
- Quantity for the first listed item: `3`

## Steps
### TC-01: Page and tabs
1. Navigate to http://localhost:3001/supply.
2. Assert: title "طلبات التوريد"; tabs "المفتوحة", "المراجعة (المبيعات)", "الاعتماد (المالية)", "الصرف (المستودع)", "الاستلام (الفرع)", "المنتهية" are visible.
3. Assert: table headers "الرقم", "الفرع", "من", "الأصناف", "القيمة", "الحالة", "أُرسل".
4. Click "المنتهية". Assert: the table lists only finished requests or shows "لا توجد طلبات هنا".
5. Click "المفتوحة".

### TC-02: Create a draft request
1. Click "+ طلب توريد" (assert enabled; admin has supply.request).
2. Assert: modal titled "طلب توريد" with fields "الفرع", "ملاحظة للمستودع", checkbox "طلب عاجل خارج موعد التوريد", heading "الأصناف", checkbox "إظهار كل الأصناف", and buttons "إلغاء", "حفظ كمسودة", "إرسال الطلب".
3. Wait until "جارٍ التحميل…" disappears.
4. Fill "ملاحظة للمستودع" with `ملاحظة QA-<runId>`.
5. Tick "إظهار كل الأصناف".
6. In the first row type `3` into the input labeled "كمية <item name>". Assert: only digits and a dot are accepted (typing `3a` leaves `3`).
7. Click "حفظ كمسودة".
8. Assert: modal switches to the detail modal titled "طلب توريد <number>" showing the note "ملاحظة: ملاحظة QA-<runId>" and a status badge "مسودة" (or the DRAFT label from STATUS).
9. Assert: footer buttons "إلغاء الطلب" and "إرسال" are visible.

### TC-03: Cancel path (no destructive confirm)
1. In the detail modal click "إلغاء الطلب". In the browser dialog "إلغاء الطلب؟" click Cancel (dismiss).
2. Assert: the request status is unchanged.
3. Close the modal with the close control. Assert: the table row with the new request number is present in tab "المفتوحة".

## Assertions
- [ ] New draft appears in the list with the new number
- [ ] Note text shows in the detail modal
- [ ] Dismissing the confirm dialog leaves status unchanged
- [ ] Reject flow (when visible for waiting-for-me requests) requires reason length of at least 2: "تأكيد الرفض" disabled until then
- [ ] No console errors
- [ ] No failed network requests except expected

## Screenshots required
- List with tabs; new request modal filled; detail modal.

## Pass criteria
Draft request is created and visible; nothing is cancelled or sent.
